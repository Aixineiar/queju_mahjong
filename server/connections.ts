// ============================================================
// server/connections.ts — WebSocket 连接生命周期
// ============================================================
// 职责:
//   - WebSocketServer 创建 (permessage-deflate 压缩)
//   - 连接准入: 总连接数上限 / per-IP 上限 / Origin 校验
//   - 心跳 (ping/pong, 已入座与 pre-JOIN 连接分别判定超时)
//   - message 事件: 速率限制 + JSON 解析 + 转发 protocol 层
//   - close 事件: 重连窗口 / 大厅 30s 清座 / 全员断线兜底
//   - checkAllDisconnected: 全员断线 30s 后强制重置 phase=WAITING
// 权威状态 (座位表 / 广播) 经 Room 读写, 不在本模块复制。
// ------------------------------------------------------------
import type http from 'node:http';
import { WebSocketServer } from 'ws';
import { MSG, PHASE } from '../public/proto/protocol.mjs';
import { TIMING, tick } from './scheduler.ts';
import { logger } from './logger.ts';
import {
  originAllowed,
  createRateLimiter,
  MAX_MSG_PER_SEC,
  RATE_WINDOW_MS,
  MAX_PAYLOAD,
  MAX_CONNECTIONS_PER_IP,
  type RateLimiter,
} from './security.ts';
import { saveStats } from './stats.ts';
import type { Room } from './room.ts';

const HEARTBEAT_INTERVAL_MS = 15 * 1000;
const HEARTBEAT_TIMEOUT_MS = 30 * 1000; // 连续 2 次无 pong 视为断线

export interface ConnectionsDeps {
  room: Room;
}

export interface Connections {
  wss: WebSocketServer;
  totalConnections(): number;
  checkAllDisconnected(): void;
  startHeartbeat(): void;
}

export function setupConnections(httpServer: http.Server, deps: ConnectionsDeps): Connections {
  const { room } = deps;

  // 全局连接数上限 (防 DoS: 攻击者打开大量 pre-JOIN 连接耗尽内存)
  const MAX_CONNECTIONS = parseInt(process.env.MAX_CONNECTIONS || '100', 10);
  let totalConnections = 0;
  // per-IP 连接数限制 + per-IP 速率聚合 (防单 IP 攻击 + 防重连绕过 per-connection rate limit)
  const ipConnections = new Map<string, number>();
  const ipRateLimiters = new Map<string, RateLimiter>();

  function getIpRateLimiter(ip: string): RateLimiter {
    let l = ipRateLimiters.get(ip);
    if (!l) {
      l = createRateLimiter(MAX_MSG_PER_SEC, RATE_WINDOW_MS);
      ipRateLimiters.set(ip, l);
    }
    return l;
  }

  const wss = new WebSocketServer({
    server: httpServer,
    maxPayload: MAX_PAYLOAD,
    // permessage-deflate 压缩: threshold=1024, 仅压缩 >1KB 的消息 (避免小消息压缩开销)
    // 136 张牌的发牌序列 JSON 约 8-15KB, 压缩后约 1-3KB, 节省 70-80% 带宽
    perMessageDeflate: {
      threshold: 1024,
      zlibDeflateOptions: {
        level: 6, // 中等压缩级别, 平衡 CPU 与压缩率
        chunkSize: 16 * 1024,
        memLevel: 7,
      },
      zlibInflateOptions: {
        chunkSize: 16 * 1024,
      },
      // 客户端无活动 30s 后关闭压缩上下文, 释放内存
      clientNoContextTakeover: false,
      serverNoContextTakeover: false,
    },
  });

  // 检查全员断线状态, 启动兜底重置定时器
  let allDisconnectedTimer: NodeJS.Timeout | null = null;
  function checkAllDisconnected() {
    const seats = room.seats;
    const core = room.core;
    const anySeat = seats.some((s) => s !== null);
    const anyConnected = seats.some((s) => s && s.ws);
    // 仅在游戏进行中且无任何连接时启动
    if (core.phase !== PHASE.WAITING && anySeat && !anyConnected) {
      if (!allDisconnectedTimer) {
        logger.warn('ws', `全员断线, 启动 ${TIMING.allDisconnectedReset / 1000}s 兜底重置定时器`, {
          phase: core.phase,
        });
        allDisconnectedTimer = tick(() => {
          allDisconnectedTimer = null;
          const stillAllDisconnected =
            core.phase !== PHASE.WAITING && seats.some((s) => s !== null) && !seats.some((s) => s && s.ws);
          if (stillAllDisconnected) {
            logger.warn('ws', '全员断线超时, 强制重置服务器状态', { phase: core.phase });
            // 清空所有座位
            for (let i = 0; i < 4; i++) {
              if (seats[i] && seats[i]!.reconnectTimer) {
                clearTimeout(seats[i]!.reconnectTimer!);
              }
              // 全员断线兜底前同样保存计分, 让玩家重新进入时可恢复
              if (seats[i])
                saveStats(seats[i]!.playerId, seats[i]!.name, seats[i]!.score, seats[i]!.consecutiveDealerWins);
              seats[i] = null;
            }
            core.resetRoundState(true); // 一局状态 + restartReady + winBc 快照一次清干净; 新会话归零局数
            room.broadcast({ type: MSG.ROOM_STATE, seats: room.roomSeatList() });
            room.broadcast({ type: MSG.PHASE, phase: PHASE.WAITING });
          }
        }, TIMING.allDisconnectedReset);
      }
    } else if (allDisconnectedTimer && anyConnected) {
      // 有玩家重连, 取消兜底定时器
      clearTimeout(allDisconnectedTimer);
      allDisconnectedTimer = null;
      logger.info('ws', '玩家重连, 取消全员断线兜底定时器');
    }
  }

  function startHeartbeat() {
    setInterval(() => {
      const now = Date.now();
      const seats = room.seats;
      // 检查所有已入座 seat
      for (let i = 0; i < 4; i++) {
        const s = seats[i];
        if (!s || !s.ws || s.ws.readyState !== s.ws.OPEN) continue;
        if (s.lastPongAt && now - s.lastPongAt > HEARTBEAT_TIMEOUT_MS) {
          logger.warn('ws', '心跳超时, 强制断开', { seat: i });
          try {
            s.ws.terminate();
          } catch {
            /* 忽略 */
          }
          continue;
        }
        try {
          s.ws.ping();
        } catch {
          /* 忽略 */
        }
      }
      // 同时检查 pre-JOIN 连接 (wss.clients 包含所有连接)
      // 防止攻击者打开大量不发消息的 pre-JOIN 连接耗尽内存
      for (const ws of wss.clients) {
        if (ws.readyState !== ws.OPEN) continue;
        const seat = ws.mySeat;
        if (seat !== undefined && seat >= 0) continue; // 已入座, 上面已处理
        if (ws._lastPongAt && now - ws._lastPongAt > HEARTBEAT_TIMEOUT_MS) {
          try {
            ws.terminate();
          } catch {
            /* 忽略 */
          }
          continue;
        }
        try {
          ws.ping();
        } catch {
          /* 忽略 */
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  wss.on('connection', (ws, req) => {
    // 连接数上限检查 (防 DoS)
    const clientIp = req.socket.remoteAddress || 'unknown';
    if (totalConnections >= MAX_CONNECTIONS) {
      logger.warn('ws', '连接数超上限, 拒绝连接', { total: totalConnections, max: MAX_CONNECTIONS });
      ws.close(1013, 'server busy');
      return;
    }
    // per-IP 连接数限制
    const ipCount = ipConnections.get(clientIp) || 0;
    if (ipCount >= MAX_CONNECTIONS_PER_IP) {
      logger.warn('ws', 'per-IP 连接数超上限, 拒绝连接', { ip: clientIp, count: ipCount });
      ws.close(1013, 'too many connections from this IP');
      return;
    }
    if (!originAllowed(req)) {
      logger.warn('ws', 'Origin 校验失败, 拒绝连接', { origin: req.headers.origin, ip: clientIp });
      ws.close(1008, 'origin not allowed');
      return;
    }

    totalConnections++;
    ipConnections.set(clientIp, ipCount + 1);
    ws.mySeat = -1;
    ws.myName = '';
    ws.rateLimiter = createRateLimiter();
    ws._lastPongAt = Date.now();
    ws.on('pong', () => {
      ws._lastPongAt = Date.now();
      const seat = ws.mySeat;
      if (seat !== undefined && seat >= 0 && room.seats[seat] && room.seats[seat]!.ws === ws) {
        room.seats[seat]!.lastPongAt = Date.now();
      }
    });
    logger.info('ws', '新连接', { ip: clientIp, total: totalConnections });
    // 新连接先收到当前房间状态 (供大厅预览)
    room.send(ws, { type: MSG.ROOM_STATE, seats: room.roomSeatList(), phase: room.core.phase });

    // 连接关闭时清理计数 + per-IP rate limiter (防止 Map 无限增长)
    ws.on('close', () => {
      totalConnections = Math.max(0, totalConnections - 1);
      const c = ipConnections.get(clientIp) || 0;
      if (c <= 1) {
        ipConnections.delete(clientIp);
        ipRateLimiters.delete(clientIp); // 同时清理 per-IP rate limiter
      } else {
        ipConnections.set(clientIp, c - 1);
      }
    });

    ws.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
      // 同时检查 per-connection 和 per-IP 速率限制
      const ipLimiter = getIpRateLimiter(clientIp);
      if (!ws.rateLimiter || !ws.rateLimiter.check() || !ipLimiter.check()) {
        logger.warn('ws', '速率超限, 断开连接', { seat: ws.mySeat, ip: clientIp });
        room.send(ws, { type: MSG.ERROR, msg: '消息发送过快' });
        ws.close(1008, 'rate limit exceeded');
        return;
      }
      let m: Record<string, unknown>;
      try {
        m = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        logger.warn('ws', '非法 JSON 消息', { raw: raw.toString().slice(0, 100) });
        room.send(ws, { type: MSG.ERROR, msg: '非法 JSON 消息' });
        return;
      }
      // 消息体类型校验
      if (!m || typeof m.type !== 'string') {
        logger.warn('ws', '消息缺少 type 字段', m);
        room.send(ws, { type: MSG.ERROR, msg: '消息缺少 type 字段' });
        return;
      }
      try {
        room.handleMessage(ws, m);
      } catch (e: unknown) {
        // 单条消息异常不应打断整个连接
        const err = e as Error;
        logger.error('ws', '消息处理异常', { type: m.type, err: err.message, stack: err.stack });
        room.send(ws, { type: MSG.ERROR, msg: '服务器内部错误' });
      }
    });

    ws.on('error', (err) => {
      logger.warn('ws', '连接错误', { seat: ws.mySeat, err: err.message });
    });

    ws.on('close', () => {
      const seat = ws.mySeat;
      const seats = room.seats;
      const core = room.core;
      if (seat !== undefined && seat >= 0 && seats[seat] && seats[seat]!.ws === ws) {
        const name = seats[seat]!.name;
        room.restartReady.delete(seat);
        // 期间同名玩家重连可恢复座位, 30 秒后才真正清座
        seats[seat]!.ws = null;
        seats[seat]!.disconnectedAt = Date.now();
        // 游戏进行中 (非 WAITING) 不真正清座, 让玩家随时可以重连
        // 仅在 WAITING 阶段 (大厅) 才 30 秒清座
        if (core.phase === PHASE.WAITING) {
          seats[seat]!.reconnectTimer = tick(() => {
            if (seats[seat] && !seats[seat]!.ws) {
              logger.info('ws', '重连超时, 清座 (大厅阶段)', { seat, name });
              // 清座前保存累计计分/连庄计数, 同名玩家再入座时可恢复
              if (seats[seat])
                saveStats(seats[seat]!.playerId, name, seats[seat]!.score, seats[seat]!.consecutiveDealerWins);
              seats[seat] = null;
              room.restartReady.delete(seat);
              room.broadcast({ type: MSG.PLAYER_LEFT, seat, name });
              room.broadcastRoom();
              if (core.phase !== PHASE.WAITING && !seats.some((s) => s)) {
                core.phase = PHASE.WAITING;
              }
            }
          }, TIMING.reconnect);
        } else {
          // 游戏进行中: 保留座位, 玩家随时可重连 (无超时)
          // 全员断线时由 checkAllDisconnected 的 30s 兜底定时器强制重置 phase=WAITING;
          // 单人卡在死局中 (3 人永久不回) 也由该兜底机制处理
          logger.info('ws', '玩家断线 (游戏进行中, 保留座位)', { seat, name, phase: core.phase });
        }
        // 全员断线兜底 — 游戏进行中所有玩家都断开时, 启动兜底定时器
        // 超时后强制重置 phase=WAITING + 清空所有座位, 避免服务器永久卡死
        checkAllDisconnected();
        logger.info('ws', '玩家断线, 进入重连窗口', {
          seat,
          name,
          phase: core.phase,
          deadlineMs: core.phase === PHASE.WAITING ? TIMING.reconnect : 5 * 60 * 1000,
        });
        room.broadcast({
          type: MSG.PLAYER_DISCONNECTED,
          seat,
          name,
          reconnectDeadline: core.phase === PHASE.WAITING ? seats[seat]!.disconnectedAt + TIMING.reconnect : 0,
        });
        room.broadcastRoom();
      }
    });
  });

  return {
    wss,
    totalConnections: () => totalConnections,
    checkAllDisconnected,
    startHeartbeat,
  };
}

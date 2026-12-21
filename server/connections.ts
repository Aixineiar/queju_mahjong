// ============================================================
// server/connections.ts — WebSocket 连接生命周期
// ============================================================
// 职责:
//   - WebSocketServer 创建 (permessage-deflate 压缩)
//   - 连接准入: 总连接数上限 / per-IP 上限 / Origin 校验
//   - 连接绑定房间: WS URL ?room= 房间码 → Room (无参数 = 默认房间)
//   - 心跳 (ping/pong, 已入座与 pre-JOIN 连接分别判定超时)
//   - message 事件: 速率限制 + JSON 解析 + 转发所绑房间的 protocol 层
//   - close 事件: 重连窗口 / 大厅 30s 清座 / 游戏中断线 5min 兜底清座 /
//     全员断线兜底 / 空房间清扫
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
import { normalizeRoomCode } from './room-registry.ts';
import type { Room } from './room.ts';

const HEARTBEAT_INTERVAL_MS = 15 * 1000;
const HEARTBEAT_TIMEOUT_MS = 30 * 1000; // 连续 2 次无 pong 视为断线

export interface ConnectionsDeps {
  /** 按房间码取 (或懒创建) 房间; 装配方注入 (见 server.ts / rooms.ts) */
  getOrCreateRoom(code: string): Room;
  /** 当前全部房间 */
  allRooms(): Room[];
  /** 回收空房间 (注册表删除; 默认房间由注册表侧保证不删) */
  removeRoom(code: string): void;
}

export interface Connections {
  wss: WebSocketServer;
  totalConnections(): number;
  /** 全员断线兜底检查 (按房间) */
  checkAllDisconnected(room: Room): void;
  /** S-09: 清理已脱离注册表房间的兜底定时器; 返回清理条目数 */
  sweepOrphanTimers(): number;
  startHeartbeat(): void;
}

export function setupConnections(httpServer: http.Server, deps: ConnectionsDeps): Connections {
  // 全局连接数上限 (防 DoS: 攻击者打开大量 pre-JOIN 连接耗尽内存)。
  // 非数字环境变量会让 parseInt 返回 NaN, `total >= NaN` 恒 false, 上限静默失效;
  // 解析后必须做有限性校验并回退默认值。
  const parsedMax = parseInt(process.env.MAX_CONNECTIONS || '100', 10);
  const MAX_CONNECTIONS = Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : 100;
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

  // ---- 全员断线兜底 (按房间独立计时) ----
  const allDisconnectedTimers = new Map<string, NodeJS.Timeout>();
  function checkAllDisconnected(room: Room) {
    const seats = room.seats;
    const core = room.core;
    const anySeat = seats.some((s) => s !== null);
    const anyConnected = seats.some((s) => s && s.ws);
    // 仅在游戏进行中且无任何连接时启动
    if (core.phase !== PHASE.WAITING && anySeat && !anyConnected) {
      if (!allDisconnectedTimers.has(room.code)) {
        logger.warn('ws', `全员断线, 启动 ${TIMING.allDisconnectedReset / 1000}s 兜底重置定时器`, {
          phase: core.phase,
          room: room.code || 'default',
        });
        const timer = tick(() => {
          allDisconnectedTimers.delete(room.code);
          const stillAllDisconnected =
            core.phase !== PHASE.WAITING && seats.some((s) => s !== null) && !seats.some((s) => s && s.ws);
          if (stillAllDisconnected) {
            logger.warn('ws', '全员断线超时, 强制重置服务器状态', { phase: core.phase, room: room.code || 'default' });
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
        allDisconnectedTimers.set(room.code, timer);
      }
    } else if (allDisconnectedTimers.has(room.code) && anyConnected) {
      // 有玩家重连, 取消兜底定时器
      const t = allDisconnectedTimers.get(room.code)!;
      clearTimeout(t);
      allDisconnectedTimers.delete(room.code);
      logger.info('ws', '玩家重连, 取消全员断线兜底定时器', { room: room.code || 'default' });
    }
  }

  // S-09: 清理已脱离注册表房间的残留定时器条目 (孤儿房间引用随条目一并释放);
  // 定时器回调内本会自删条目, 这里兜底回收在清扫周期内已经失效的项。
  function sweepOrphanTimers(): number {
    const registered = new Set(deps.allRooms().map((r) => r.code));
    let removed = 0;
    for (const code of [...allDisconnectedTimers.keys()]) {
      if (!registered.has(code)) {
        const t = allDisconnectedTimers.get(code);
        if (t) clearTimeout(t);
        allDisconnectedTimers.delete(code);
        removed++;
      }
    }
    return removed;
  }

  // ---- 空房间清扫 (多房间回收) ----
  function sweepEmptyRooms() {
    sweepOrphanTimers();
    for (const room of deps.allRooms()) {
      if (room.code === '') continue; // 默认房间永驻
      const hasOccupant = room.seats.some((s) => s !== null);
      if (hasOccupant) continue;
      let hasBoundClient = false;
      for (const ws of wss.clients) {
        if (ws.room === room) {
          hasBoundClient = true;
          break;
        }
      }
      if (!hasBoundClient) {
        // 回收前显式取消并删除该房间的兜底定时器, 不残留 detached 房间引用
        const t = allDisconnectedTimers.get(room.code);
        if (t) clearTimeout(t);
        allDisconnectedTimers.delete(room.code);
        logger.info('ws', '回收空房间', { room: room.code });
        deps.removeRoom(room.code);
      }
    }
  }

  function startHeartbeat() {
    setInterval(() => {
      const now = Date.now();
      // 检查所有房间的已入座 seat
      for (const room of deps.allRooms()) {
        const seats = room.seats;
        for (let i = 0; i < 4; i++) {
          const s = seats[i];
          if (!s || !s.ws || s.ws.readyState !== s.ws.OPEN) continue;
          if (s.lastPongAt && now - s.lastPongAt > HEARTBEAT_TIMEOUT_MS) {
            logger.warn('ws', '心跳超时, 强制断开', { seat: i, room: room.code || 'default' });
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
    // 空房间清扫挂在心跳定时器之外的独立周期上
    setInterval(() => sweepEmptyRooms(), TIMING.roomSweep).unref();
  }

  // ---- 清座: 重连窗口超时后座位仍无人时真正释放 ----
  // 大厅 (WAITING) 与游戏中 (兜底超时) 共用同一实现, 只有时长不同。
  function clearSeatIfStillGone(room: Room, seatIdx: number, name: string) {
    const seats = room.seats;
    if (seats[seatIdx] && !seats[seatIdx]!.ws) {
      logger.info('ws', '重连/顶替超时, 清座', { seat: seatIdx, name, room: room.code || 'default' });
      // 清座前保存累计计分/连庄计数, 同名玩家再入座时可恢复
      if (seats[seatIdx])
        saveStats(seats[seatIdx]!.playerId, name, seats[seatIdx]!.score, seats[seatIdx]!.consecutiveDealerWins);
      seats[seatIdx] = null;
      room.restartReady.delete(seatIdx);
      room.broadcast({ type: MSG.PLAYER_LEFT, seat: seatIdx, name });
      room.broadcastRoom();
      if (room.core.phase !== PHASE.WAITING && !seats.some((s) => s)) {
        room.core.phase = PHASE.WAITING;
      }
      checkAllDisconnected(room);
    }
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

    // 房间绑定: WS URL ?room=CODE (无参数 = 默认房间, 行为与单房间版本一致)
    // 规范化收敛在 rooms.ts 的 normalizeRoomCode (勿在此内联同规则的正则链)
    const url = req.url || '/';
    const roomParam = new URLSearchParams(url.split('?')[1] || '').get('room');
    const room = deps.getOrCreateRoom(normalizeRoomCode(roomParam));
    ws.room = room;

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
    logger.info('ws', '新连接', {
      ip: clientIp,
      total: totalConnections,
      room: room.code || 'default',
    });
    // 新连接先收到当前房间状态 (供大厅预览)
    room.send(ws, { type: MSG.ROOM_STATE, seats: room.roomSeatList(), phase: room.core.phase });

    // 连接关闭: 计数清理 + 座位清理合并为单一 handler ——
    // 分开写时维护者容易只改一处 (计数器或座位), 留下计数漂移。
    ws.on('close', () => {
      // --- 连接计数 / per-IP 限流器清理 ---
      totalConnections = Math.max(0, totalConnections - 1);
      const c = ipConnections.get(clientIp) || 0;
      if (c <= 1) {
        ipConnections.delete(clientIp);
        ipRateLimiters.delete(clientIp); // 同时清理 per-IP rate limiter
      } else {
        ipConnections.set(clientIp, c - 1);
      }
      // --- 座位清理 ---
      const seat = ws.mySeat;
      const seats = room.seats;
      const core = room.core;
      if (seat !== undefined && seat >= 0 && seats[seat] && seats[seat]!.ws === ws) {
        const name = seats[seat]!.name;
        room.restartReady.delete(seat);
        seats[seat]!.ws = null;
        seats[seat]!.disconnectedAt = Date.now();
        // 大厅阶段: 30 秒重连窗口后清座 (历史行为)
        // 游戏进行中: 座位保留供随时重连, 但不再是无期限 —— 5 分钟兜底清座
        // (与断线日志宣称的期限对齐), 且断线满一个重连窗口后座位可被其他
        // 玩家顶替 (见 room.ts takeOverSeat)。必须设定时器: 否则断线且丢失
        // seatToken 的玩家会永久锁死座位, 房间废到进程重启。
        const isLobby = core.phase === PHASE.WAITING;
        const deadlineMs = isLobby ? TIMING.reconnect : TIMING.disconnectSeatTimeout;
        seats[seat]!.reconnectTimer = tick(() => {
          clearSeatIfStillGone(room, seat, name);
        }, deadlineMs);
        checkAllDisconnected(room);
        logger.info('ws', '玩家断线, 进入重连窗口', {
          seat,
          name,
          phase: core.phase,
          room: room.code || 'default',
          deadlineMs,
          takeoverAfterMs: isLobby ? null : TIMING.reconnect,
        });
        room.broadcast({
          type: MSG.PLAYER_DISCONNECTED,
          seat,
          name,
          reconnectDeadline: seats[seat]!.disconnectedAt + deadlineMs,
        });
        room.broadcastRoom();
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
        // 消息路由到该连接绑定的房间 (每房间独立 protocol 实例)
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
  });

  return {
    wss,
    totalConnections: () => totalConnections,
    checkAllDisconnected,
    sweepOrphanTimers,
    startHeartbeat,
  };
}

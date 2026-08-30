// ============================================================
// 雀局 · 联机麻将 — WebSocket 服务器 (权威状态) — TypeScript
// ============================================================
//   - ESM (package.json "type":"module")
//   - 独立 handler 函数 + doKong 统一处理 ckong/addKong
//   - TEST_DEAL 仅在 NODE_ENV=test / MANUAL_TEST=1 时可用
//   - 流局处理 (drawForSeat 返回 null 时进入 handleDraw)
//   - 抢杠胡检查 (doKong addKong 前调 openClaimWindow)
//   - 投骰子/发牌/出牌超时自动代打, 防单玩家挂机卡死整局
//   - TypeScript strict 模式
// ------------------------------------------------------------
import http, { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { DICE_ORDER, PHASE, MSG } from './public/proto/protocol.mjs';
import { canWin, type Tile } from './lib/mahjong.ts';
import { validateDiscard } from './lib/game-flow.ts';
import {
  GameCore,
  buildDeck,
  playerOrderOf,
  type GameHost,
  type GameProtocol,
  type GameTiming,
} from './lib/game-core.ts';
import { buildTestDeck } from './server/test-deck.ts';
import { createServeStatic } from './server/static.ts';
import { logger } from './server/logger.ts';
import {
  sanitizeText,
  originAllowed,
  createRateLimiter,
  generateSeatToken,
  MAX_MSG_PER_SEC,
  RATE_WINDOW_MS,
  MAX_PAYLOAD,
  MAX_CONNECTIONS_PER_IP,
  type RateLimiter,
} from './server/security.ts';
import { TIMING, tick, TEST_MODE, MANUAL_TEST, TEST_DEAL_ENABLED } from './server/scheduler.ts';
import type { Seat } from './server/types.ts';
import { saveStats, loadStats } from './server/stats.ts';

// WebSocket 扩展 (附加业务字段)
declare module 'ws' {
  interface WebSocket {
    mySeat?: number;
    myName?: string;
    rateLimiter?: RateLimiter;
    /** 最近一次 pong 时间 (pre-JOIN 连接的心跳判定用) */
    _lastPongAt?: number;
  }
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT: number = parseInt(process.env.PORT || '8080', 10);
const SERVER_VERSION = '2.3.0';

// 检测 node_modules 是否存在 (开发模式统一三方库来源)
// 若存在, game.html 的 importmap 改写为 /node_modules/..., 与 Vite (npm run dev) 一致
// 若不存在 (离线部署), 回退到 /vendor/...
const HAS_NODE_MODULES = fs.existsSync(path.join(__dirname, 'node_modules', 'three'));

// ---------------- 静态文件服务 ----------------
const PUBLIC_DIR = path.join(__dirname, 'public');
const VENDOR_DIR = path.join(__dirname, 'vendor');
const DIST_DIR = path.join(__dirname, 'dist');
const NODE_MODULES_DIR = path.join(__dirname, 'node_modules');
// 项目根 lib/ 目录 — 单人模式 engine.ts import '/lib/*.ts' 时,
// server/static.ts 从此处读取并 esbuild 转译 (dev + prod 均生效)
const LIB_DIR = path.join(__dirname, 'lib');
const serveStaticHandler = createServeStatic({
  publicDir: PUBLIC_DIR,
  vendorDir: VENDOR_DIR,
  distDir: DIST_DIR,
  nodeModulesDir: NODE_MODULES_DIR,
  libDir: LIB_DIR,
  testMode: TEST_MODE,
  manualTest: MANUAL_TEST,
  hasNodeModules: HAS_NODE_MODULES,
});

// HTTP handler: 优先匹配 /health /metrics /api/rooms 端点, 其余走静态文件服务
const httpHandler: (req: IncomingMessage, res: ServerResponse) => void = (req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: true,
        phase: core.phase,
        seats: seats.filter(Boolean).length,
        connections: totalConnections,
        uptime: process.uptime(),
        version: SERVER_VERSION,
      })
    );
    return;
  }
  if (url === '/metrics') {
    // Prometheus exposition format (text/plain, version 0.0.4)
    // 无需 prom-client 依赖, 手动输出符合规范的指标
    const mem = process.memoryUsage();
    const lines: string[] = [
      '# HELP queju_connections_current Current WebSocket connections',
      '# TYPE queju_connections_current gauge',
      `queju_connections_current ${totalConnections}`,
      '',
      '# HELP queju_seats_occupied Occupied seats (0-4)',
      '# TYPE queju_seats_occupied gauge',
      `queju_seats_occupied ${seats.filter(Boolean).length}`,
      '',
      '# HELP queju_phase_current Current game phase (0=waiting,1=dice,2=deal,3=play)',
      '# TYPE queju_phase_current gauge',
      `queju_phase_current ${core.phase === 'waiting' ? 0 : core.phase === 'dice' ? 1 : core.phase === 'deal' ? 2 : 3}`,
      '',
      '# HELP queju_game_over Whether game is over (0/1)',
      '# TYPE queju_game_over gauge',
      `queju_game_over ${core.gameOver ? 1 : 0}`,
      '',
      '# HELP queju_uptime_seconds Server uptime in seconds',
      '# TYPE queju_uptime_seconds counter',
      `queju_uptime_seconds ${process.uptime()}`,
      '',
      '# HELP nodejs_memory_heap_used_bytes Node.js heap used (bytes)',
      '# TYPE nodejs_memory_heap_used_bytes gauge',
      `nodejs_memory_heap_used_bytes ${mem.heapUsed}`,
      '',
      '# HELP nodejs_memory_heap_total_bytes Node.js heap total (bytes)',
      '# TYPE nodejs_memory_heap_total_bytes gauge',
      `nodejs_memory_heap_total_bytes ${mem.heapTotal}`,
      '',
      '# HELP nodejs_memory_rss_bytes Node.js RSS (bytes)',
      '# TYPE nodejs_memory_rss_bytes gauge',
      `nodejs_memory_rss_bytes ${mem.rss}`,
      '',
    ];
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
    res.end(lines.join('\n'));
    return;
  }
  // /api/rooms — 房间状态监控 (单房间, 数据来自权威状态)
  if (url === '/api/rooms') {
    const room = {
      roomId: 'default',
      phase: core.phase,
      occupiedSeats: seats.filter(Boolean).length,
      connectedSeats: seats.filter((s) => s && s.ws).length,
      isFull: seats.every((s) => s),
      dealer: core.dealer,
      currentTurn: core.currentTurn,
      gameOver: core.gameOver,
      wallRemaining: core.wallRemaining(),
      scores: seats.map((s) => (s ? s.score : 0)),
    };
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ totalRooms: 1, totalPlayers: room.occupiedSeats, rooms: [room] }, null, 2));
    return;
  }
  serveStaticHandler(req, res);
};

const server = http.createServer(httpHandler);

// ---------------- 房间状态 (权威) ----------------
// seats[seat] = { ws, name, ready, disconnectedAt, reconnectTimer }
const seats: (Seat | null)[] = [null, null, null, null];

// 一局的牌局状态 (deck / hands / melds / turn / claim / 骰子 / 庄家 …) 全部收敛进
// lib/game-core.ts 的 GameCore, 与单机引擎 engine.ts 共用同一份流程实现。
// 服务端这里只保留**房间级**状态: 座位、连接、定时器、断线兜底。
const restartReady = new Set<number>(); // 已点"再来一局"的 seat 集合
// 缓存最后一次 winBc 消息, 用于胡牌后重连时补发给客户端
// 让玩家重连后能看到胡牌弹窗 + 再来一局按钮
let lastWinBcSnapshot: object | null = null;
// 全员断线兜底定时器, TIMING.allDisconnectedReset 后强制重置 phase=WAITING
let allDisconnectedTimer: NodeJS.Timeout | null = null;

// S→C 消息序列号, 客户端检测到跳号即断开重连, 通过重连状态包恢复完整局面
let serverMsgSeq = 0;

function broadcast(msg: object) {
  // 注入 seq 字段 (从 0 递增, 客户端检测跳号)
  const msgWithSeq = { ...(msg as Record<string, unknown>), seq: ++serverMsgSeq };
  const data = JSON.stringify(msgWithSeq);
  for (const s of seats) if (s && s.ws && s.ws.readyState === s.ws.OPEN) s.ws.send(data);
  // 缓存 winBc 快照, 用于胡牌后重连补发 (用未注入 seq 的原始 msg, 重发时重新注入新 seq)
  const m = msg as Record<string, unknown>;
  if (m.type === MSG.WIN_BC) {
    lastWinBcSnapshot = msg;
  }
  // 胡牌或重置时清空快照
  if (m.type === MSG.PHASE && (m.phase === PHASE.DICE || m.phase === PHASE.DEAL)) {
    lastWinBcSnapshot = null;
  }
}
function send(ws: WebSocket | null, msg: object) {
  if (!ws || ws.readyState !== ws.OPEN) return;
  ws.send(JSON.stringify(msg));
}
function roomSeatList() {
  return seats.map((s, i) => ({
    seat: i,
    name: s ? s.name : null,
    ready: !!(s && s.ws),
    disconnected: !!(s && !s.ws && s.disconnectedAt),
    score: s ? s.score : 0, // 累计计分
  }));
}
function broadcastRoom() {
  broadcast({ type: MSG.ROOM_STATE, seats: roomSeatList() });
}

// 注: wallRemaining() / buildDeck() / playerOrderOf() 已上移到 lib/game-core.ts,
// 与单机引擎共用; 本文件从那里 import 并在文件末尾 re-export 供单元测试使用。

// ---------------- 自动超时 (防挂机) ----------------
// 投骰子/发牌/出牌长时间无操作时服务器自动代打, 避免一个玩家挂机卡死整局。
// NODE_ENV=test 下禁用, 保证 e2e 测试时序确定; MANUAL_TEST 保持真实节奏。
let actionTimer: NodeJS.Timeout | null = null;
let actionTimerToken = 0;
let diceTimer: NodeJS.Timeout | null = null;
let diceTimerToken = 0;
let dealTimer: NodeJS.Timeout | null = null;
let dealTimerToken = 0;

function clearActionTimer() {
  if (actionTimer) {
    clearTimeout(actionTimer);
    actionTimer = null;
  }
  actionTimerToken++;
}
function clearDiceTimer() {
  if (diceTimer) {
    clearTimeout(diceTimer);
    diceTimer = null;
  }
  diceTimerToken++;
}
function clearDealTimer() {
  if (dealTimer) {
    clearTimeout(dealTimer);
    dealTimer = null;
  }
  dealTimerToken++;
}
function clearAutoTimers() {
  clearActionTimer();
  clearDiceTimer();
  clearDealTimer();
}

// ---------------- GameCore 装配 ----------------
// 一局流程由 lib/game-core.ts 的 GameCore 统一实现, 与单机引擎 engine.ts 共用;
// 这里只补上服务端特有的 I/O: WebSocket 广播/点对点、tick 定时器压缩、
// 结构化日志、座位计分读写、清座时的计分持久化。

const SERVER_PROTOCOL: GameProtocol = { PHASE, MSG, DICE_ORDER };
const SERVER_TIMING: GameTiming = {
  diceAnim: TIMING.diceAnim,
  claimWindow: TIMING.claimWindow,
  turnDelay: TIMING.turnDelay,
  dealStep: TIMING.dealStep,
  // 测试模式发牌步进。tick() 会把 55ms 压到 min(ms,20)=20ms, 这里沿用原节奏 40ms
  dealStepFast: 40,
};

const serverHost: GameHost = {
  proto: SERVER_PROTOCOL,
  timing: SERVER_TIMING,
  testMode: TEST_MODE,

  // --- 座位查询与计分 ---
  isOccupied: (seat) => !!seats[seat],
  seatName: (seat) => seats[seat]?.name ?? '',
  getScore: (seat) => seats[seat]?.score ?? 0,
  addScore: (seat, delta) => {
    if (seats[seat]) seats[seat]!.score += delta;
  },
  getDealerWins: (seat) => seats[seat]?.consecutiveDealerWins ?? 0,
  addDealerWin: (seat) => {
    if (seats[seat]) seats[seat]!.consecutiveDealerWins += 1;
  },
  clearDealerWins: (seat) => {
    if (seats[seat]) seats[seat]!.consecutiveDealerWins = 0;
  },

  // --- 消息出口 ---
  broadcast,
  broadcastRoom,
  sendToSeat: (seat, msg) => send(seats[seat]?.ws ?? null, msg),
  // 发牌/摸牌按接收者过滤: 自己看牌面, 他人只看背面 (防作弊)
  sendTileToAll: (ownerSeat, build) => {
    for (let s = 0; s < 4; s++) {
      const seatObj = seats[s];
      if (!seatObj || !seatObj.ws || seatObj.ws.readyState !== seatObj.ws.OPEN) continue;
      send(seatObj.ws, build(s === ownerSeat));
    }
  },
  offerClaim: (seat, tile, fromSeat, options, deadline) => {
    const seatObj = seats[seat];
    if (seatObj) send(seatObj.ws, { type: MSG.CLAIM_OFFER, tile, fromSeat, options, deadline });
  },
  offerSelfOptions: (seat, opts) => {
    const seatObj = seats[seat];
    if (seatObj) send(seatObj.ws, { type: MSG.SELF_OPTIONS, ...opts });
  },

  // --- 定时器 ---
  schedule: (fn, ms) => tick(fn, ms),
  cancel: (handle) => {
    if (handle) clearTimeout(handle as NodeJS.Timeout);
  },
  clearAutoTimers,
  scheduleActionTimer,
  scheduleDiceTimer,
  scheduleDealTimer,

  // --- 日志 ---
  log: (level, tag, msg, meta) => logger[level](tag, msg, meta),

  // --- 生命周期 ---
  onRoundReset: () => {
    restartReady.clear();
    lastWinBcSnapshot = null;
  },
  // 胡牌/流局结算后立即落盘, 防止后续清座时丢失各家累计计分
  persistStats: () => {
    for (let i = 0; i < 4; i++) {
      if (seats[i]) saveStats(seats[i]!.name, seats[i]!.score, seats[i]!.consecutiveDealerWins);
    }
  },

  // --- 测试牌堆 (仅 TEST_DEAL 走这条路) ---
  buildTestDeck,
};

const core = new GameCore(serverHost);

// 弃牌落点改由客户端按 idx 计算 (constants.ts/discardCell 单一布局源),
// 服务端不再需要 AUTO_DISCARD_POS 坐标常量 (已删除)

function scheduleActionTimer(seat: number) {
  if (TEST_MODE) return;
  clearActionTimer();
  const token = actionTimerToken;
  actionTimer = tick(() => {
    actionTimer = null;
    if (token !== actionTimerToken || core.gameOver || core.phase !== PHASE.PLAY || core.currentTurn !== seat) return;
    const hand = core.hands[seat];
    if (!hand.length) return;
    logger.warn('game', '出牌超时, 服务器自动代打', { seat });
    // 摸切: 优先打出刚摸进的那张。随机出牌会把刚摸到的听牌/胡牌张打掉,
    // 对这个玩家是纯粹的损失, 也不符合麻将惯例。摸到的牌已被副露取走时
    // (例如暗杠后) 才回退到随机。
    let pickIdx = hand.findIndex((t) => t.id === core.lastDrawnTileId[seat]);
    if (pickIdx < 0) pickIdx = Math.floor(Math.random() * hand.length);
    const tile = hand.splice(pickIdx, 1)[0];
    // 弃牌坐标改由客户端按 idx 自行计算, 服务端只发 idx
    core.performDiscard(seat, tile, true);
  }, TIMING.turnTimeout);
}

function scheduleDiceTimer() {
  if (TEST_MODE) return;
  clearDiceTimer();
  if (core.phase !== PHASE.DICE || core.diceCursor >= DICE_ORDER.length) return;
  const seat = DICE_ORDER[core.diceCursor];
  const token = diceTimerToken;
  diceTimer = tick(() => {
    diceTimer = null;
    if (token !== diceTimerToken || core.phase !== PHASE.DICE || core.diceCursor >= DICE_ORDER.length) return;
    if (DICE_ORDER[core.diceCursor] !== seat) return;
    logger.warn('game', '投骰子超时, 服务器自动代投', { seat });
    core.rollDiceFor(seat);
  }, TIMING.diceTimeout);
}

function scheduleDealTimer() {
  if (TEST_MODE) return;
  clearDealTimer();
  const token = dealTimerToken;
  dealTimer = tick(() => {
    dealTimer = null;
    if (token !== dealTimerToken || core.phase !== PHASE.DEAL) return;
    logger.warn('game', '发牌超时, 服务器自动开始发牌', { dealer: core.dealer });
    core.runDealSequence(core.dealer, false);
  }, TIMING.dealTimeout);
}

// 包含: 当前阶段、庄家、当前回合、各家骰子、各家手牌张数、自己手牌、各家副露、弃牌堆
function buildReconnectState(seat: number) {
  // 完整重连状态包 — 含 lastDiscardId/wallCursor/claim/selfOptions,
  // 让玩家在任何时候重连都能恢复正常对局
  // 用权威的 lastDiscard 记录, 不再用 discards.flat().at(-1) —— 后者取到的是
  // "座位号最大的那家最后弃的牌", 而非时间上最近的一张。
  const lastDisc = core.lastDiscard;
  const dealerDice = core.dealer >= 0 ? core.diceResults[core.dealer] : undefined;
  const isMyTurn = core.currentTurn === seat && core.phase === PHASE.PLAY && !core.gameOver;
  return {
    phase: core.phase,
    dealer: core.dealer,
    currentTurn: core.currentTurn,
    gameOver: core.gameOver,
    diceResults: { ...core.diceResults },
    diceCursor: core.diceCursor,
    diceOrder: DICE_ORDER,
    // 各家手牌张数 (不暴露具体牌值, 仅用于布局)
    handCounts: core.hands.map((h) => h.length),
    // 自己的暗手牌 (重连后必须看到自己的牌)
    yourHand: core.hands[seat].map((t) => ({ id: t.id, type: t.type, value: t.value })),
    // 各家副露 (公开信息, 全部可见)
    melds: core.melds.map((ms) =>
      ms.map((md) => ({
        kind: md.kind,
        tiles: md.tiles.map((t) => ({ id: t.id, type: t.type, value: t.value })),
        fromSeat: md.fromSeat,
      }))
    ),
    discards: core.discards.map((arr) => arr.map((t) => ({ id: t.id, type: t.type, value: t.value }))),
    // 最后弃牌信息 (客户端高亮箭头用)
    lastDiscardId: lastDisc ? lastDisc.tile.id : null,
    lastDiscardBy: lastDisc ? lastDisc.seat : -1,
    // 牌墙游标 (让客户端知道牌墙消耗到哪了)
    wallCursor: core.dealCursor,
    wallBackCursor: core.backCursor,
    wallTotal: core.deck.length,
    // 骰子信息(让客户端重连时重排 wallTiles, 与服务端 dealCursor 对齐)
    dealerDiceSum: dealerDice ? dealerDice[0] + dealerDice[1] : null,
    dealerDiceMin: dealerDice ? Math.min(dealerDice[0], dealerDice[1]) : null,
    // 认领窗口详情 (让客户端恢复 CLAIM_OFFER 按钮)
    claimOffer:
      core.claim && core.claim.offers[seat]
        ? {
            tile: core.claim.tile,
            fromSeat: core.claim.fromSeat,
            options: core.claim.offers[seat],
            deadline: core.claim.deadline, // 使用 claim 对象存储的原始 deadline, 避免重连时重置
          }
        : null,
    // 自摸选项 (如果当前轮到自己且未在认领窗口, 重新计算)
    selfOptions: isMyTurn && !core.claim ? core.computeSelfOptions(seat) : null,
    // 是否当前轮到自己
    isMyTurn,
    // 碰后必须先出牌 (服务器已在 CLAIM 校验, 此字段用于客户端提示)
    mustDiscardOnly: isMyTurn && core.mustDiscardOnly,
  };
}

// ---------------- WebSocket ----------------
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
  server,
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

const HEARTBEAT_INTERVAL_MS = 15 * 1000;
const HEARTBEAT_TIMEOUT_MS = 30 * 1000; // 连续 2 次无 pong 视为断线
function startHeartbeat() {
  setInterval(() => {
    const now = Date.now();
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
    if (seat !== undefined && seat >= 0 && seats[seat] && seats[seat]!.ws === ws) {
      seats[seat]!.lastPongAt = Date.now();
    }
  });
  logger.info('ws', '新连接', { ip: clientIp, total: totalConnections });
  // 新连接先收到当前房间状态 (供大厅预览)
  send(ws, { type: MSG.ROOM_STATE, seats: roomSeatList(), phase: core.phase });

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
      send(ws, { type: MSG.ERROR, msg: '消息发送过快' });
      ws.close(1008, 'rate limit exceeded');
      return;
    }
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(String(raw)) as Record<string, unknown>;
    } catch {
      logger.warn('ws', '非法 JSON 消息', { raw: raw.toString().slice(0, 100) });
      send(ws, { type: MSG.ERROR, msg: '非法 JSON 消息' });
      return;
    }
    // 消息体类型校验
    if (!m || typeof m.type !== 'string') {
      logger.warn('ws', '消息缺少 type 字段', m);
      send(ws, { type: MSG.ERROR, msg: '消息缺少 type 字段' });
      return;
    }
    try {
      handleMessage(ws, m);
    } catch (e: unknown) {
      // 单条消息异常不应打断整个连接
      const err = e as Error;
      logger.error('ws', '消息处理异常', { type: m.type, err: err.message, stack: err.stack });
      send(ws, { type: MSG.ERROR, msg: '服务器内部错误' });
    }
  });

  ws.on('error', (err) => {
    logger.warn('ws', '连接错误', { seat: ws.mySeat, err: err.message });
  });

  ws.on('close', () => {
    const seat = ws.mySeat;
    if (seat !== undefined && seat >= 0 && seats[seat] && seats[seat]!.ws === ws) {
      const name = seats[seat]!.name;
      restartReady.delete(seat);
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
            if (seats[seat]) saveStats(name, seats[seat]!.score, seats[seat]!.consecutiveDealerWins);
            seats[seat] = null;
            restartReady.delete(seat);
            broadcast({ type: MSG.PLAYER_LEFT, seat, name });
            broadcastRoom();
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
      broadcast({
        type: MSG.PLAYER_DISCONNECTED,
        seat,
        name,
        reconnectDeadline: core.phase === PHASE.WAITING ? seats[seat]!.disconnectedAt + TIMING.reconnect : 0,
      });
      broadcastRoom();
    }
  });
});

// ---------------- 消息处理 ----------------
function handleMessage(ws: WebSocket, m: Record<string, unknown>) {
  const handler = HANDLERS[m.type as string];
  if (!handler) {
    logger.warn('ws', '未知消息类型', { type: m.type, seat: ws.mySeat });
    return;
  }
  handler(ws, m);
}

// 检查全员断线状态, 启动兜底重置定时器
function checkAllDisconnected() {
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
            if (seats[i]) saveStats(seats[i]!.name, seats[i]!.score, seats[i]!.consecutiveDealerWins);
            seats[i] = null;
          }
          core.resetRoundState(); // 一局状态 + restartReady + winBc 快照一次清干净
          broadcast({ type: MSG.ROOM_STATE, seats: roomSeatList() });
          broadcast({ type: MSG.PHASE, phase: PHASE.WAITING });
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

// 重置一局数据 (4 人到齐 / 再来一局 共用)
function resetRoundState() {
  // 一局状态全在 GameCore 里; 房间级的 restartReady 与 winBc 快照由
  // host.onRoundReset 钩子清理, 保证两处不会各自漏清一半。
  core.resetRoundState();
}

// seatToken 校验: 已发过 token 时, 客户端必须携带正确 token 才能重连/刷新。
// 例外: token 发放后 3s 内允许无 token (WELCOME 可能丢失, 3s 宽限兼顾死锁与抢座风险)
const SEAT_TOKEN_GRACE_MS = 3000;

function seatTokenMatches(seat: Seat, incomingToken: string | undefined): boolean {
  if (!seat.seatToken) return true;
  if (!incomingToken && Date.now() - (seat.tokenIssuedAt || 0) < SEAT_TOKEN_GRACE_MS) {
    logger.info('security', '宽限期内允许无 token 重连', { name: seat.name });
    return true;
  }
  return incomingToken === seat.seatToken;
}

// 重连/刷新共用的座位恢复流程 (校验通过后调用)
function resumeSeat(ws: WebSocket, want: number, opts: { clearReconnectTimer: boolean; alwaysSendState: boolean }) {
  const seat = seats[want]!;
  if (opts.clearReconnectTimer && seat.reconnectTimer) {
    clearTimeout(seat.reconnectTimer);
    seat.reconnectTimer = null;
  }
  seat.ws = ws;
  seat.disconnectedAt = null;
  seat.lastPongAt = Date.now();
  ws.mySeat = want;
  ws.myName = seat.name;
  logger.info('game', '玩家重连成功', { seat: want, name: seat.name, phase: core.phase });
  send(ws, { type: MSG.WELCOME, yourSeat: want, roomSeats: roomSeatList(), seatToken: seat.seatToken });
  broadcast({ type: MSG.PLAYER_RECONNECTED, seat: want, name: seat.name });
  broadcastRoom();
  // 重连成功, 检查是否需要取消全员断线兜底定时器
  checkAllDisconnected();
  // 发送当前游戏状态, 客户端可恢复场景无需刷新
  // (gameOver 时也要发, 让客户端恢复推倒的牌 + 再来一局按钮)
  if (opts.alwaysSendState || core.phase !== PHASE.WAITING || core.gameOver) {
    const reconnectState = buildReconnectState(want);
    send(ws, { type: MSG.RECONNECT_STATE, ...reconnectState });
    logger.debug('game', '发送重连状态包', {
      seat: want,
      handCount: reconnectState.yourHand.length,
      gameOver: core.gameOver,
    });
    // 胡牌后重连, 补发 winBc 快照让客户端恢复"再来一局"按钮
    if (core.gameOver && lastWinBcSnapshot) {
      send(ws, lastWinBcSnapshot);
      logger.info('game', '补发 winBc 快照 (胡牌后重连)', { seat: want });
    }
  }
  // 骰子阶段重连, 如果当前轮到该玩家, 重新发 DICE_TURN
  if (core.phase === PHASE.DICE && core.diceCursor < DICE_ORDER.length) {
    const curSeat = DICE_ORDER[core.diceCursor];
    if (curSeat === want) {
      send(ws, { type: MSG.DICE_TURN, seat: want });
    }
  }
}

// 重连窗口期内同名重连 (座位有 disconnectedAt 标记, ws 已断)
function joinReconnect(ws: WebSocket, want: number, incomingName: string, incomingToken?: string) {
  const seat = seats[want];
  if (!seat) return;
  if (seat.name !== incomingName) {
    // 名字不匹配, 拒绝 (避免抢座)
    send(ws, { type: MSG.ERROR, msg: '该座位等待原玩家重连中, 请选其他座位' });
    return;
  }
  if (!seatTokenMatches(seat, incomingToken)) {
    send(ws, { type: MSG.ERROR, msg: 'seatToken 缺失或不匹配, 无法重连' });
    logger.warn('security', 'seatToken 校验失败, 拒绝重连', {
      seat: want,
      name: incomingName,
      hasToken: !!incomingToken,
    });
    return;
  }
  resumeSeat(ws, want, { clearReconnectTimer: true, alwaysSendState: false });
}

// 浏览器刷新重连 (旧 ws 还在, 名字相同)
// 浏览器刷新时旧 ws 断开和新 ws 连接有竞态, 旧 close 可能晚到,
// 否则推倒牌后没点下一局就刷新, 会进"座位已被占用"分支连不上
function joinRefresh(ws: WebSocket, want: number, incomingToken?: string) {
  const seat = seats[want];
  if (!seat) return;
  if (!seatTokenMatches(seat, incomingToken)) {
    send(ws, { type: MSG.ERROR, msg: 'seatToken 缺失或不匹配, 无法重连' });
    logger.warn('security', 'seatToken 校验失败 (refresh), 拒绝重连', { seat: want, hasToken: !!incomingToken });
    return;
  }
  const oldWs = seat.ws;
  // 先移除旧 ws 的 message 监听器, 阻止后续消息处理 (避免竞态)
  // 保留 close 监听器, 让 oldWs.close() 触发 close 处理器清理计数器
  // (close 处理器内的 seats[seat].ws === ws 检查会跳过 seat 清理, 因 seat.ws 已被新 ws 替换)
  if (oldWs) {
    try {
      oldWs.removeAllListeners('message');
      oldWs.close();
    } catch {
      /* 已关闭 */
    }
  }
  resumeSeat(ws, want, { clearReconnectTimer: false, alwaysSendState: true });
}

// 正常占座 (座位空闲)
function joinNew(ws: WebSocket, want: number, incomingName: string) {
  if (seats[want] && seats[want].ws && seats[want].ws !== ws) {
    send(ws, { type: MSG.SEAT_FULL, seat: want });
    return;
  }
  // 生成 seatToken (仅首次入座时生成, 重连沿用原 token)
  const newSeatToken = generateSeatToken();
  // 游戏进行中, 座位不应为空 (清座只在 WAITING 阶段或全员断线兜底后发生,
  // 超时后 phase 会被重置为 WAITING). 若此处真的进入该分支, 视为状态异常, 拒绝入座.
  if (core.phase !== PHASE.WAITING && !seats[want]) {
    send(ws, { type: MSG.ERROR, msg: '游戏已开始, 不可加入' });
    logger.warn('game', '游戏进行中检测到空座, 拒绝入座 (状态异常)', {
      seat: want,
      name: incomingName,
      phase: core.phase,
    });
    return;
  }
  ws.mySeat = want;
  ws.myName = incomingName;
  // 新占座时若同名玩家有上一次会话的累计计分/连庄计数, 恢复之
  const prevStats = loadStats(incomingName);
  seats[want] = {
    ws,
    name: incomingName,
    lastPongAt: Date.now(),
    disconnectedAt: null,
    reconnectTimer: null,
    seatToken: newSeatToken,
    tokenIssuedAt: Date.now(),
    score: prevStats ? prevStats.score : 0,
    consecutiveDealerWins: prevStats ? prevStats.consecutiveDealerWins : 0,
  };
  logger.info('game', '玩家入座', { seat: want, name: incomingName });
  send(ws, { type: MSG.WELCOME, yourSeat: want, roomSeats: roomSeatList(), seatToken: newSeatToken });
  broadcastRoom();
  // 4人满 -> 进入骰子阶段
  if (seats.every((s) => s && s.ws) && core.phase === PHASE.WAITING) {
    resetRoundState();
    logger.info('game', '4 人到齐, 进入骰子阶段');
    tick(() => core.startDicePhase(), 500);
  }
}

const HANDLERS: Record<string, (ws: WebSocket, m: Record<string, unknown>) => void> = {
  [MSG.JOIN](ws, m) {
    // 必须指定座位 (由游戏页传入), 不再自动分配
    if ((ws.mySeat ?? -1) >= 0) return;
    const want = m.seat as number;
    if (want == null || want < 0 || want > 3) {
      send(ws, { type: MSG.ERROR, msg: '请选择座位' });
      return;
    }
    const incomingName = sanitizeText(m.name, 12) || '玩家' + want;
    const incomingToken = m.seatToken as string | undefined;

    // 分支1: 重连窗口期内同名重连 (座位有 disconnectedAt 标记)
    if (seats[want] && !seats[want].ws && seats[want].disconnectedAt) {
      return joinReconnect(ws, want, incomingName, incomingToken);
    }
    // 分支2: 浏览器刷新重连 (旧 ws 还在, 名字相同)
    if (seats[want] && seats[want].ws && seats[want].name === incomingName) {
      return joinRefresh(ws, want, incomingToken);
    }
    // 分支3: 正常占座
    return joinNew(ws, want, incomingName);
  },

  [MSG.ROLL_DICE](ws) {
    if (core.phase !== PHASE.DICE) return;
    const curSeat = DICE_ORDER[core.diceCursor];
    if (ws.mySeat !== curSeat) {
      send(ws, { type: MSG.ERROR, msg: '还没轮到你投骰子' });
      return;
    }
    clearDiceTimer();
    core.rollDiceFor(curSeat);
  },

  [MSG.START_DEAL](ws) {
    if (core.phase !== PHASE.DEAL || core.dealing) {
      if (core.dealing) send(ws, { type: MSG.ERROR, msg: '发牌进行中' });
      return;
    }
    if (ws.mySeat !== core.dealer) {
      send(ws, { type: MSG.ERROR, msg: '只有庄家可以开始发牌' });
      return;
    }
    logger.info('game', '庄家发牌', { dealer: core.dealer });
    core.runDealSequence(core.dealer, false);
  },

  [MSG.TEST_DEAL](ws, m) {
    // 安全守护: 测试发牌仅在 TEST_MODE 或 MANUAL_TEST 时可用
    if (core.dealing) {
      send(ws, { type: MSG.ERROR, msg: '发牌进行中' });
      return;
    }
    if (!TEST_DEAL_ENABLED) {
      send(ws, { type: MSG.ERROR, msg: '测试发牌仅在测试模式可用 (NODE_ENV=test 或 MANUAL_TEST=1)' });
      logger.warn('security', '生产环境拒绝 TEST_DEAL 请求', { seat: ws.mySeat });
      return;
    }
    if (core.phase !== PHASE.DEAL) return;
    if (ws.mySeat !== core.dealer) {
      send(ws, { type: MSG.ERROR, msg: '只有庄家可以发牌' });
      return;
    }
    // 客户端按钮不发 scenario (默认 'default'), e2e 测试发 {type:'testDeal', scenario:'pong'} 等
    const scenario = (m && (m.scenario as string)) || 'default';
    logger.info('game', '庄家测试发牌', { dealer: core.dealer, scenario });
    core.runDealSequence(core.dealer, true, scenario);
  },

  [MSG.RESTART](ws) {
    if (!core.gameOver && core.phase !== PHASE.WAITING) return;
    const seat = ws.mySeat ?? -1;
    if (seat < 0) {
      send(ws, { type: MSG.ERROR, msg: '未入座' });
      return;
    }
    if (!seats.every((s) => s)) {
      send(ws, { type: MSG.ERROR, msg: '需4人在座' });
      return;
    }
    restartReady.add(seat);
    // 广播当前准备进度
    broadcast({
      type: MSG.RESTART_PROGRESS,
      ready: [...restartReady],
      total: 4,
    });
    if (restartReady.size >= 4) {
      resetRoundState();
      logger.info('game', '全员准备, 再来一局', { initiator: seat });
      tick(() => core.startDicePhase(), 300);
    }
  },

  [MSG.DISCARD](ws, m) {
    if (core.phase !== PHASE.PLAY || core.gameOver) return;
    const bySeat = ws.mySeat;
    if (bySeat == null || bySeat < 0) return;
    // 校验出牌合法性 (回合归属 / 认领窗口 / 手牌持有)
    const validation = validateDiscard(core.hands[bySeat], m.tileId as number, core.currentTurn, bySeat, !!core.claim);
    if (!validation.ok) {
      send(ws, { type: MSG.ERROR, msg: validation.reason! });
      return;
    }
    // 从该家暗手牌移除这张牌(权威)
    const idx = core.hands[bySeat].findIndex((t) => t.id === m.tileId);
    if (idx < 0) {
      send(ws, { type: MSG.ERROR, msg: '你没有这张牌' });
      return;
    }
    const tile = core.hands[bySeat].splice(idx, 1)[0];
    // 弃牌坐标不再由客户端发送 (单一布局源在 constants.ts/discardCell),
    // 服务端只验证合法性, 落点 idx 由 performDiscard 内部基于 discards[bySeat].length 计算
    core.performDiscard(bySeat, tile, false);
  },

  [MSG.CLAIM](ws, m) {
    if (core.phase !== PHASE.PLAY || core.gameOver) return;
    const seat = ws.mySeat ?? -1;
    const action = m.action as 'win' | 'kong' | 'pong' | 'ckong' | 'addKong' | 'pass';
    // A) 弃牌认领窗口
    if (core.claim && core.claim.offers[seat]) {
      if (action === 'pass' || core.claim.offers[seat].includes(action)) {
        // 仅 win/kong/pong/pass 进入 responses (ckong/addKong 走 B 分支)
        const claimAction: 'win' | 'kong' | 'pong' | 'pass' =
          action === 'win' || action === 'kong' || action === 'pong' || action === 'pass' ? action : 'pass';
        core.claim.responses[seat] = { action: claimAction, value: m.value as Tile | undefined };
        // 所有可认领者都已响应 → 立即裁决
        const allAnswered = Object.keys(core.claim.offers).every((s) => core.claim!.responses[+s]);
        if (allAnswered) core.resolveClaims();
      }
      return;
    }
    // B) 自己回合的自摸操作(自摸胡 / 暗杠 / 续杠)
    // 碰后必须先出牌 (mustDiscardOnly), 不允许再声明自摸胡/暗杠/续杠
    if (seat === core.currentTurn && !core.claim && !core.mustDiscardOnly) {
      if (action === 'win') {
        if (canWin(core.hands[seat], core.melds[seat].length)) {
          core.doWin(seat, null, -1, true, {
            // 杠后补牌自摸 → 杠上开花; 牌墙已空的自摸 → 海底捞月
            isAfterKong: seat === core.kongDrawSeat,
            isLastTile: core.isLastTileDrawn(),
          });
        }
        return;
      }
      if (action === 'ckong' || action === 'addKong') {
        core.doKong(seat, action, m.value as Tile);
        return;
      }
    }
  },
};

// ---------------- 局域网 IP 提示 ----------------
function lanIPs(): string[] {
  const ifaces = os.networkInterfaces();
  const out: string[] = [];
  for (const name of Object.keys(ifaces)) {
    const list = ifaces[name];
    if (!list) continue;
    for (const it of list) {
      if (it.family === 'IPv4' && !it.internal) out.push(it.address);
    }
  }
  return out;
}

// ---------------- 启动 ----------------
// 仅当 server.ts 是主入口时启动服务器 (作为测试 import 时不启动)
// 例外: Vite dev 插件通过 import('./server.ts') 动态导入时, 用 START_SERVER=1 强制启动
const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === __filename;
const forceStart = process.env.START_SERVER === '1';
if (isMainModule || forceStart) {
  // 生产模式检查 dist/ 必须存在, 否则拒绝启动 (避免意外回退 dev 模式暴露 testDealBtn)
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.join(__dirname, 'dist');
    if (!fs.existsSync(distDir) || !fs.existsSync(path.join(distDir, 'game.html'))) {
      console.error('\n  [FATAL] 生产模式 (NODE_ENV=production) 但 dist/ 不存在或不完整');
      console.error('  请先执行: npm run build');
      console.error('  或检查 dist/game.html 是否存在\n');
      process.exit(1);
    }
  }
  // 双栈监听 (不指定 host), 兼容 IPv4 + IPv6
  // 避免某些系统 ::1 localhost 优先导致 ws://localhost ECONNREFUSED
  server.listen(PORT, () => {
    console.log('\n  雀局 · 联机麻将服务器已启动');
    console.log('  ────────────────────────────────────');
    console.log('  本机:   http://localhost:' + PORT);
    for (const ip of lanIPs()) {
      console.log('  局域网: http://' + ip + ':' + PORT);
    }
    console.log('  ────────────────────────────────────');
    console.log('  让其他玩家用「局域网」地址打开浏览器\n');
    logger.info('server', '服务器已启动', { port: PORT, logLevel: process.env.LOG_LEVEL || 'info' });
  });
  startHeartbeat();
}

// ---------------- Graceful Shutdown ----------------
// 收到 SIGTERM/SIGINT 时: 停止接受新连接, 广播关闭通知, 等连接 drain 后退出
let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('server', '收到 ' + signal + ', 准备关闭');

  // 通知所有客户端 (用 ERROR 代替专用 SHUTDOWN 协议, 客户端 showError)
  broadcast({ type: MSG.ERROR, msg: '服务器即将关闭' });

  // 给客户端 2s 收到通知 (移动网络需要更长), 然后强制断开所有连接
  // 测试模式下压缩到 50ms
  tick(() => {
    for (const s of seats) {
      if (s && s.ws && s.ws.readyState === s.ws.OPEN) {
        try {
          s.ws.close();
        } catch {
          /* 忽略 */
        }
      }
    }
    server.close(() => {
      logger.info('server', '已关闭');
      process.exit(0);
    });
    tick(() => process.exit(0), 2000);
  }, 2000);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
// 致命错误后必须退出: 进程状态可能已损坏, 继续服务风险高
// 配合进程管理器 (pm2/systemd/k8s) 自动重启
process.on('uncaughtException', (err) => {
  logger.error('fatal', 'uncaughtException, 准备退出', { err: err.message, stack: err.stack });
  setTimeout(() => process.exit(1), 1000);
});
// unhandledRejection 不退出: 单个请求的异步异常不应该让整个服务器下线
// (一条畸形请求就能打挂全服)。请求级异常应在各自 try/catch 内消化,
// 这里只记录并继续服务。真正状态损坏的同步异常仍由 uncaughtException 处理。
process.on('unhandledRejection', (reason) => {
  logger.error('unhandledRejection', '已记录, 进程继续运行', {
    reason: reason instanceof Error ? { err: reason.message, stack: reason.stack } : String(reason),
  });
});

// 导出内部函数供单元测试
// 一局状态读自 GameCore; 座位信息仍是本文件持有的房间级状态。
function getState() {
  return {
    phase: core.phase,
    seats: seats.map((s) => (s ? { name: s.name, ready: !!s.ws, disconnectedAt: s.disconnectedAt } : null)),
    dealer: core.dealer,
    currentTurn: core.currentTurn,
    handCounts: [...core.handCounts],
    hands: core.hands.map((h) => h.slice()),
    melds: core.melds.map((ms) => ms.slice()),
    gameOver: core.gameOver,
  };
}

// 供测试驱动一局: 直接把牌从牌墙发到某家手里 (与 GameCore.drawForSeat 同一实现)
function drawForSeat(seat: number, fromBack = false) {
  return core.drawForSeat(seat, fromBack);
}

export {
  buildDeck,
  buildTestDeck,
  buildReconnectState,
  sanitizeText,
  originAllowed,
  playerOrderOf,
  resetRoundState,
  getState,
  // 供回归测试验证牌墙头尾游标不交叉 (杠后摸牌不发出重复牌)
  drawForSeat,
};

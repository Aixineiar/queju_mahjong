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
import {
  tileKey,
  canWin,
  calcScore,
  tenpai,
  type Tile,
  type Meld as LibMeld,
  type WaitTile,
} from './lib/mahjong.ts';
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
import type { Seat, Meld, Claim } from './server/types.ts';
import { resolveClaim, calcNextDealer, validateDiscard, calcClaimOptions, type SimpleTile } from './lib/game-flow.ts';
import { saveStats, loadStats } from './server/stats.ts';
import { computeSelfOptionsPure } from './lib/self-options.ts';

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
// P3-fix: 项目根 lib/ 目录 — 单人模式 engine.ts import '/lib/*.ts' 时,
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
        phase,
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
      `queju_phase_current ${phase === 'waiting' ? 0 : phase === 'dice' ? 1 : phase === 'deal' ? 2 : 3}`,
      '',
      '# HELP queju_game_over Whether game is over (0/1)',
      '# TYPE queju_game_over gauge',
      `queju_game_over ${gameOver ? 1 : 0}`,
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
      phase,
      occupiedSeats: seats.filter(Boolean).length,
      connectedSeats: seats.filter((s) => s && s.ws).length,
      isFull: seats.every((s) => s),
      dealer,
      currentTurn,
      gameOver,
      wallRemaining: Math.max(0, backCursor - dealCursor + 1),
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
let phase: string = PHASE.WAITING;

// 一局数据
let deck: Tile[] = []; // [{id,type,value}], 已洗好的发牌队列(含4副)
let dealCursor = 0; // 从前取(发牌/正常摸牌)
let backCursor = 0; // 从尾取(杠后摸牌); 初始 deck.length-1
let diceResults: Record<number, number[]> = {}; // seat -> [a,b]
let diceCursor = 0; // DICE_ORDER 索引
let dealer = -1; // 庄家 seat
// P0-1 修复: 发牌序列幂等标志, 序列进行中拒绝重复进入, 防双击/竞态/重发双倍发牌
let dealing = false;
let currentTurn = -1; // 当前出牌 seat
let handCounts = [0, 0, 0, 0]; // 各家手牌张数(=hands[s].length, 用于广播 handIdx)
let hands: Tile[][] = [[], [], [], []]; // 各家暗手牌 [{id,type,value}...]
// 各家最近摸到的那张牌 id。超时自动代打时优先打这张 (摸切), 而不是随机挑一张 ——
// 随机出牌会把刚摸进的听牌/胡牌张打掉, 对这个玩家是纯粹的损失。
let lastDrawnTileId: (number | null)[] = [null, null, null, null];
let melds: Meld[][] = [[], [], [], []]; // 各家副露 [{kind,tiles:[...],fromSeat}]
// 碰之后当前家只打不摸 (CLAIM 自摸操作的服务器校验 + 重连状态)
let mustDiscardOnly = false;
let claim: Claim | null = null; // 认领窗口
let gameOver = false;
// 最近一次杠后摸牌的座位 (杠上开花番判定; 出牌/回合推进后失效)
let kongDrawSeat = -1;
// 待续杠 (抢杠胡检查用) — { seat, kind:'addKong', value, md }
// 当 addKong 时若有其他玩家可胡这张牌, 先开认领窗口, 无人抢杠胡后才真正续杠
let pendingKong: { seat: number; kind: string; value: Tile; md: Meld } | null = null;
const restartReady = new Set<number>(); // 已点"再来一局"的 seat 集合
let discards: Tile[][] = [[], [], [], []];
// 权威的"最后一次弃牌"记录。
// 不能靠 discards.flat().at(-1) 推导: 那样拿到的是"座位号最大的那家最后一次弃牌",
// 而不是时间上最近的一张 —— 只要最后出牌的不是座位号最大的那家, 重连后客户端
// 的高亮箭头就会指向错误的牌。出牌时记录、开局重置, 顺带省掉每次重连的 flat() 拷贝。
let lastDiscard: { seat: number; tile: Tile } | null = null;
// 缓存最后一次 winBc 消息, 用于胡牌后重连时补发给客户端
// 让玩家重连后能看到胡牌弹窗 + 再来一局按钮
let lastWinBcSnapshot: object | null = null;
// 全员断线兜底定时器, TIMING.allDisconnectedReset 后强制重置 phase=WAITING
let allDisconnectedTimer: NodeJS.Timeout | null = null;

function takeFromHand(seat: number, pred: (t: Tile) => boolean, n: number): Tile[] {
  // 从 hands[seat] 取走 n 张满足 pred 的牌, 返回取走的数组
  const out: Tile[] = [];
  for (let i = hands[seat].length - 1; i >= 0 && out.length < n; i--) {
    if (pred(hands[seat][i])) {
      out.push(hands[seat].splice(i, 1)[0]);
    }
  }
  handCounts[seat] = hands[seat].length;
  return out;
}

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

// P2-4 修复: 牌墙剩余张数 (麻将客户端一级信息), 头尾游标交叉即 0
function wallRemaining(): number {
  return Math.max(0, backCursor - dealCursor + 1);
}

// ---------------- 牌堆生成与洗牌 ----------------
function buildDeck(): Tile[] {
  const d: Tile[] = [];
  let id = 0;
  const numericSuits = ['wan', 'tong', 'tiao'] as const;
  for (const type of numericSuits) {
    for (let v = 1; v <= 9; v++) {
      for (let k = 0; k < 4; k++) d.push({ id: id++, type, value: v as Tile['value'] });
    }
  }
  // 字牌: 东南西北中發白 各4
  const fengValues: Tile['value'][] = ['東', '南', '西', '北', '中', '發', '白'];
  fengValues.forEach((c) => {
    for (let k = 0; k < 4; k++) d.push({ id: id++, type: 'feng', value: c });
  });
  // Fisher-Yates 洗牌
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

// 发牌顺序: 以庄家为起点, 顺时针 (南0->西1->北2->东3 的环), 庄家是环起点
// playerOrder[0] = 庄家
function playerOrderOf(dealerSeat: number): number[] {
  const order: number[] = [];
  for (let i = 0; i < 4; i++) order.push((dealerSeat + i) % 4);
  return order;
}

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

// P3-4 修复: 弃牌落点改由客户端按 idx 计算 (constants.ts/discardCell 单一布局源),
// 服务端不再需要 AUTO_DISCARD_POS 坐标常量 (已删除)

function scheduleActionTimer(seat: number) {
  if (TEST_MODE) return;
  clearActionTimer();
  const token = actionTimerToken;
  actionTimer = tick(() => {
    actionTimer = null;
    if (token !== actionTimerToken || gameOver || phase !== PHASE.PLAY || currentTurn !== seat) return;
    const hand = hands[seat];
    if (!hand.length) return;
    logger.warn('game', '出牌超时, 服务器自动代打', { seat });
    // 摸切: 优先打出刚摸进的那张。随机出牌会把刚摸到的听牌/胡牌张打掉,
    // 对这个玩家是纯粹的损失, 也不符合麻将惯例。摸到的牌已被副露取走时
    // (例如暗杠后) 才回退到随机。
    let pickIdx = hand.findIndex((t) => t.id === lastDrawnTileId[seat]);
    if (pickIdx < 0) pickIdx = Math.floor(Math.random() * hand.length);
    const tile = hand.splice(pickIdx, 1)[0];
    // P3-4 修复: 弃牌坐标改由客户端按 idx 自行计算, 服务端只发 idx
    performDiscard(seat, tile, true);
  }, TIMING.turnTimeout);
}

function scheduleDiceTimer() {
  if (TEST_MODE) return;
  clearDiceTimer();
  if (phase !== PHASE.DICE || diceCursor >= DICE_ORDER.length) return;
  const seat = DICE_ORDER[diceCursor];
  const token = diceTimerToken;
  diceTimer = tick(() => {
    diceTimer = null;
    if (token !== diceTimerToken || phase !== PHASE.DICE || diceCursor >= DICE_ORDER.length) return;
    if (DICE_ORDER[diceCursor] !== seat) return;
    logger.warn('game', '投骰子超时, 服务器自动代投', { seat });
    rollDiceFor(seat);
  }, TIMING.diceTimeout);
}

function scheduleDealTimer() {
  if (TEST_MODE) return;
  clearDealTimer();
  const token = dealTimerToken;
  dealTimer = tick(() => {
    dealTimer = null;
    if (token !== dealTimerToken || phase !== PHASE.DEAL) return;
    logger.warn('game', '发牌超时, 服务器自动开始发牌', { dealer });
    runDealSequence(dealer, false);
  }, TIMING.dealTimeout);
}

// ---------------- 阶段推进 ----------------
function startDicePhase() {
  phase = PHASE.DICE;
  diceResults = {};
  diceCursor = 0;
  broadcast({ type: MSG.PHASE, phase: PHASE.DICE });
  // 第一个投骰子的: DICE_ORDER[0] = 东(3)
  const firstSeat = DICE_ORDER[0];
  broadcast({ type: MSG.DICE_TURN, seat: firstSeat });
  scheduleDiceTimer();
}

// 某家投骰子 (玩家点击或超时自动代投共用)
function rollDiceFor(seat: number) {
  const a = 1 + Math.floor(Math.random() * 6);
  const b = 1 + Math.floor(Math.random() * 6);
  diceResults[seat] = [a, b];
  broadcast({ type: MSG.DICE_ROLL_START, seat });
  broadcast({ type: MSG.DICE_RESULT, seat, values: [a, b], sum: a + b });
  // 客户端收到 DICE_RESULT 后播放完整动画 (1700ms), 等动画播完 + 余量再进入下一位
  tick(nextDice, TEST_MODE ? 50 : TIMING.diceAnim + 500);
}

function nextDice() {
  clearDiceTimer();
  diceCursor++;
  if (diceCursor >= DICE_ORDER.length) {
    // 全部投完 -> 选庄 (点数最高者为庄, 同点按投掷顺序, 先投者胜)
    let best = -1,
      bestSum = -1;
    for (const seat of DICE_ORDER) {
      const s = (diceResults[seat] || []).reduce((a, b) => a + b, 0);
      if (s > bestSum) {
        bestSum = s;
        best = seat;
      }
    }
    dealer = best;
    phase = PHASE.DEAL;
    const dealerDice = diceResults[dealer] || [1, 1];
    const diceSum = dealerDice[0] + dealerDice[1];
    const diceMin = Math.min(dealerDice[0], dealerDice[1]);
    broadcast({ type: MSG.PHASE, phase: PHASE.DEAL, dealer, diceSum, diceMin });
    scheduleDealTimer();
    return;
  }
  broadcast({ type: MSG.DICE_TURN, seat: DICE_ORDER[diceCursor] });
  scheduleDiceTimer();
}

// 发牌: 3 轮 x 4 张 x 4 家 (每人 12 张) + 第 4 轮跳牌 (庄 2 / 闲各 1)。
// test=true 时用预置手牌 (buildTestDeck), 牌墙=剩余牌。
// 第 4 轮的牌标记 jump:true, 客户端用 popWallTileJumpDeal 按跳牌顺序取牌。
function runDealSequence(dealerSeat: number, test: boolean, scenario: string = 'default') {
  if (dealing) return; // 幂等: 进行中的发牌拒绝重入
  dealing = true;
  clearDealTimer();
  const order = playerOrderOf(dealerSeat); // [庄, 庄+1, 庄+2, 庄+3]
  const handIdx = [0, 0, 0, 0];

  const sequence: { seat: number; jump: boolean }[] = [];
  for (let r = 0; r < 3; r++) {
    for (const p of order) {
      for (let k = 0; k < 4; k++) sequence.push({ seat: p, jump: false });
    }
  }
  // 第4轮: 庄家跳牌2张 + 闲家各1张, 都标记 jump:true (客户端按特殊顺序取)
  sequence.push({ seat: order[0], jump: true });
  sequence.push({ seat: order[0], jump: true });
  for (let k = 1; k < 4; k++) sequence.push({ seat: order[k], jump: true });

  // 两种模式的取牌来源不同: 测试模式从预置手牌按发牌顺序取, 正常模式从牌墙取
  let takeTile: (seat: number) => Tile | null;
  if (test) {
    const { preHands, rest } = buildTestDeck(scenario);
    // preHands[0] 是庄家(14张); 庄家实际是 dealerSeat, 把"14张那份"分给庄家
    hands = [[], [], [], []];
    hands[dealerSeat] = preHands[0].slice();
    order.slice(1).forEach((seat, idx) => {
      hands[seat] = preHands[idx + 1].slice();
    });
    for (let s = 0; s < 4; s++) handCounts[s] = hands[s].length;
    // 牌墙: rest 在前(正常摸), 末尾留给杠后摸
    deck = rest.slice();
    dealCursor = 0;
    backCursor = deck.length - 1;
    const tileCursor = [0, 0, 0, 0];
    takeTile = (seat: number) => hands[seat][tileCursor[seat]++] ?? null;
  } else {
    takeTile = () => deck[dealCursor++] ?? null;
  }

  let i = 0;
  (function dealNext() {
    if (i >= sequence.length) return finishDeal(order); // finishDeal 重置 dealing=false
    const { seat, jump } = sequence[i];
    const tile = takeTile(seat);
    if (!tile) {
      // 牌墙中途耗尽 (理论上不可能): 记录错误并直接完成发牌, 避免整局卡死
      logger.error('game', '发牌中途牌墙耗尽', { dealt: i, total: sequence.length });
      return finishDeal(order); // finishDeal 内会重置 dealing=false
    }
    if (!test) {
      hands[seat].push(tile);
      handCounts[seat] = hands[seat].length;
    }
    // DEAL 消息按接收者过滤, 对手只收 id 不收 type/value (防作弊)
    for (let s = 0; s < 4; s++) {
      const seatObj = seats[s];
      if (!seatObj || !seatObj.ws || seatObj.ws.readyState !== seatObj.ws.OPEN) continue;
      const isOwner = s === seat;
      send(seatObj.ws, {
        type: MSG.DEAL,
        tile: isOwner ? { id: tile.id, type: tile.type, value: tile.value } : { id: tile.id, isBack: true },
        toSeat: seat,
        handIdx: handIdx[seat],
        faceUp: isOwner,
        jump: !!jump,
      });
    }
    handIdx[seat]++;
    i++;
    tick(dealNext, TEST_MODE ? 40 : TIMING.dealStep);
  })();
}

function finishDeal(order: number[]) {
  dealing = false; // P0-1: 释放幂等锁, 在所有发牌路径终点都需调用
  currentTurn = order[0]; // 庄家先出
  phase = PHASE.PLAY;
  broadcast({ type: MSG.DEAL_END });
  broadcast({ type: MSG.PHASE, phase: PHASE.PLAY, turn: currentTurn, dealer });
  broadcast({ type: MSG.TURN_CHANGE, seat: currentTurn, lastDiscardBy: -1, draw: false, wallRemaining: wallRemaining() });
  sendSelfOptions(currentTurn);
  scheduleActionTimer(currentTurn);
}

// ---------------- 摸牌 / 回合推进 ----------------
function drawForSeat(seat: number, fromBack: boolean) {
  // 头尾游标交叉即牌墙耗尽 (正常摸 dealCursor++ 与杠后摸 backCursor-- 相遇),
  // 必须先于取牌判断, 否则会发出已被取走的重复牌
  if (dealCursor > backCursor) return null;
  const tile = fromBack ? deck[backCursor--] : deck[dealCursor++];
  if (!tile) {
    return null;
  }
  hands[seat].push(tile);
  handCounts[seat] = hands[seat].length;
  lastDrawnTileId[seat] = tile.id ?? null;
  // DRAW_BC 消息按接收者过滤, 对手只收 id 不收 type/value
  for (let s = 0; s < 4; s++) {
    const seatObj = seats[s];
    if (!seatObj || !seatObj.ws || seatObj.ws.readyState !== seatObj.ws.OPEN) continue;
    const isOwner = s === seat;
    send(seatObj.ws, {
      type: MSG.DRAW_BC,
      bySeat: seat,
      handIdx: handCounts[seat] - 1,
      tile: isOwner ? { id: tile.id, type: tile.type, value: tile.value } : { id: tile.id, isBack: true },
      fromBack: !!fromBack,
    });
  }
  return tile;
}

// 自摸后可操作项 (自摸胡/暗杠/续杠) + 听牌提示; 供实时下发与重连恢复共用
interface SelfOptionsPayload {
  canWin: boolean;
  ckong: { type: string; value: number | string }[];
  addKong: { type: string; value: number | string }[];
  // 听牌提示: 14 张时枚举"打哪张听哪些牌"; 13 张时直接给出当前听的牌
  tenpaiHints: { discard: { type: string; value: number | string } | null; waits: WaitTile[] }[] | null;
}

function computeSelfOptions(seat: number): SelfOptionsPayload {
  // P1-2 安全分步: 委托给纯函数 computeSelfOptionsPure, 不再直接读模块级 hands/melds
  return computeSelfOptionsPure(hands[seat], melds[seat] as unknown as LibMeld[]);
}

// 计算并下发某家"自摸后"可操作项; 无可操作也不听牌则不发
function sendSelfOptions(seat: number) {
  if (gameOver) return;
  const s = seats[seat];
  if (!s) return;
  const opts = computeSelfOptions(seat);
  if (opts.canWin || opts.ckong.length || opts.addKong.length || opts.tenpaiHints) {
    send(s.ws, { type: MSG.SELF_OPTIONS, ...opts });
  }
}

// 正常推进到下一家: 下家摸一张, 再给自摸选项
// delay: 弃牌抛物线落桌(~460ms)后再停留约2秒, 让大家看清, 再给下家摸牌
function advanceTurn(delay: number = TIMING.turnDelay) {
  if (gameOver) return;
  claim = null;
  mustDiscardOnly = false;
  kongDrawSeat = -1;
  const next = (currentTurn + 1) % 4;
  currentTurn = next;
  tick(() => {
    if (gameOver || currentTurn !== next) return;
    // P1-1 修复: 断线玩家不再跳过回合, 而是走与超时相同的代打路径
    // (drawForSeat 广播给其他在线玩家可见, scheduleActionTimer 60s 后代打出牌)
    // 这样断线玩家的手牌数随回合同步推进, 重连后状态一致
    if (!seats[next]) {
      logger.warn('game', '下一家座位不存在, 跳过', { next });
      advanceTurn(20);
      return;
    }
    broadcast({ type: MSG.TURN_CHANGE, seat: next, lastDiscardBy: -1, draw: true, wallRemaining: wallRemaining() });
    const drawn = drawForSeat(next, false);
    if (!drawn) {
      handleDraw();
      return;
    }
    sendSelfOptions(next);
    scheduleActionTimer(next);
  }, delay);
}

// 全家手牌/副露的协议快照 (WIN_BC 广播用)
function snapshotHandsOut() {
  return hands.map((h) => h.map((t) => ({ id: t.id, type: t.type, value: t.value })));
}
function snapshotMeldsOut() {
  return melds.map((ms) =>
    ms.map((md) => ({
      kind: md.kind,
      tiles: md.tiles.map((t) => ({ id: t.id, type: t.type, value: t.value })),
      fromSeat: md.fromSeat,
      meldIdx: md.meldIdx,
      upgrade: !!md.upgrade,
    }))
  );
}

// 流局处理 — 牌墙空时广播 WIN_BC { seat: -1, draw: true }, 重置游戏
function handleDraw() {
  logger.info('game', '牌墙已空, 流局');
  clearAutoTimers();
  gameOver = true;
  phase = PHASE.WAITING;
  // 流局听牌罚分 — 不听者各 -1 番, 听者平分
  const tenpaiResults = seats.map((s, i) => {
    if (!s) return false;
    try {
      const hand = hands[i];
      // 听牌长度随副露数变化: 零副露 13 张, 每多一个副露少 3 张。
      // 硬编码 13 会让所有碰/杠过的家一律被误判成"未听牌", 每次流局白扣 1 番。
      const waitLen = (4 - melds[i].length) * 3 + 1;
      if (hand.length === waitLen) {
        const waits = tenpai(hand, melds[i].length);
        return waits.length > 0;
      }
      return false;
    } catch {
      return false;
    }
  });
  // 只统计实际坐了人的座位。用 4 - listeners 会把空座位算成"不听牌者",
  // 与下面只给在场座位结算的循环不一致, 导致奖罚数额对不上。
  const occupied = seats.map((s) => !!s);
  const listeners = tenpaiResults.filter((r, i) => r && occupied[i]).length;
  const nonListeners = tenpaiResults.filter((r, i) => !r && occupied[i]).length;
  // listeners < 4 是冗余条件 (nonListeners > 0 已蕴含), 去掉
  if (listeners > 0 && nonListeners > 0) {
    // 不听者各 -1, 听者各 +(nonListeners/listeners) 番 (取整)
    const penalty = 1;
    const reward = Math.floor((nonListeners * penalty) / listeners);
    for (let i = 0; i < 4; i++) {
      if (!seats[i]) continue;
      if (tenpaiResults[i]) {
        seats[i]!.score += reward;
      } else {
        seats[i]!.score -= penalty;
      }
    }
    logger.info('game', '流局听牌罚分', { listeners, nonListeners, penalty, reward });
  }
  // 规则: 流局连庄 (dealer 不变)
  logger.info('game', '连庄', { dealer, reason: '流局' });
  broadcast({
    type: MSG.WIN_BC,
    seat: -1,
    tile: null,
    fromSeat: -1,
    selfDraw: false,
    draw: true,
    hands: snapshotHandsOut(),
    melds: snapshotMeldsOut(),
    newDealer: dealer,
    isRepeatDealer: true,
    score: null,
    // 累计计分快照
    scores: seats.map((s) => (s ? s.score : 0)),
    // 流局听牌信息
    tenpai: tenpaiResults,
  });
  broadcastRoom();
  // P2-7 修复: 流局结算后同样保存各家计分
  for (let i = 0; i < 4; i++) {
    if (seats[i]) saveStats(seats[i]!.name, seats[i]!.score, seats[i]!.consecutiveDealerWins);
  }
  broadcast({ type: MSG.PHASE, phase: PHASE.WAITING });
}

// calcClaimOptions 需要的函数签名是 SimpleTile (string type/value),
// Tile 是其子类型, 边界处一次性包装, 避免每家每牌新建闭包
const claimCanWin: (hand: SimpleTile[], meldCount: number) => boolean = (hand, meldCount) =>
  canWin(hand as Tile[], meldCount);
const claimTileKey: (t: SimpleTile) => string = (t) => tileKey(t as Tile);

// 弃牌后: 计算其余三家可认领项, 有则开窗口, 无则推进
// opts.robKong: 抢杠胡场景, 不检查 pong/kong (数学上其他玩家不可能手里还有该牌)
function openClaimWindow(tile: Tile, bySeat: number, opts?: { robKong?: boolean }) {
  const offers: Record<number, string[]> = {}; // seat -> [options]
  for (let s = 0; s < 4; s++) {
    if (s === bySeat || !seats[s]) continue;
    const opts_ = calcClaimOptions(hands[s], melds[s].length, tile, claimCanWin, claimTileKey);
    // robKong 场景: 仅保留 win, 过滤 pong/kong
    const filtered = opts?.robKong ? opts_.filter((o) => o === 'win') : opts_;
    if (filtered.length) offers[s] = filtered;
  }
  if (Object.keys(offers).length === 0) {
    advanceTurn();
    return;
  }
  // 开认领窗口
  const deadline = Date.now() + TIMING.claimWindow;
  claim = { tile, fromSeat: bySeat, offers, responses: {}, timer: null, deadline };
  for (const sStr of Object.keys(offers)) {
    const s = +sStr;
    const seat = seats[s];
    if (seat) send(seat.ws, { type: MSG.CLAIM_OFFER, tile, fromSeat: bySeat, options: offers[s], deadline });
  }
  if (claim) claim.timer = tick(() => resolveClaims(), TIMING.claimWindow);
}

function resolveClaims() {
  if (!claim) return;
  const cur = claim;
  claim = null;
  if (cur.timer) {
    clearTimeout(cur.timer);
    cur.timer = null;
  }
  // 裁决胜者 (胡>杠>碰 优先级, 多家胡取顺时针最近)
  const result = resolveClaim({
    tile: cur.tile,
    fromSeat: cur.fromSeat,
    offers: cur.offers,
    responses: cur.responses,
  });
  const winner = result.winner;
  const winAction = result.winAction;
  if (winner < 0) {
    // 无人抢杠胡, 若有 pendingKong 则真正执行续杠
    if (pendingKong && pendingKong.kind === 'addKong') {
      const pk = pendingKong;
      pendingKong = null;
      // 把临时放回手牌的牌再取出, 完成 addKong
      const one = takeFromHand(pk.seat, (t) => t.type === pk.value.type && t.value === pk.value.value, 1);
      if (one.length === 1) {
        pk.md.kind = 'kong';
        pk.md.tiles.push(one[0]);
        const mIdx = melds[pk.seat].indexOf(pk.md);
        broadcast({
          type: MSG.MELD_BC,
          seat: pk.seat,
          kind: 'kong',
          tiles: pk.md.tiles,
          fromSeat: pk.md.fromSeat,
          meldIdx: mIdx,
          upgrade: true,
        });
        broadcast({ type: MSG.TURN_CHANGE, seat: pk.seat, lastDiscardBy: -1, draw: false, wallRemaining: wallRemaining() });
        kongDrawSeat = pk.seat;
        // 牌墙已空时必须立刻流局: 丢弃 drawForSeat 的返回值会让该家少一张牌,
        // 之后 canWin 再也匹配不上, 整局都带着损坏的手牌数继续打下去。
        if (!drawForSeat(pk.seat, true)) {
          handleDraw();
          return;
        }
        sendSelfOptions(pk.seat);
        scheduleActionTimer(pk.seat);
        return;
      }
      // P2-6 修复: takeFromHand 失败 (状态污染 edge case) 时记错误并推进回合, 避免死局
      logger.error('game', '续杠裁决异常: 手牌未找到目标牌, 回退推进', { seat: pk.seat });
      advanceTurn();
      return;
    }
    advanceTurn();
    return;
  }
  const tile = cur.tile;
  const fromSeat = cur.fromSeat;
  if (winAction === 'win') {
    // 认领窗口开启期间存在 pendingKong 即为抢杠胡
    doWin(winner, tile, fromSeat, false, { isRobKong: !!(pendingKong && pendingKong.kind === 'addKong') });
    return;
  }
  if (winAction === 'kong') {
    // 明杠: 移3张同牌 + 弃牌 → 副露
    const taken = takeFromHand(winner, (t) => tileKey(t) === tileKey(tile), 3);
    const tiles = taken.concat([tile]);
    melds[winner].push({ kind: 'kong', tiles, fromSeat });
    broadcast({
      type: MSG.MELD_BC,
      seat: winner,
      kind: 'kong',
      tiles,
      fromSeat,
      meldIdx: melds[winner].length - 1,
    });
    currentTurn = winner;
    broadcast({ type: MSG.TURN_CHANGE, seat: winner, lastDiscardBy: fromSeat, draw: false, wallRemaining: wallRemaining() });
    kongDrawSeat = winner;
    // 同上: 牌墙已空时立刻流局, 不能让该家带着少一张牌的手继续打
    if (!drawForSeat(winner, true)) {
      handleDraw();
      return;
    }
    sendSelfOptions(winner); // 摸后可能再杠/自摸胡
    scheduleActionTimer(winner);
    return;
  }
  if (winAction === 'pong') {
    const taken = takeFromHand(winner, (t) => tileKey(t) === tileKey(tile), 2);
    const tiles = taken.concat([tile]);
    melds[winner].push({ kind: 'pong', tiles, fromSeat });
    broadcast({
      type: MSG.MELD_BC,
      seat: winner,
      kind: 'pong',
      tiles,
      fromSeat,
      meldIdx: melds[winner].length - 1,
    });
    currentTurn = winner;
    mustDiscardOnly = true;
    // 碰后不摸, 直接打
    broadcast({
      type: MSG.TURN_CHANGE,
      seat: winner,
      lastDiscardBy: fromSeat,
      draw: false,
      mustDiscardOnly: true,
      wallRemaining: wallRemaining(),
    });
    scheduleActionTimer(winner);
    return;
  }
}

function recordDiscard(seat: number, tile: Tile) {
  const rec = { id: tile.id, type: tile.type, value: tile.value } as Tile;
  discards[seat].push(rec);
  lastDiscard = { seat, tile: rec };
}

// 出牌落地 (DISCARD 处理器与超时自动代打共用)
// tile 已从 hands[seat] 移除
// P3-4 修复: 弃牌落点改由客户端按 idx 自行计算 (discardCell), 服务端只发 idx
function performDiscard(seat: number, tile: Tile, auto: boolean) {
  handCounts[seat] = hands[seat].length;
  kongDrawSeat = -1;
  clearActionTimer();
  logger.info('game', auto ? '出牌 (超时自动代打)' : '出牌', {
    seat,
    tile: tile.type + '|' + tile.value,
  });
  recordDiscard(seat, tile);
  // 出牌后"刚摸到的牌"这一状态即失效, 否则下一次代打可能挑中一张已经打掉的牌
  if (lastDrawnTileId[seat] === tile.id) lastDrawnTileId[seat] = null;
  const idx = discards[seat].length - 1;
  broadcast({
    type: MSG.DISCARD_BC,
    tileId: tile.id,
    bySeat: seat,
    idx,
    faceUp: true,
    auto,
    tile: { id: tile.id, type: tile.type, value: tile.value },
  });
  // 进入认领窗口(碰/杠/胡), 无人认领则推进下一家
  openClaimWindow(tile, seat);
}

// 胡牌结算: 番数计算 + 连庄判定 + 累计计分 + 连庄加成
// winCtx 描述和牌方式 (杠上开花/海底捞月/抢杠胡加番用)
function doWin(
  seat: number,
  tile: Tile | null,
  fromSeat: number,
  selfDraw: boolean,
  winCtx: { isAfterKong?: boolean; isLastTile?: boolean; isRobKong?: boolean } = {}
) {
  clearAutoTimers();
  gameOver = true;
  phase = PHASE.WAITING;
  if (claim && claim.timer) {
    clearTimeout(claim.timer);
  }
  claim = null;
  pendingKong = null;
  // 庄家胡牌连庄, 否则下家成为新庄家
  const isDealerWin = seat === dealer;
  let score: { fan: number; breakdown: Array<{ name: string; fan: number; reason: string }> } | null = null;
  let bonusFan = 0; // 连庄加成番数
  let scoreError = false; // P2-2 修复: 算番异常时标记并按基准 1 番结算, 客户端显式提示
  try {
    // 连庄加成: 庄家连续胡牌, 第 N+1 次额外 +N 番 (N=consecutiveDealerWins)
    if (isDealerWin && seats[seat] && seats[seat]!.consecutiveDealerWins > 0) {
      bonusFan = seats[seat]!.consecutiveDealerWins;
    }
    score = calcScore({
      concealed: hands[seat],
      // melds[seat] 的 kind 是 string, lib 的 Meld.kind 是 MeldKind 联合类型,
      // 在协议层边界断言转换 (安全: kind 取值即 'pong'|'kong'|'ckong'|'addKong')
      melds: melds[seat] as unknown as LibMeld[],
      winTile: tile ?? undefined,
      selfDraw,
      isDealer: isDealerWin,
      lacksOneSuitBonus: true, // 雀局特有规则启用
      isAfterKong: !!winCtx.isAfterKong,
      isLastTile: !!winCtx.isLastTile,
      isRobKong: !!winCtx.isRobKong,
    });
    // 累计计分: 胡牌者 +fan, 点炮者 -fan (自摸则其他三家各 -fan)
    if (score && seats[seat]) {
      const totalFan = score.fan + bonusFan;
      seats[seat]!.score += totalFan;
      if (bonusFan > 0) {
        score.breakdown.push({
          name: '连庄加成',
          fan: bonusFan,
          reason: `连续 ${seats[seat]!.consecutiveDealerWins} 次庄家胡牌`,
        });
        score.fan = totalFan;
      }
      if (!selfDraw && fromSeat >= 0 && seats[fromSeat]) {
        // 点炮: 点炮者付全部番数
        seats[fromSeat]!.score -= totalFan;
      } else if (selfDraw) {
        // 自摸: 其他三家各付 fan 番
        for (let s = 0; s < 4; s++) {
          if (s !== seat && seats[s]) seats[s]!.score -= totalFan;
        }
      }
    }
  } catch (e: unknown) {
    logger.error('game', '番数计算失败, 按基准 1 番结算', { err: (e as Error).message });
    score = { fan: 1, breakdown: [{ name: '结算异常', fan: 1, reason: '算番失败, 按基准 1 番计' }] };
    scoreError = true;
  }
  // 更新连庄计数: 庄家胡牌则 +1, 否则清零
  if (isDealerWin && seats[seat]) {
    seats[seat]!.consecutiveDealerWins += 1;
  } else if (seats[dealer] && seats[dealer]!.consecutiveDealerWins > 0) {
    seats[dealer]!.consecutiveDealerWins = 0;
  }
  const prevDealer = dealer;
  dealer = calcNextDealer({ winner: seat, isDraw: false, currentDealer: prevDealer });
  if (dealer === prevDealer) {
    logger.info('game', '连庄', {
      dealer,
      reason: '庄家胡牌',
      consecutiveWins: seats[dealer]?.consecutiveDealerWins || 0,
    });
  } else {
    logger.info('game', '换庄', { from: prevDealer, to: dealer });
  }
  logger.info('game', '胡牌', {
    winner: seat,
    selfDraw,
    fromSeat: selfDraw ? null : fromSeat,
    winningTile: tile ? tile.type + '|' + tile.value : null,
    fan: score ? score.fan : null,
    newDealer: dealer,
  });
  broadcast({
    type: MSG.WIN_BC,
    seat,
    tile,
    fromSeat,
    selfDraw,
    hands: snapshotHandsOut(),
    melds: snapshotMeldsOut(),
    score,
    scoreError,
    newDealer: dealer,
    isRepeatDealer: dealer === prevDealer,
    // 累计计分快照 (让客户端显示当前各家总分)
    scores: seats.map((s) => (s ? s.score : 0)),
  });
  // 胡牌后广播房间状态, 同步累计计分到所有客户端
  broadcastRoom();
  // P2-7 修复: 胡牌结算后立即保存各家计分, 防止后续清座时丢失
  for (let i = 0; i < 4; i++) {
    if (seats[i]) saveStats(seats[i]!.name, seats[i]!.score, seats[i]!.consecutiveDealerWins);
  }
}

// 统一处理暗杠 / 续杠: seat 当前家; kind: 'ckong' 或 'addKong'; value: {type, value} 目标牌
function doKong(seat: number, kind: string, value: Tile) {
  if (kind === 'ckong') {
    const taken = takeFromHand(seat, (t) => t.type === value.type && t.value === value.value, 4);
    if (taken.length !== 4) return false;
    melds[seat].push({ kind: 'ckong', tiles: taken, fromSeat: seat });
    const mIdx = melds[seat].length - 1;
    broadcast({ type: MSG.MELD_BC, seat, kind: 'ckong', tiles: taken, fromSeat: seat, meldIdx: mIdx });
    broadcast({ type: MSG.TURN_CHANGE, seat, lastDiscardBy: -1, draw: false, wallRemaining: wallRemaining() });
    kongDrawSeat = seat;
    // 同上: 牌墙已空时立刻流局, 不能带着少一张牌的手继续打
    if (!drawForSeat(seat, true)) {
      handleDraw();
      return true;
    }
    sendSelfOptions(seat);
    scheduleActionTimer(seat);
    return true;
  }
  if (kind === 'addKong') {
    const md = melds[seat].find(
      (x) => x.kind === 'pong' && x.tiles[0].type === value.type && x.tiles[0].value === value.value
    );
    const one = takeFromHand(seat, (t) => t.type === value.type && t.value === value.value, 1);
    if (!md || one.length !== 1) return false;

    // 抢杠胡检查 — 续杠前先检查其他玩家是否能胡这张牌
    // 若有人能胡, 开认领窗口让其他玩家选择抢杠胡; 无人胡才执行续杠
    const tileForClaim: Tile = { id: -1, type: value.type, value: value.value };
    let canRobKong = false;
    for (let s = 0; s < 4; s++) {
      if (s === seat || !seats[s]) continue;
      // 模拟: 该玩家手里加上这张牌能否胡
      if (canWin(hands[s].concat([tileForClaim]), melds[s].length)) {
        canRobKong = true;
        break;
      }
    }
    if (canRobKong) {
      // 把这张牌放回手牌, 开认领窗口 (其他玩家可选 win 抢杠胡 或 pass)
      hands[seat].push(one[0]);
      handCounts[seat] = hands[seat].length;
      // 暂存续杠意图, 等认领窗口结束 (resolveClaims) 决定是否继续续杠
      pendingKong = { seat, kind: 'addKong', value, md };
      openClaimWindow(tileForClaim, seat, { robKong: true });
      return true;
    }

    md.kind = 'kong';
    md.tiles.push(one[0]);
    const mIdx = melds[seat].indexOf(md);
    broadcast({
      type: MSG.MELD_BC,
      seat,
      kind: 'kong',
      tiles: md.tiles,
      fromSeat: md.fromSeat,
      meldIdx: mIdx,
      upgrade: true,
    });
    broadcast({ type: MSG.TURN_CHANGE, seat, lastDiscardBy: -1, draw: false, wallRemaining: wallRemaining() });
    kongDrawSeat = seat;
    // 同上: 牌墙已空时立刻流局, 不能带着少一张牌的手继续打
    if (!drawForSeat(seat, true)) {
      handleDraw();
      return true;
    }
    sendSelfOptions(seat);
    scheduleActionTimer(seat);
    return true;
  }
  return false;
}

// 包含: 当前阶段、庄家、当前回合、各家骰子、各家手牌张数、自己手牌、各家副露、弃牌堆
function buildReconnectState(seat: number) {
  // 完整重连状态包 — 含 lastDiscardId/wallCursor/claim/selfOptions,
  // 让玩家在任何时候重连都能恢复正常对局
  // 用权威的 lastDiscard 记录, 不再用 discards.flat().at(-1) —— 后者取到的是
  // "座位号最大的那家最后弃的牌", 而非时间上最近的一张。
  const lastDisc = lastDiscard;
  return {
    phase,
    dealer,
    currentTurn,
    gameOver,
    diceResults: { ...diceResults },
    diceCursor,
    diceOrder: DICE_ORDER,
    // 各家手牌张数 (不暴露具体牌值, 仅用于布局)
    handCounts: hands.map((h) => h.length),
    // 自己的暗手牌 (重连后必须看到自己的牌)
    yourHand: hands[seat].map((t) => ({ id: t.id, type: t.type, value: t.value })),
    // 各家副露 (公开信息, 全部可见)
    melds: melds.map((ms) =>
      ms.map((md) => ({
        kind: md.kind,
        tiles: md.tiles.map((t) => ({ id: t.id, type: t.type, value: t.value })),
        fromSeat: md.fromSeat,
      }))
    ),
    discards: discards.map((arr) => arr.map((t) => ({ id: t.id, type: t.type, value: t.value }))),
    // 最后弃牌信息 (客户端高亮箭头用)
    lastDiscardId: lastDisc ? lastDisc.tile.id : null,
    lastDiscardBy: lastDisc ? lastDisc.seat : -1,
    // 牌墙游标 (让客户端知道牌墙消耗到哪了)
    wallCursor: dealCursor,
    wallBackCursor: backCursor,
    wallTotal: deck.length,
    // 骰子信息(让客户端重连时重排 wallTiles, 与服务端 dealCursor 对齐)
    dealerDiceSum: dealer >= 0 && diceResults[dealer] ? diceResults[dealer][0] + diceResults[dealer][1] : null,
    dealerDiceMin: dealer >= 0 && diceResults[dealer] ? Math.min(diceResults[dealer][0], diceResults[dealer][1]) : null,
    // 认领窗口详情 (让客户端恢复 CLAIM_OFFER 按钮)
    claimOffer:
      claim && claim.offers[seat]
        ? {
            tile: claim.tile,
            fromSeat: claim.fromSeat,
            options: claim.offers[seat],
            deadline: claim.deadline, // 使用 claim 对象存储的原始 deadline, 避免重连时重置
          }
        : null,
    // 自摸选项 (如果当前轮到自己且未在认领窗口, 重新计算)
    selfOptions: currentTurn === seat && phase === PHASE.PLAY && !gameOver && !claim ? computeSelfOptions(seat) : null,
    // 是否当前轮到自己
    isMyTurn: currentTurn === seat && phase === PHASE.PLAY && !gameOver,
    // 碰后必须先出牌 (服务器已在 CLAIM 校验, 此字段用于客户端提示)
    mustDiscardOnly: currentTurn === seat && mustDiscardOnly,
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
  send(ws, { type: MSG.ROOM_STATE, seats: roomSeatList(), phase });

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
      if (phase === PHASE.WAITING) {
        seats[seat]!.reconnectTimer = tick(() => {
          if (seats[seat] && !seats[seat]!.ws) {
            logger.info('ws', '重连超时, 清座 (大厅阶段)', { seat, name });
            // P2-7 修复: 清座前保存累计计分/连庄计数, 同名玩家再入座时可恢复
            if (seats[seat]) saveStats(name, seats[seat]!.score, seats[seat]!.consecutiveDealerWins);
            seats[seat] = null;
            restartReady.delete(seat);
            broadcast({ type: MSG.PLAYER_LEFT, seat, name });
            broadcastRoom();
            if (phase !== PHASE.WAITING && !seats.some((s) => s)) {
              phase = PHASE.WAITING;
            }
          }
        }, TIMING.reconnect);
      } else {
        // 游戏进行中: 保留座位, 玩家随时可重连 (无超时)
        // 全员断线时由 checkAllDisconnected 的 30s 兜底定时器强制重置 phase=WAITING;
        // 单人卡在死局中 (3 人永久不回) 也由该兜底机制处理
        logger.info('ws', '玩家断线 (游戏进行中, 保留座位)', { seat, name, phase });
      }
      // 全员断线兜底 — 游戏进行中所有玩家都断开时, 启动兜底定时器
      // 超时后强制重置 phase=WAITING + 清空所有座位, 避免服务器永久卡死
      checkAllDisconnected();
      logger.info('ws', '玩家断线, 进入重连窗口', {
        seat,
        name,
        phase,
        deadlineMs: phase === PHASE.WAITING ? TIMING.reconnect : 5 * 60 * 1000,
      });
      broadcast({
        type: MSG.PLAYER_DISCONNECTED,
        seat,
        name,
        reconnectDeadline: phase === PHASE.WAITING ? seats[seat]!.disconnectedAt + TIMING.reconnect : 0,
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
  if (phase !== PHASE.WAITING && anySeat && !anyConnected) {
    if (!allDisconnectedTimer) {
      logger.warn('ws', `全员断线, 启动 ${TIMING.allDisconnectedReset / 1000}s 兜底重置定时器`, { phase });
      allDisconnectedTimer = tick(() => {
        allDisconnectedTimer = null;
        const stillAllDisconnected =
          phase !== PHASE.WAITING && seats.some((s) => s !== null) && !seats.some((s) => s && s.ws);
        if (stillAllDisconnected) {
          logger.warn('ws', '全员断线超时, 强制重置服务器状态', { phase });
          // 清空所有座位
          for (let i = 0; i < 4; i++) {
            if (seats[i] && seats[i]!.reconnectTimer) {
              clearTimeout(seats[i]!.reconnectTimer!);
            }
            // P2-7 修复: 全员断线兜底前同样保存计分, 让玩家重新进入时可恢复
            if (seats[i]) saveStats(seats[i]!.name, seats[i]!.score, seats[i]!.consecutiveDealerWins);
            seats[i] = null;
          }
          restartReady.clear();
          phase = PHASE.WAITING;
          gameOver = false;
          lastWinBcSnapshot = null;
          claim = null;
          pendingKong = null;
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
  clearAutoTimers();
  dealing = false; // P0-1: 重开新局时复位发牌锁
  deck = buildDeck();
  dealCursor = 0;
  backCursor = deck.length - 1;
  handCounts = [0, 0, 0, 0];
  hands = [[], [], [], []];
  lastDrawnTileId = [null, null, null, null];
  melds = [[], [], [], []];
  discards = [[], [], [], []];
  lastDiscard = null;
  claim = null;
  mustDiscardOnly = false;
  gameOver = false;
  kongDrawSeat = -1;
  pendingKong = null; // 清理抢杠胡暂存
  dealer = -1;
  currentTurn = -1;
  diceResults = {};
  diceCursor = 0;
  restartReady.clear();
  lastWinBcSnapshot = null; // 清空 winBc 快照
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
  logger.info('game', '玩家重连成功', { seat: want, name: seat.name, phase });
  send(ws, { type: MSG.WELCOME, yourSeat: want, roomSeats: roomSeatList(), seatToken: seat.seatToken });
  broadcast({ type: MSG.PLAYER_RECONNECTED, seat: want, name: seat.name });
  broadcastRoom();
  // 重连成功, 检查是否需要取消全员断线兜底定时器
  checkAllDisconnected();
  // 发送当前游戏状态, 客户端可恢复场景无需刷新
  // (gameOver 时也要发, 让客户端恢复推倒的牌 + 再来一局按钮)
  if (opts.alwaysSendState || phase !== PHASE.WAITING || gameOver) {
    const reconnectState = buildReconnectState(want);
    send(ws, { type: MSG.RECONNECT_STATE, ...reconnectState });
    logger.debug('game', '发送重连状态包', { seat: want, handCount: reconnectState.yourHand.length, gameOver });
    // 胡牌后重连, 补发 winBc 快照让客户端恢复"再来一局"按钮
    if (gameOver && lastWinBcSnapshot) {
      send(ws, lastWinBcSnapshot);
      logger.info('game', '补发 winBc 快照 (胡牌后重连)', { seat: want });
    }
  }
  // 骰子阶段重连, 如果当前轮到该玩家, 重新发 DICE_TURN
  if (phase === PHASE.DICE && diceCursor < DICE_ORDER.length) {
    const curSeat = DICE_ORDER[diceCursor];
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
  if (phase !== PHASE.WAITING && !seats[want]) {
    send(ws, { type: MSG.ERROR, msg: '游戏已开始, 不可加入' });
    logger.warn('game', '游戏进行中检测到空座, 拒绝入座 (状态异常)', { seat: want, name: incomingName, phase });
    return;
  }
  ws.mySeat = want;
  ws.myName = incomingName;
  // P2-7 修复: 新占座时若同名玩家有上一次会话的累计计分/连庄计数, 恢复之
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
  if (seats.every((s) => s && s.ws) && phase === PHASE.WAITING) {
    resetRoundState();
    logger.info('game', '4 人到齐, 进入骰子阶段');
    tick(startDicePhase, 500);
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
    if (phase !== PHASE.DICE) return;
    const curSeat = DICE_ORDER[diceCursor];
    if (ws.mySeat !== curSeat) {
      send(ws, { type: MSG.ERROR, msg: '还没轮到你投骰子' });
      return;
    }
    clearDiceTimer();
    rollDiceFor(curSeat);
  },

  [MSG.START_DEAL](ws) {
    if (phase !== PHASE.DEAL || dealing) {
      if (dealing) send(ws, { type: MSG.ERROR, msg: '发牌进行中' });
      return;
    }
    if (ws.mySeat !== dealer) {
      send(ws, { type: MSG.ERROR, msg: '只有庄家可以开始发牌' });
      return;
    }
    logger.info('game', '庄家发牌', { dealer });
    runDealSequence(dealer, false);
  },

  [MSG.TEST_DEAL](ws, m) {
    // 安全守护: 测试发牌仅在 TEST_MODE 或 MANUAL_TEST 时可用
    if (dealing) { send(ws, { type: MSG.ERROR, msg: '发牌进行中' }); return; }
    if (!TEST_DEAL_ENABLED) {
      send(ws, { type: MSG.ERROR, msg: '测试发牌仅在测试模式可用 (NODE_ENV=test 或 MANUAL_TEST=1)' });
      logger.warn('security', '生产环境拒绝 TEST_DEAL 请求', { seat: ws.mySeat });
      return;
    }
    if (phase !== PHASE.DEAL) return;
    if (ws.mySeat !== dealer) {
      send(ws, { type: MSG.ERROR, msg: '只有庄家可以发牌' });
      return;
    }
    // 客户端按钮不发 scenario (默认 'default'), e2e 测试发 {type:'testDeal', scenario:'pong'} 等
    const scenario = (m && (m.scenario as string)) || 'default';
    logger.info('game', '庄家测试发牌', { dealer, scenario });
    runDealSequence(dealer, true, scenario);
  },

  [MSG.RESTART](ws) {
    if (!gameOver && phase !== PHASE.WAITING) return;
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
      tick(startDicePhase, 300);
    }
  },

  [MSG.DISCARD](ws, m) {
    if (phase !== PHASE.PLAY || gameOver) return;
    const bySeat = ws.mySeat;
    if (bySeat == null || bySeat < 0) return;
    // 校验出牌合法性 (回合归属 / 认领窗口 / 手牌持有)
    const validation = validateDiscard(hands[bySeat], m.tileId as number, currentTurn, bySeat, !!claim);
    if (!validation.ok) {
      send(ws, { type: MSG.ERROR, msg: validation.reason! });
      return;
    }
    // 从该家暗手牌移除这张牌(权威)
    const idx = hands[bySeat].findIndex((t) => t.id === m.tileId);
    if (idx < 0) {
      send(ws, { type: MSG.ERROR, msg: '你没有这张牌' });
      return;
    }
    const tile = hands[bySeat].splice(idx, 1)[0];
    // P3-4 修复: 弃牌坐标不再由客户端发送 (单一布局源在 constants.ts/discardCell),
    // 服务端只验证合法性, 落点 idx 由 performDiscard 内部基于 discards[bySeat].length 计算
    performDiscard(bySeat, tile, false);
  },

  [MSG.CLAIM](ws, m) {
    if (phase !== PHASE.PLAY || gameOver) return;
    const seat = ws.mySeat ?? -1;
    const action = m.action as 'win' | 'kong' | 'pong' | 'ckong' | 'addKong' | 'pass';
    // A) 弃牌认领窗口
    if (claim && claim.offers[seat]) {
      if (action === 'pass' || claim.offers[seat].includes(action)) {
        // 仅 win/kong/pong/pass 进入 responses (ckong/addKong 走 B 分支)
        const claimAction: 'win' | 'kong' | 'pong' | 'pass' =
          action === 'win' || action === 'kong' || action === 'pong' || action === 'pass' ? action : 'pass';
        claim.responses[seat] = { action: claimAction, value: m.value as Tile | undefined };
        // 所有可认领者都已响应 → 立即裁决
        const allAnswered = Object.keys(claim.offers).every((s) => claim!.responses[+s]);
        if (allAnswered) resolveClaims();
      }
      return;
    }
    // B) 自己回合的自摸操作(自摸胡 / 暗杠 / 续杠)
    // 碰后必须先出牌 (mustDiscardOnly), 不允许再声明自摸胡/暗杠/续杠
    if (seat === currentTurn && !claim && !mustDiscardOnly) {
      if (action === 'win') {
        if (canWin(hands[seat], melds[seat].length)) {
          doWin(seat, null, -1, true, {
            // 杠后补牌自摸 → 杠上开花; 牌墙已空的自摸 → 海底捞月
            isAfterKong: seat === kongDrawSeat,
            isLastTile: dealCursor > backCursor,
          });
        }
        return;
      }
      if (action === 'ckong' || action === 'addKong') {
        doKong(seat, action, m.value as Tile);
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
// unhandledRejection 不退出: 单个请求的异步异常不应该让整个服务器下线。
// 历史上 static.ts 的 decodeURIComponent 就因为"一律 exit(1)"这条策略,
// 把一条 GET /% 放大成了全服宕机。请求级异常应在各自 try/catch 内消化,
// 这里只记录并继续服务。真正状态损坏的同步异常仍由 uncaughtException 处理。
process.on('unhandledRejection', (reason) => {
  logger.error('unhandledRejection', '已记录, 进程继续运行', {
    reason: reason instanceof Error ? { err: reason.message, stack: reason.stack } : String(reason),
  });
});

// 导出内部函数供单元测试
function getState() {
  return {
    phase,
    seats: seats.map((s) => (s ? { name: s.name, ready: !!s.ws, disconnectedAt: s.disconnectedAt } : null)),
    dealer,
    currentTurn,
    handCounts: [...handCounts],
    hands: hands.map((h) => h.slice()),
    melds: melds.map((ms) => ms.slice()),
    gameOver,
  };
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

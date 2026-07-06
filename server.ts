// ============================================================
// 雀局 · 联机麻将 — WebSocket 服务器 (权威状态) — TypeScript
// ============================================================
//   - ESM (package.json "type":"module")
//   - 直接 import 协议常量, 消除 dynamic import 与 eslint-disable 占位变量
//   - 独立 handler 函数 + doKong 统一处理 ckong/addKong
//   - TEST_DEAL 仅在 NODE_ENV=test 时可用
//   - 流局处理 (drawForSeat 返回 null 时进入 handleDraw)
//   - 抢杠胡检查 (doKong addKong 前调 openClaimWindow)
//   - H-01 修复: 拆分为 server/{logger,security,scheduler,static,test-deck}.ts 6+ 模块
//   - TypeScript strict 模式
// ------------------------------------------------------------
import http, { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
// H-01 修复: crypto 已迁至 server/security.ts (generateSeatToken), 此处不再 import
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { DICE_ORDER, PHASE, MSG } from './public/proto/protocol.mjs';
import {
  tileKey as _tileKeyImpl,
  countMap as _countMapImpl,
  canWin as _canWinImpl,
  calcScore as _calcScoreImpl,
  tenpai as _tenpaiImpl,
  type Suit,
  type TileValue,
  type Tile as LibTile,
  type Meld as LibMeld,
  type CalcScoreArgs,
} from './lib/mahjong.ts';
// L-02 修复: 移除 as never 桥接函数, 统一使用 lib/mahjong.ts 的强类型 Tile
// 直接复用 lib/mahjong.ts 的 Suit/TileValue, 让 server.ts 的 Tile 与 lib 的 Tile 类型一致
const _canWin = (hand: Tile[], meldCount: number) => _canWinImpl(hand, meldCount);
const _countMap = (hand: Tile[]) => _countMapImpl(hand);
const _tileKey = (t: Tile) => _tileKeyImpl(t);
const _calcScore = (args: CalcScoreArgs) => _calcScoreImpl(args);
// 抽出测试牌堆生成到独立模块 (仅 NODE_ENV=test 时实质使用)
import { buildTestDeck as _buildTestDeck } from './server/test-deck.ts';
// P1-1: 抽出 HTTP 静态文件服务到独立模块
import { createServeStatic } from './server/static.ts';
// createServeStatic 已升级为带 CSP nonce + HSTS + 路径穿越防护 (M-08/L-10)
// H-01 修复: 从 server.ts 抽出 logger/security/scheduler 到独立模块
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
// H-03/M-07/L-01 修复: 多房间架构 (RoomState/RoomRegistry/MemoryRoomStore)
import { roomRegistry } from './server/room-state.ts';
// 核心游戏流程纯函数 (lib/game-flow.ts, 含单元测试)
import { resolveClaim, calcNextDealer, validateDiscard, calcClaimOptions } from './lib/game-flow.ts';

// WebSocket 扩展 (附加业务字段)
// H-01 修复: RateLimiter 类型已迁至 server/security.ts, 此处仅保留 WebSocket 扩展
declare module 'ws' {
  interface WebSocket {
    mySeat?: number;
    myName?: string;
    rateLimiter?: RateLimiter;
    pongReceived?: boolean;
  }
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT: number = parseInt(process.env.PORT || '8080', 10);

// H-01 修复: TIMING/tick/TEST_MODE/sanitizeText/logger 已迁至 server/{scheduler,security,logger}.ts
// 此处仅保留 PORT 常量, 删除重复定义

// 检测 node_modules 是否存在 (开发模式统一三方库来源)
// 若存在, game.html 的 importmap 改写为 /node_modules/..., 与 Vite (npm run dev) 一致
// 若不存在 (离线部署), 回退到 /vendor/...
const HAS_NODE_MODULES = fs.existsSync(path.join(__dirname, 'node_modules', 'three'));

// H-01 修复: sanitizeText/originAllowed/createRateLimiter 已迁至 server/security.ts
// H-01 修复: logger/log/LOG_LEVELS 已迁至 server/logger.ts

// ---------------- 静态文件服务 ----------------
// 静态文件服务已抽到 server/static.ts, 此处仅创建实例
const PUBLIC_DIR = path.join(__dirname, 'public');
const VENDOR_DIR = path.join(__dirname, 'vendor');
const DIST_DIR = path.join(__dirname, 'dist');
const NODE_MODULES_DIR = path.join(__dirname, 'node_modules');
const serveStaticHandler = createServeStatic({
  publicDir: PUBLIC_DIR,
  vendorDir: VENDOR_DIR,
  distDir: DIST_DIR,
  nodeModulesDir: NODE_MODULES_DIR,
  testMode: TEST_MODE,
  manualTest: MANUAL_TEST,
  hasNodeModules: HAS_NODE_MODULES,
});

// HTTP handler: 优先匹配 /health 和 /metrics 端点, 其余走静态文件服务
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
        version: '2.1',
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
  // H-03 修复: /api/rooms 端点 — 列出所有房间状态 (多房间监控)
  if (url === '/api/rooms') {
    const rooms = roomRegistry.list().map((r) => ({
      roomId: r.roomId,
      phase: r.phase,
      occupiedSeats: r.occupiedSeats,
      connectedSeats: r.connectedSeats,
      isFull: r.isFull,
      dealer: r.dealer,
      currentTurn: r.currentTurn,
      gameOver: r.gameOver,
      createdAt: r.createdAt,
      uptime: Date.now() - r.createdAt,
    }));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      totalRooms: rooms.length,
      totalPlayers: rooms.reduce((s, r) => s + r.occupiedSeats, 0),
      rooms,
    }, null, 2));
    return;
  }
  serveStaticHandler(req, res);
};

const server = http.createServer(httpHandler);

// ---------------- 房间状态 (权威) ----------------
// 显式类型声明 (strict 模式要求)
interface Seat {
  ws: WebSocket | null;
  name: string;
  ready: boolean;
  disconnectedAt: number | null;
  reconnectTimer: NodeJS.Timeout | null;
  lastPongAt: number;
  // seatToken 鉴权, 防止同名踢人攻击
  seatToken: string;
  // token 发放时间戳 (N9: 防止 WELCOME 丢失导致死锁, L-08: 缩短为 3s 内允许无 token 重连)
  tokenIssuedAt: number;
  // 累计计分 (雀局正式规则: 胡牌番数累计, 流局听牌罚分)
  score: number;
  // 连胜计数 (连庄加成: 连续 N 次庄家胡牌, 第 N+1 次额外 +N 番)
  consecutiveDealerWins: number;
}
// L-02 修复: server.ts 的 Tile/Meld 直接复用 lib/mahjong.ts 的强类型, 不再定义宽松类型
// 这让 server.ts 内的所有牌操作都被编译器检查, 消除 as never/as any 桥接
type Tile = LibTile;
interface Meld {
  kind: string;  // 'pong'|'kong'|'ckong'|'addKong', 用 string 兼容服务端动态赋值
  tiles: Tile[];
  fromSeat: number;
  meldIdx?: number;
  upgrade?: boolean;
  slot?: number;
}
interface Claim {
  tile: Tile;
  fromSeat: number;
  pending: Set<number>;
  offers: Record<number, string[]>;
  // L-02 修复: action 用 ClaimAction 联合类型, 与 lib/game-flow.ts ClaimResponse 兼容
  responses: Record<number, { action: 'win' | 'kong' | 'pong' | 'pass'; value?: Tile }>;
  timer: NodeJS.Timeout | null;
  deadline: number; // 认领窗口截止时间戳 (重连时读此值, 避免重置)
}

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
let currentTurn = -1; // 当前出牌 seat
let handCounts = [0, 0, 0, 0]; // 各家手牌张数(=hands[s].length, 用于广播 handIdx)
let hands: Tile[][] = [[], [], [], []]; // 各家暗手牌 [{id,type,value}...]
let melds: Meld[][] = [[], [], [], []]; // 各家副露 [{kind,tiles:[...],fromSeat}]
// mustDiscardOnly: 碰之后当前家只打不摸。仅用于 buildReconnectState 传给客户端。
let mustDiscardOnly = false;
let claim: Claim | null = null; // 认领窗口
let gameOver = false;
// 待续杠 (抢杠胡检查用) — { seat, kind:'addKong', value, md, one }
// 当 addKong 时若有其他玩家可胡这张牌, 先开认领窗口, 无人抢杠胡后才真正续杠
let pendingKong: { seat: number; kind: string; value: Tile; md: Meld; one: Tile } | null = null;
const restartReady = new Set<number>(); // 已点"再来一局"的 seat 集合
let discards: Tile[][] = [[], [], [], []];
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

// M-05 修复: S→C 消息序列号, 客户端可检测乱序/丢包
// 每条广播消息递增 seq, 客户端 onmessage 比对 lastServerSeq+1 检测跳号
let serverMsgSeq = 0;

function broadcast(msg: object) {
  // M-05: 注入 seq 字段 (从 0 递增, 客户端检测跳号触发 RECONNECT_STATE)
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

// ---------------- 牌堆生成与洗牌 ----------------
function buildDeck(): Tile[] {
  const d: Tile[] = [];
  let id = 0;
  // L-02 修复: 用 Suit 类型断言替代 string, 让 buildDeck 输出强类型 Tile[]
  const numericSuits: Suit[] = ['wan', 'tong', 'tiao'];
  for (const type of numericSuits) {
    for (let v = 1; v <= 9; v++) {
      for (let k = 0; k < 4; k++) d.push({ id: id++, type, value: v as TileValue });
    }
  }
  // 字牌: 东南西北中發白 各4
  const fengValues: TileValue[] = ['東', '南', '西', '北', '中', '發', '白'];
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

// buildTestDeck 已抽到 ./server/test-deck.ts, 此处保留别名供内部调用
const buildTestDeck = _buildTestDeck;

// 发牌顺序: 以庄家为起点, 顺时针 (南0->西1->北2->东3 的环), 庄家是环起点
// playerOrder[0] = 庄家
function playerOrderOf(dealerSeat: number): number[] {
  const order: number[] = [];
  for (let i = 0; i < 4; i++) order.push((dealerSeat + i) % 4);
  return order;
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
}

function nextDice() {
  diceCursor++;
  if (diceCursor >= DICE_ORDER.length) {
    // 全部投完 -> 选庄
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
    return;
  }
  broadcast({ type: MSG.DICE_TURN, seat: DICE_ORDER[diceCursor] });
}

// 发牌: 13张 x 4 + 庄家 +1 = 14。test=true 时用预置手牌(每家很多相同牌)
function runDealSequence(dealerSeat: number, test: boolean, scenario: string = 'default') {
  const order = playerOrderOf(dealerSeat); // [庄, 庄+1, 庄+2, 庄+3]
  const handIdx = [0, 0, 0, 0];

  if (test) {
    // 测试模式: 直接用预置手牌, 牌墙=剩余牌
    const { preHands, rest } = buildTestDeck(scenario);
    // preHands[0] 是庄家(14张); 但庄家实际是 dealerSeat, 把"14张那份"分给庄家
    const arr = [preHands[1], preHands[2], preHands[3]]; // 13 张的三份
    const dealerHand = preHands[0]; // 14 张那份
    hands = [[], [], [], []];
    hands[dealerSeat] = dealerHand.slice();
    const others = order.slice(1);
    others.forEach((seat, idx) => {
      hands[seat] = arr[idx].slice();
    });
    for (let s = 0; s < 4; s++) handCounts[s] = hands[s].length;
    // 牌墙: rest 在前(正常摸), 末尾留给杠后摸
    deck = rest.slice();
    dealCursor = 0;
    backCursor = deck.length - 1;
    // 庄家跳牌那2张标记 jump:true, 客户端用 popWallTileJump 跳着取牌
    const tileCursor = [0, 0, 0, 0];
    const seq: { seat: number; tile: Tile; jump: boolean }[] = [];
    // 第1-3轮: 每轮 庄家4张→闲家1的4张→闲家2的4张→闲家3的4张
    for (let r = 0; r < 3; r++) {
      for (const seat of order) {
        for (let k = 0; k < 4; k++) {
          const tile = hands[seat][tileCursor[seat]++];
          if (tile) seq.push({ seat, tile, jump: false });
        }
      }
    }
    // 第4轮: 庄家跳牌2张 + 闲家各1张, 都标记 jump:true (客户端用 popWallTileJumpDeal 按特殊顺序取)
    for (let k = 0; k < 2; k++) {
      const tile = hands[order[0]][tileCursor[order[0]]++];
      if (tile) seq.push({ seat: order[0], tile, jump: true });
    }
    for (let k = 1; k < 4; k++) {
      const tile = hands[order[k]][tileCursor[order[k]]++];
      if (tile) seq.push({ seat: order[k], tile, jump: true });
    }
    let i = 0;
    (function dealNext() {
      if (i >= seq.length) return finishDeal(order);
      const { seat, tile, jump } = seq[i];
      // (CRITICAL-01): DEAL 消息按接收者过滤, 对手只收 id 不收 type/value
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
    return;
  }

  //   第1-3轮: 每轮 庄家4张→闲家1的4张→闲家2的4张→闲家3的4张 (共48张, 每人12张)
  //   第4轮: 庄家跳牌摸2张 (上层第1张+上层第3张, jump:true) → 闲家各摸1张
  //   庄家共 12+2 = 14张, 闲家各 12+1 = 13张
  // sequence 存 {seat, jump} 对, jump=true 时客户端用 popWallTileJump 跳着取牌
  const sequence: { seat: number; jump: boolean }[] = [];
  for (let r = 0; r < 3; r++) {
    for (const p of order) {
      for (let k = 0; k < 4; k++) sequence.push({ seat: p, jump: false });
    }
  }
  // 第4轮: 庄家跳牌2张 + 闲家各1张, 都标记 jump:true (客户端用 popWallTileJumpDeal 按特殊顺序取)
  sequence.push({ seat: order[0], jump: true });
  sequence.push({ seat: order[0], jump: true });
  for (let k = 1; k < 4; k++) sequence.push({ seat: order[k], jump: true });

  let i = 0;
  function dealNext() {
    if (i >= sequence.length) return finishDeal(order);
    const { seat: p, jump } = sequence[i];
    const tile = deck[dealCursor++];
    if (!tile) return;
    hands[p].push(tile);
    handCounts[p] = hands[p].length;
    // (CRITICAL-01): DEAL 消息按接收者过滤, 对手只收 id 不收 type/value
    for (let s = 0; s < 4; s++) {
      const seatObj = seats[s];
      if (!seatObj || !seatObj.ws || seatObj.ws.readyState !== seatObj.ws.OPEN) continue;
      const isOwner = s === p;
      send(seatObj.ws, {
        type: MSG.DEAL,
        tile: isOwner ? { id: tile.id, type: tile.type, value: tile.value } : { id: tile.id, isBack: true },
        toSeat: p,
        handIdx: handIdx[p],
        faceUp: isOwner,
        jump: !!jump,
      });
    }
    handIdx[p]++;
    i++;
    tick(dealNext, TEST_MODE ? 40 : TIMING.dealStep);
  }
  dealNext();
}

function finishDeal(order: number[]) {
  currentTurn = order[0]; // 庄家先出
  phase = PHASE.PLAY;
  broadcast({ type: MSG.DEAL_END });
  broadcast({ type: MSG.PHASE, phase: PHASE.PLAY, turn: currentTurn, dealer });
  broadcast({ type: MSG.TURN_CHANGE, seat: currentTurn, lastDiscardBy: -1, draw: false });
  sendSelfOptions(currentTurn);
}

// ---------------- 摸牌 / 回合推进 ----------------
function drawForSeat(seat: number, fromBack: boolean) {
  let tile;
  if (fromBack) {
    tile = deck[backCursor--];
  } else {
    tile = deck[dealCursor++];
  }
  if (!tile) {
    return null;
  } // 牌墙空(流局, 本期从简: 不再摸)
  hands[seat].push(tile);
  handCounts[seat] = hands[seat].length;
  // (CRITICAL-02): DRAW_BC 消息按接收者过滤, 对手只收 id 不收 type/value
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

// 计算并下发某家"自摸后"可操作项(自摸胡/暗杠/续杠); 无可操作则不发
function sendSelfOptions(seat: number) {
  if (gameOver) return;
  const s = seats[seat];
  if (!s) return;
  const canWinNow = _canWin(hands[seat], melds[seat].length);
  // 暗杠: 暗手牌中某 value 有 4 张
  const cm = _countMap(hands[seat]);
  const ckong: { type: string; value: number | string }[] = [];
  for (const k of Object.keys(cm))
    if (cm[k] === 4) {
      const [type, v] = k.split('|');
      ckong.push({ type, value: isNaN(+v) ? v : +v });
    }
  // 续杠: 手里某张与已有 pong 副露同牌
  const addKong: { type: string; value: number | string }[] = [];
  for (const md of melds[seat])
    if (md.kind === 'pong') {
      const mk = _tileKey(md.tiles[0]);
      if (hands[seat].some((t) => _tileKey(t) === mk)) {
        const t0 = md.tiles[0];
        addKong.push({ type: t0.type, value: t0.value });
      }
    }
  // 注: 听牌提示 (waits) 计算成本较高 (枚举弃任一张后的听牌并集), 客户端目前不展示
  // 如需启用, 取消下方注释并在客户端 onSelfOptions 中展示 waits
  if (canWinNow || ckong.length || addKong.length) {
    send(s.ws, { type: MSG.SELF_OPTIONS, canWin: canWinNow, ckong, addKong });
  }
}

// 正常推进到下一家: 下家摸一张, 再给自摸选项
// delay: 弃牌抛物线落桌(~460ms)后再停留约2秒, 让大家看清, 再给下家摸牌
function advanceTurn(delay: number = TIMING.turnDelay) {
  if (gameOver) return;
  claim = null;
  mustDiscardOnly = false;
  const next = (currentTurn + 1) % 4;
  currentTurn = next;
  tick(() => {
    if (gameOver || currentTurn !== next) return;
    if (!seats[next] || !seats[next].ws) {
      logger.warn('game', '下一家断线, 跳过', { next });
      advanceTurn(20);
      return;
    }
    broadcast({ type: MSG.TURN_CHANGE, seat: next, lastDiscardBy: -1, draw: true });
    // drawForSeat 返回 null 表示牌墙空, 进入流局流程
    const drawn = drawForSeat(next, false);
    if (!drawn) {
      handleDraw();
      return;
    }
    sendSelfOptions(next);
  }, delay);
}

// 流局处理 — 牌墙空时广播 WIN_BC { seat: -1, draw: true }, 重置游戏
function handleDraw() {
  logger.info('game', '牌墙已空, 流局');
  gameOver = true;
  phase = PHASE.WAITING;
  // 雀局正式规则: 流局听牌罚分 — 不听者各 -1 番, 听者平分
  // 简化实现: 检查每家是否听牌 (tenpai), 不听者 -1 番, 听者 +N 番 (N=不听家数/听家数)
  const tenpaiResults = seats.map((s, i) => {
    if (!s) return false;
    try {
      // 13 张时调 tenpai (流局时各家 13 张, 庄家也是 13 张因最后摸的已打出)
      const hand = hands[i];
      if (hand.length === 13) {
        // L-02 修复: hand 已是强类型 Tile[], 无需 as any 桥接
        const waits = _tenpaiImpl(hand, melds[i].length);
        return waits.length > 0;
      }
      return false;
    } catch {
      return false;
    }
  });
  const listeners = tenpaiResults.filter(Boolean).length;
  const nonListeners = 4 - listeners;
  if (listeners > 0 && listeners < 4 && nonListeners > 0) {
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
  // 广播流局: seat=-1 表示无人胡, selfDraw=false, draw=true 表示流局
  broadcast({
    type: MSG.WIN_BC,
    seat: -1,
    tile: null,
    fromSeat: -1,
    selfDraw: false,
    draw: true,
    hands: hands.map((h) => h.map((t) => ({ id: t.id, type: t.type, value: t.value }))),
    melds: melds.map((m) =>
      m.map((g) => ({
        kind: g.kind,
        tiles: g.tiles.map((t) => ({ id: t.id, type: t.type, value: t.value })),
        fromSeat: g.fromSeat,
        meldIdx: g.meldIdx,
        upgrade: !!g.upgrade,
      }))
    ),
    // 规则: 流局连庄
    newDealer: dealer,
    isRepeatDealer: true,
    score: null,
    // 累计计分快照
    scores: seats.map((s) => (s ? s.score : 0)),
    // 流局听牌信息
    tenpai: tenpaiResults,
  });
  broadcastRoom();
  broadcast({ type: MSG.PHASE, phase: PHASE.WAITING });
}

// 弃牌后: 计算其余三家可认领项, 有则开窗口, 无则推进
// opts.robKong: 抢杠胡场景, 不检查 pong/kong (数学上其他玩家不可能手里还有该牌)
function openClaimWindow(tile: Tile, bySeat: number, opts?: { robKong?: boolean }) {
  const offers: Record<number, string[]> = {}; // seat -> [options]
  for (let s = 0; s < 4; s++) {
    if (s === bySeat || !seats[s]) continue;
    // L-02 修复: hands[s] 已是强类型 Tile[], tile 是 Tile, 直接传给 calcClaimOptions
    // calcClaimOptions 接受 SimpleTile[] (string type/value), Tile 是其子类型 (Suit/TileValue 是子集)
    // canWinFn 包装: SimpleTile[] → Tile[] (运行时安全, 因 SimpleTile 实际是 Tile)
    const canWinWrapper = (hand: any[], meldCount: number) => _canWinImpl(hand as Tile[], meldCount);
    const tileKeyWrapper = (t: any) => _tileKeyImpl(t as Tile);
    const opts_ = calcClaimOptions(
      hands[s] as any[],
      melds[s].length,
      tile as any,
      canWinWrapper,
      tileKeyWrapper
    );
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
  claim = { tile, fromSeat: bySeat, offers, pending: new Set<number>(), responses: {}, timer: null, deadline };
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
  // 调用 lib/game-flow.ts 的纯函数 resolveClaim 裁决胜者
  // (胡>杠>碰 优先级, 多家胡取顺时针最近)
  // L-02 修复: responses 已用 ClaimAction 强类型, 与 ClaimResponse 兼容
  // tile 是 Tile, ClaimOffer.tile 是 SimpleTile, Tile 是 SimpleTile 的子类型 (兼容)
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
        broadcast({ type: MSG.TURN_CHANGE, seat: pk.seat, lastDiscardBy: -1, draw: false });
        drawForSeat(pk.seat, true);
        sendSelfOptions(pk.seat);
      }
      return;
    }
    advanceTurn();
    return;
  }
  const tile = cur.tile;
  const fromSeat = cur.fromSeat;
  if (winAction === 'win') {
    doWin(winner, tile, fromSeat, false);
    return;
  }
  if (winAction === 'kong') {
    // 明杠: 移3张同牌 + 弃牌 → 副露
    const taken = takeFromHand(winner, (t) => _tileKey(t) === _tileKey(tile), 3);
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
    broadcast({ type: MSG.TURN_CHANGE, seat: winner, lastDiscardBy: fromSeat, draw: false });
    drawForSeat(winner, true); // 杠后从牌墙尾摸
    sendSelfOptions(winner); // 摸后可能再杠/自摸胡
    return;
  }
  if (winAction === 'pong') {
    const taken = takeFromHand(winner, (t) => _tileKey(t) === _tileKey(tile), 2);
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
    });
    return;
  }
}

function recordDiscard(seat: number, tile: Tile) {
  discards[seat].push({ id: tile.id, type: tile.type, value: tile.value });
}

function doWin(seat: number, tile: Tile | null, fromSeat: number, selfDraw: boolean) {
  gameOver = true;
  phase = PHASE.WAITING;
  if (claim && claim.timer) {
    clearTimeout(claim.timer);
  }
  claim = null;
  // 规则: 番数计算 + 连庄判定 + 累计计分 + 连庄加成
  // 庄家胡牌或流局时庄家继续当庄, 否则下家成为新庄家
  const isDealerWin = seat === dealer;
  const isDraw = seat === -1; // 流局: handleDraw 调用 doWin 时 seat=-1
  let score: { fan: number; breakdown: Array<{ name: string; fan: number; reason: string }> } | null = null;
  let bonusFan = 0; // 连庄加成番数
  if (!isDraw) {
    try {
      // 连庄加成: 庄家连续胡牌, 第 N+1 次额外 +N 番 (N=consecutiveDealerWins)
      if (isDealerWin && seats[seat] && seats[seat]!.consecutiveDealerWins > 0) {
        bonusFan = seats[seat]!.consecutiveDealerWins;
      }
      score = _calcScore({
        concealed: hands[seat],
        // L-02 修复: melds[seat] 的 kind 是 string, lib/mahjong.ts 的 Meld.kind 是 MeldKind 联合类型
        // 用 as 断言在边界处转换 (此处是协议层桥接, 安全)
        melds: melds[seat] as unknown as LibMeld[],
        winTile: tile ?? undefined,
        selfDraw,
        isDealer: isDealerWin,
        lacksOneSuitBonus: true, // 雀局特有规则启用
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
      logger.warn('game', '番数计算失败', { err: (e as Error).message });
    }
  }
  // 更新连庄计数: 庄家胡牌则 +1, 否则清零
  if (isDealerWin && seats[seat]) {
    seats[seat]!.consecutiveDealerWins += 1;
  } else if (!isDraw && seats[dealer] && seats[dealer]!.consecutiveDealerWins > 0) {
    seats[dealer]!.consecutiveDealerWins = 0;
  }
  // 连庄逻辑: 调用 lib/game-flow.ts 的纯函数 calcNextDealer
  // (庄家胡牌或流局 → 连庄; 否则下家做庄)
  const prevDealer = dealer;
  dealer = calcNextDealer({
    winner: seat,
    selfDraw,
    isDraw,
    currentDealer: prevDealer,
  });
  if (dealer === prevDealer) {
    logger.info('game', '连庄', {
      dealer,
      reason: isDraw ? '流局' : '庄家胡牌',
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
  const handsOut = hands.map((h) => h.map((t) => ({ id: t.id, type: t.type, value: t.value })));
  const meldsOut = melds.map((ms) => ms.map((md) => ({ kind: md.kind, tiles: md.tiles, fromSeat: md.fromSeat })));
  broadcast({
    type: MSG.WIN_BC,
    seat,
    tile,
    fromSeat,
    selfDraw,
    hands: handsOut,
    melds: meldsOut,
    // 规则: 新增 score 与 newDealer 字段
    score,
    newDealer: dealer,
    isRepeatDealer: dealer === prevDealer,
    // 累计计分快照 (让客户端显示当前各家总分)
    scores: seats.map((s) => (s ? s.score : 0)),
  });
  // 胡牌后广播房间状态, 同步累计计分到所有客户端
  broadcastRoom();
}

// 统一处理暗杠 / 续杠: 抽取出原 ckong 与 addKong 两个分支的重复逻辑。
// seat: 当前家; kind: 'ckong' 或 'addKong'; value: {type, value} 目标牌
function doKong(seat: number, kind: string, value: Tile) {
  if (kind === 'ckong') {
    const taken = takeFromHand(seat, (t) => t.type === value.type && t.value === value.value, 4);
    if (taken.length !== 4) return false;
    melds[seat].push({ kind: 'ckong', tiles: taken, fromSeat: seat });
    const mIdx = melds[seat].length - 1;
    broadcast({ type: MSG.MELD_BC, seat, kind: 'ckong', tiles: taken, fromSeat: seat, meldIdx: mIdx });
    broadcast({ type: MSG.TURN_CHANGE, seat, lastDiscardBy: -1, draw: false });
    drawForSeat(seat, true);
    sendSelfOptions(seat);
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
      if (_canWin(hands[s].concat([tileForClaim]), melds[s].length)) {
        canRobKong = true;
        break;
      }
    }
    if (canRobKong) {
      // 把这张牌放回手牌, 开认领窗口 (其他玩家可选 win 抢杠胡 或 pass)
      hands[seat].push(one[0]);
      // 暂存续杠意图, 等认领窗口结束 (resolveClaims) 决定是否继续续杠
      pendingKong = { seat, kind: 'addKong', value, md, one: one[0] };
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
    broadcast({ type: MSG.TURN_CHANGE, seat, lastDiscardBy: -1, draw: false });
    drawForSeat(seat, true);
    sendSelfOptions(seat);
    return true;
  }
  return false;
}

// 包含: 当前阶段、庄家、当前回合、各家骰子、各家手牌张数、自己手牌、各家副露、弃牌堆
function buildReconnectState(seat: number) {
  // .4: 完整重连状态包 — 包含 lastDiscardId/wallCursor/claim/selfOptions
  // 让玩家在任何时候重连都能恢复正常对局
  const lastDisc = discards.flat().length > 0 ? discards.flat().slice(-1)[0] : null;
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
    // .4: 最后弃牌信息 (客户端高亮箭头用)
    lastDiscardId: lastDisc ? lastDisc.id : null,
    lastDiscardBy: lastDisc ? discards.findIndex((arr) => arr.includes(lastDisc)) : -1,
    // .4: 牌墙游标 (让客户端知道牌墙消耗到哪了)
    wallCursor: dealCursor,
    wallBackCursor: backCursor,
    wallTotal: deck.length,
    // 骰子信息(让客户端重连时重排 wallTiles, 与服务端 dealCursor 对齐)
    // 客户端需要 dealerDiceSum / dealerDiceMin 来调用 setWallStart 重排 wallTiles
    // 否则 wallTiles 是 buildWalls 原始顺序, dealCursor 是重排后的顺序, 不匹配
    dealerDiceSum: dealer >= 0 && diceResults[dealer] ? diceResults[dealer][0] + diceResults[dealer][1] : null,
    dealerDiceMin: dealer >= 0 && diceResults[dealer] ? Math.min(diceResults[dealer][0], diceResults[dealer][1]) : null,
    // 认领窗口详情 (让客户端恢复 CLAIM_OFFER 按钮; 客户端通过 claimOffer 是否为 null 判断认领窗口)
    claimOffer:
      claim && claim.offers[seat]
        ? {
            tile: claim.tile,
            fromSeat: claim.fromSeat,
            options: claim.offers[seat],
            deadline: claim.deadline, // 使用 claim 对象存储的原始 deadline, 避免重连时重置
          }
        : null,
    // .4: 自摸选项 (如果当前轮到自己且未在认领窗口, 重新计算 selfOptions)
    selfOptions: currentTurn === seat && phase === PHASE.PLAY && !gameOver && !claim ? computeSelfOptions(seat) : null,
    // 是否当前轮到自己
    isMyTurn: currentTurn === seat && phase === PHASE.PLAY && !gameOver,
    // 是否需要摸牌 (碰后 mustDiscardOnly=false; 否则按 turn 判断)
    mustDiscardOnly: currentTurn === seat && mustDiscardOnly,
  };
}

// .4: 计算自摸选项 (自摸胡/暗杠/续杠), 用于重连时恢复 SELF_OPTIONS
function computeSelfOptions(seat: number) {
  const canWinNow = _canWin(hands[seat], melds[seat].length);
  const cm = _countMap(hands[seat]);
  const ckong: Array<{ type: string; value: number | string }> = [];
  const addKong: Array<{ type: string; value: number | string }> = [];
  for (const key of Object.keys(cm)) {
    if (cm[key] === 4) {
      const [type, vStr] = key.split('|');
      const value = isNaN(+vStr) ? vStr : +vStr;
      ckong.push({ type, value });
    }
  }
  for (const md of melds[seat]) {
    if (md.kind === 'pong') {
      const t0 = md.tiles[0];
      const cnt = hands[seat].filter((t) => _tileKey(t) === _tileKey(t0)).length;
      if (cnt >= 1) addKong.push({ type: t0.type, value: t0.value });
    }
  }
  return { canWin: canWinNow, ckong, addKong };
}

// ---------------- WebSocket ----------------
// H-01 修复: MAX_PAYLOAD/MAX_CONNECTIONS_PER_IP/originAllowed/createRateLimiter/MAX_MSG_PER_SEC/RATE_WINDOW_MS
// 已迁至 server/security.ts, 此处仅保留 server.ts 特有的连接数管理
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
  // M-04 修复: 启用 permessage-deflate WebSocket 压缩
  // threshold=1024: 仅压缩 >1KB 的消息 (避免小消息压缩开销)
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

// H-01 修复: originAllowed 已迁至 server/security.ts, 直接 import 使用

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
      const wsAny = ws as any;
      if (wsAny._lastPongAt && now - wsAny._lastPongAt > HEARTBEAT_TIMEOUT_MS) {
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
  (ws as any)._lastPongAt = Date.now();
  ws.on('pong', () => {
    (ws as any)._lastPongAt = Date.now();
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
      // 非法 JSON: 反馈给客户端, 不再静默吞掉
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
        // 全员断线时由 checkAllDisconnected 的 30s 兜底定时器强制重置 phase=WAITING
        // 注: 单人卡在已死局中 (3 人永久不回) 由 30s 兜底机制处理 (3 人座位永不清理但 phase 会重置)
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

// ---------------- 消息处理 (拆分为独立 handler 函数) ----------------
function handleMessage(ws: any, m: any) {
  const handler = HANDLERS[m.type];
  if (!handler) {
    logger.warn('ws', '未知消息类型', { type: m.type, seat: ws.mySeat });
    return;
  }
  handler(ws, m);
}

// 检查全员断线状态, 启动兜底重置定时器
// 游戏进行中 (非 WAITING) 所有座位都断开时, 60s 后强制重置 phase=WAITING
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
  deck = buildDeck();
  dealCursor = 0;
  backCursor = deck.length - 1;
  handCounts = [0, 0, 0, 0];
  hands = [[], [], [], []];
  melds = [[], [], [], []];
  discards = [[], [], [], []];
  claim = null;
  mustDiscardOnly = false;
  gameOver = false;
  pendingKong = null; // 清理抢杠胡暂存
  dealer = -1;
  currentTurn = -1;
  diceResults = {};
  diceCursor = 0;
  restartReady.clear();
  lastWinBcSnapshot = null; // 清空 winBc 快照
}

// P1-1: [MSG.JOIN] 拆为三个子函数, 主 handler 仅做分支路由
// 分支1: 重连窗口期内同名重连 (座位有 disconnectedAt 标记, ws 已断)
function joinReconnect(ws: WebSocket, want: number, incomingName: string, incomingToken?: string) {
  const seat = seats[want];
  if (!seat) return;
  if (seat.name !== incomingName) {
    // 名字不匹配, 拒绝 (避免抢座)
    send(ws, { type: MSG.ERROR, msg: '该座位等待原玩家重连中, 请选其他座位' });
    return;
  }
  // seatToken 鉴权 — 已发过 token 时, 客户端必须携带正确 token 才能重连
  // 缺失 token 同样视为校验失败, 防止攻击者通过 omit token 字段绕过鉴权
  // 例外: token 发放后 3s 内允许无 token 重连 (L-08 修复: 从 10s 缩短到 3s, 防 WELCOME 丢失死锁同时降低抢座风险)
  if (seat.seatToken) {
    const tokenGracePeriod = Date.now() - (seat.tokenIssuedAt || 0) < 3000;
    if (!incomingToken && tokenGracePeriod) {
      // 宽限期内允许无 token 重连 (WELCOME 可能丢失)
      logger.info('security', '宽限期内允许无 token 重连', { seat: want, name: incomingName });
    } else if (!incomingToken || incomingToken !== seat.seatToken) {
      send(ws, { type: MSG.ERROR, msg: 'seatToken 缺失或不匹配, 无法重连' });
      logger.warn('security', 'seatToken 校验失败, 拒绝重连', {
        seat: want,
        name: incomingName,
        hasToken: !!incomingToken,
      });
      return;
    }
  }
  // 重连成功: 取消清座定时器, 恢复 ws
  if (seat.reconnectTimer) {
    clearTimeout(seat.reconnectTimer);
    seat.reconnectTimer = null;
  }
  seat.ws = ws;
  seat.disconnectedAt = null;
  seat.lastPongAt = Date.now();
  ws.mySeat = want;
  ws.myName = seat.name;
  logger.info('game', '玩家重连成功', { seat: want, name: ws.myName, phase });
  send(ws, { type: MSG.WELCOME, yourSeat: want, roomSeats: roomSeatList(), seatToken: seat.seatToken });
  broadcast({ type: MSG.PLAYER_RECONNECTED, seat: want, name: ws.myName });
  broadcastRoom();
  // 重连成功, 检查是否需要取消全员断线兜底定时器
  checkAllDisconnected();
  // E1 完整版 + 发送当前游戏状态, 客户端可恢复场景无需刷新
  // 修复: 即使 phase=WAITING 但 gameOver=true (胡牌后), 也要发送 reconnectState
  if (phase !== PHASE.WAITING || gameOver) {
    const reconnectState = buildReconnectState(want);
    send(ws, { type: MSG.RECONNECT_STATE, ...reconnectState });
    logger.debug('game', '发送重连状态包', { seat: want, handCount: reconnectState.yourHand.length, gameOver });
    // 胡牌后重连, 补发 winBc 快照让客户端恢复"再来一局"按钮
    if (gameOver && lastWinBcSnapshot) {
      send(ws, lastWinBcSnapshot);
      logger.info('game', '补发 winBc 快照 (胡牌后重连)', { seat: want });
    }
    if (phase === PHASE.DICE && diceCursor < DICE_ORDER.length) {
      const curSeat = DICE_ORDER[diceCursor];
      if (curSeat === want) {
        send(ws, { type: MSG.DICE_TURN, seat: want });
      }
    }
  }
}

// 分支2: 浏览器刷新重连 (旧 ws 还在, 名字相同)
// 浏览器刷新时旧 ws 断开和新 ws 连接有竞态, 旧 close 可能晚到
// 否则推倒牌后没点下一局就刷新, 会进"座位已被占用"分支连不上
function joinRefresh(ws: WebSocket, want: number, incomingToken?: string) {
  const seat = seats[want];
  if (!seat) return;
  // seatToken 鉴权 — 已发过 token 时, 客户端必须携带正确 token 才能刷新重连
  // 例外: token 发放后 3s 内允许无 token 重连 (N9 修复 + L-08 缩短)
  if (seat.seatToken) {
    const tokenGracePeriod = Date.now() - (seat.tokenIssuedAt || 0) < 3000;
    if (!incomingToken && tokenGracePeriod) {
      logger.info('security', '宽限期内允许无 token 刷新重连', { seat: want });
    } else if (!incomingToken || incomingToken !== seat.seatToken) {
      send(ws, { type: MSG.ERROR, msg: 'seatToken 缺失或不匹配, 无法重连' });
      logger.warn('security', 'seatToken 校验失败 (refresh), 拒绝重连', { seat: want, hasToken: !!incomingToken });
      return;
    }
  }
  const oldWs = seat.ws;
  // 先移除旧 ws 的 message 监听器, 阻止后续消息处理 (避免竞态)
  // 注: 保留 close 监听器, 让 oldWs.close() 触发 close 处理器清理计数器
  // (close 处理器内的 seats[seat].ws === ws 检查会跳过 seat 清理, 因 seat.ws 已被新 ws 替换)
  if (oldWs) {
    try {
      oldWs.removeAllListeners('message');
      oldWs.close();
    } catch {
      /* 已关闭 */
    }
  }
  seat.ws = ws;
  seat.lastPongAt = Date.now();
  ws.mySeat = want;
  ws.myName = seat.name;
  logger.info('game', '玩家刷新重连 (替换旧 ws)', { seat: want, name: ws.myName, phase, gameOver });
  send(ws, { type: MSG.WELCOME, yourSeat: want, roomSeats: roomSeatList(), seatToken: seat.seatToken });
  broadcast({ type: MSG.PLAYER_RECONNECTED, seat: want, name: ws.myName });
  broadcastRoom();
  checkAllDisconnected();
  // 发送当前游戏状态 (gameOver 状态也发, 让客户端恢复推倒的牌 + 显示再来一局按钮)
  const reconnectState = buildReconnectState(want);
  send(ws, { type: MSG.RECONNECT_STATE, ...reconnectState });
  logger.debug('game', '发送重连状态包', { seat: want, handCount: reconnectState.yourHand.length, gameOver });
  // 胡牌后重连, 补发 winBc 快照
  if (gameOver && lastWinBcSnapshot) {
    send(ws, lastWinBcSnapshot);
    logger.info('game', '补发 winBc 快照 (胡牌后重连-refresh)', { seat: want });
  }
  // 骰子阶段重连, 如果当前轮到该玩家, 重新发 DICE_TURN
  if (phase === PHASE.DICE && diceCursor < DICE_ORDER.length) {
    const curSeat = DICE_ORDER[diceCursor];
    if (curSeat === want) {
      send(ws, { type: MSG.DICE_TURN, seat: want });
    }
  }
}

// 分支3: 正常占座 (座位空闲)
// .4: 游戏进行中如果座位被清空 (重连超时), 允许同名玩家重新占座
function joinNew(ws: any, want: any, incomingName: any) {
  if (seats[want] && seats[want].ws && seats[want].ws !== ws) {
    send(ws, { type: MSG.SEAT_FULL, seat: want });
    return;
  }
  // 生成 seatToken (仅首次入座时生成, 重连沿用原 token)
  // H-01 修复: 使用 server/security.ts 的 generateSeatToken (封装 crypto.randomUUID)
  const newSeatToken = generateSeatToken();
  // 游戏进行中, 座位不应为空 (清座只在 WAITING 阶段或游戏内 5 分钟超时发生,
  // 超时后 phase 会被重置为 WAITING). 若此处真的进入该分支, 视为状态异常, 拒绝入座.
  if (phase !== PHASE.WAITING && !seats[want]) {
    send(ws, { type: MSG.ERROR, msg: '游戏已开始, 不可加入' });
    logger.warn('game', '游戏进行中检测到空座, 拒绝入座 (状态异常)', { seat: want, name: incomingName, phase });
    return;
  }
  ws.mySeat = want;
  ws.myName = incomingName;
  seats[want] = {
    ws,
    name: ws.myName,
    ready: true,
    lastPongAt: Date.now(),
    disconnectedAt: null,
    reconnectTimer: null,
    seatToken: newSeatToken,
    tokenIssuedAt: Date.now(),
    score: 0,
    consecutiveDealerWins: 0,
  };
  logger.info('game', '玩家入座', { seat: want, name: ws.myName });
  send(ws, { type: MSG.WELCOME, yourSeat: want, roomSeats: roomSeatList(), seatToken: newSeatToken });
  broadcastRoom();
  // 4人满 -> 进入骰子阶段
  if (seats.every((s) => s && s.ws) && phase === PHASE.WAITING) {
    resetRoundState();
    logger.info('game', '4 人到齐, 进入骰子阶段');
    tick(startDicePhase, 500);
  }
}

const HANDLERS = {
  [MSG.JOIN](ws: WebSocket, m: any) {
    // 必须指定座位 (由游戏页传入), 不再自动分配
    if ((ws.mySeat ?? -1) >= 0) return;
    const want = m.seat;
    if (want == null || want < 0 || want > 3) {
      send(ws, { type: MSG.ERROR, msg: '请选择座位' });
      return;
    }
    const incomingName = sanitizeText(m.name, 12) || '玩家' + want;
    const incomingToken: string | undefined = m.seatToken;

    // P1-1: 拆为三个独立函数, 提升 [MSG.JOIN] 可读性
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

  [MSG.ROLL_DICE](ws: WebSocket, _m: any) {
    if (phase !== PHASE.DICE) return;
    const curSeat = DICE_ORDER[diceCursor];
    if (ws.mySeat !== curSeat) {
      send(ws, { type: MSG.ERROR, msg: '还没轮到你投骰子' });
      return;
    }
    // 客户端收到 DICE_RESULT 后播放原版完整动画 (1700ms), 动画结束后才显示点数
    // 服务器等动画播完 + 余量, 才进入下一位
    const a = 1 + Math.floor(Math.random() * 6);
    const b = 1 + Math.floor(Math.random() * 6);
    diceResults[curSeat] = [a, b];
    broadcast({ type: MSG.DICE_ROLL_START, seat: curSeat });
    broadcast({ type: MSG.DICE_RESULT, seat: curSeat, values: [a, b], sum: a + b });
    // 等动画时长 (1700ms) + 余量让玩家看点数, 然后下一位
    tick(nextDice, TEST_MODE ? 50 : TIMING.diceAnim + 500);
  },

  [MSG.START_DEAL](ws: WebSocket, _m: any) {
    if (phase !== PHASE.DEAL) return;
    if (ws.mySeat !== dealer) {
      send(ws, { type: MSG.ERROR, msg: '只有庄家可以开始发牌' });
      return;
    }
    logger.info('game', '庄家发牌', { dealer });
    runDealSequence(dealer, false);
  },

  [MSG.TEST_DEAL](ws: WebSocket, m: any) {
    // 安全守护: 测试发牌仅在 TEST_MODE 或 MANUAL_TEST 时可用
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
    const scenario = (m && m.scenario) || 'default';
    logger.info('game', '庄家测试发牌', { dealer, scenario });
    runDealSequence(dealer, true, scenario);
  },

  [MSG.RESTART](ws: WebSocket, _m: any) {
    if (!gameOver && phase !== PHASE.WAITING) return;
    if (!seats.every((s) => s)) {
      send(ws, { type: MSG.ERROR, msg: '需4人在座' });
      return;
    }
    const seat = ws.mySeat ?? -1;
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

  [MSG.DISCARD](ws: WebSocket, m: any) {
    if (phase !== PHASE.PLAY || gameOver) return;
    // 调用 lib/game-flow.ts 的纯函数 validateDiscard 校验出牌合法性
    const bySeat = ws.mySeat!;
    // L-02 修复: hands[bySeat] 已是强类型 Tile[], 直接传给 validateDiscard
    const validation = validateDiscard(hands[bySeat], m.tileId, currentTurn, bySeat, !!claim);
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
    handCounts[bySeat] = hands[bySeat].length;
    // 桌面外框 outerSize=23, 半径约 11.5; 弃牌区限定在 ±7.4 内 (见 game.html discardZone)
    // 留点裕度, 用 ±8 作为安全范围
    const x = Math.max(-8, Math.min(8, Number(m.x) || 0));
    const z = Math.max(-8, Math.min(8, Number(m.z) || 0));
    const rotY = (((Number(m.rotY) || 0) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    logger.info('game', '出牌', { seat: bySeat, tile: tile.type + '|' + tile.value });
    recordDiscard(bySeat, tile);
    broadcast({
      type: MSG.DISCARD_BC,
      tileId: tile.id,
      bySeat,
      x,
      z,
      rotY,
      faceUp: true,
      tile: { id: tile.id, type: tile.type, value: tile.value },
    });
    // 进入认领窗口(碰/杠/胡), 无人认领则推进下一家
    openClaimWindow(tile, bySeat);
  },

  [MSG.CLAIM](ws: WebSocket, m: any) {
    if (phase !== PHASE.PLAY || gameOver) return;
    const seat = ws.mySeat ?? -1;
    // L-02 修复: action 显式断言为 ClaimAction 联合类型, 编译器校验
    const action: 'win' | 'kong' | 'pong' | 'ckong' | 'addKong' | 'pass' = m.action;
    // A) 弃牌认领窗口
    if (claim && claim.offers[seat]) {
      if (action === 'pass' || claim.offers[seat].includes(action)) {
        // 仅 win/kong/pong/pass 进入 responses (ckong/addKong 走 B 分支)
        const claimAction: 'win' | 'kong' | 'pong' | 'pass' =
          action === 'win' || action === 'kong' || action === 'pong' || action === 'pass' ? action : 'pass';
        claim.responses[seat] = { action: claimAction, value: m.value };
        // 所有可认领者都已响应 → 立即裁决
        const allAnswered = Object.keys(claim.offers).every((s) => claim!.responses[+s]);
        if (allAnswered) resolveClaims();
      }
      return;
    }
    // B) 自己回合的自摸操作(自摸胡 / 暗杠 / 续杠)
    if (seat === currentTurn && !claim) {
      if (action === 'win') {
        if (_canWin(hands[seat], melds[seat].length)) doWin(seat, null, -1, true);
        return;
      }
      if (action === 'ckong' || action === 'addKong') {
        doKong(seat, action, m.value);
        return;
      }
    }
  },
};

// 注: ws.on('close') 在 wss.on('connection') 内注册, 见上方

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
function shutdown(signal: any) {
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
process.on('unhandledRejection', (reason) => {
  logger.error('fatal', 'unhandledRejection, 准备退出', { reason: String(reason) });
  setTimeout(() => process.exit(1), 1000);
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
};

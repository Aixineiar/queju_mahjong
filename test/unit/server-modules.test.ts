// ============================================================
// test/server-modules.test.ts — 服务端模块单元测试 (房间/协议/注册表/战报)
// ------------------------------------------------------------
// 背景: protocol/room 的分支必须有单元级保障 (e2e 覆盖不到 c8 统计),
// 房间注册表/顶替/战报模块同理。本文件用假 Room + 假 WebSocket 直驱
// handleJoin / createProtocol 的全部分支:
//   1. rooms.ts       房间码规范化 + 注册表增删查 (默认房间保护)
//   2. records.ts     战报落盘 (启用/停用两路)
//   3. room.ts        JOIN 四分支: 占座/重连/刷新/顶替 + 座位号校验
//   4. protocol.ts    消息分发: 门禁/守卫/错误路径
// ============================================================
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ---- 战报目录指向临时目录 (records.ts 在模块加载时读 env, 须在 import 前设置) ----
const tmpRecords = fs.mkdtempSync(path.join(os.tmpdir(), 'queju-records-'));
process.env.GAME_RECORDS_DIR = tmpRecords;

import { normalizeRoomCode, registerRoom, getRoom, allRooms, removeRoom } from '../../server/room-registry.ts';
// records.ts 在模块加载时读取 GAME_RECORDS_DIR —— ESM 静态 import 会提升到
// env 赋值之前, 因此这里必须用动态 import (见文件顶部 env 设置)。
const { writeGameRecord, listGameRecords, readGameRecord } = await import('../../server/records.ts');
import { createRoom, handleJoin, takeOverSeat, type Room } from '../../server/room.ts';
import { createProtocol, type Protocol } from '../../server/protocol.ts';
import { computeTestFlags } from '../../server/scheduler.ts';
import { generateSeatToken } from '../../server/security.ts';
import { saveStats, loadStats } from '../../server/stats.ts';
import type { Seat } from '../../server/types.ts';
import { PHASE, MSG } from '../../public/proto/protocol.mjs';
import type { Tile } from '../../lib/mahjong.ts';

// ---------------- 假 WebSocket / 假 Room 装配 ----------------

interface FakeWs {
  readyState: number;
  OPEN: number;
  mySeat: number;
  myName: string;
  sent: Array<Record<string, unknown>>;
  closed: boolean;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  removeAllListeners(ev?: string): void;
  on(ev: string, fn: (...args: unknown[]) => void): void;
  ping(): void;
  terminate(): void;
  _lastPongAt?: number;
  _outSeq?: number;
  room?: unknown;
}

function fakeWs(): FakeWs & (import('ws').WebSocket & Record<string, unknown>) {
  const ws: FakeWs = {
    readyState: 1,
    OPEN: 1,
    mySeat: -1,
    myName: '',
    sent: [],
    closed: false,
    send(data: string) {
      ws.sent.push(JSON.parse(data));
    },
    close() {
      ws.closed = true;
    },
    removeAllListeners() {},
    on() {},
    ping() {},
    terminate() {},
  };
  return ws as unknown as FakeWs & (import('ws').WebSocket & Record<string, unknown>);
}

/** 组装一个 Room 并立即挂上极简 core stub (本文件不依赖真实牌堆逻辑) */
function fakeRoom(code = ''): Room {
  const room = createRoom(code);
  stubCore(room);
  return room;
}

/** 极简 GameCore stub: 只实现 protocol/room 分支读取的字段与方法 */
function stubCore(room: Room) {
  (room as unknown as { core: Record<string, unknown> }).core = {
    phase: PHASE.WAITING,
    dealer: -1,
    currentTurn: -1,
    gameOver: false,
    dealing: false,
    mustDiscardOnly: false,
    claim: null,
    hands: [[], [], [], []],
    melds: [[], [], [], []],
    discards: [[], [], [], []],
    handCounts: [0, 0, 0, 0],
    diceResults: {},
    diceCursor: 0,
    dealCursor: 0,
    backCursor: 135,
    deck: [],
    lastDiscard: null,
    lastDrawnTileId: [null, null, null, null],
    pendingKong: null,
    kongDrawSeat: -1,
    honba: 0,
    handNumber: 0,
    isLastTileDrawn: () => false,
    rollDiceFor: () => {},
    runDealSequence: () => {},
    startDicePhase: () => {},
    resetRoundState: () => {},
    performDiscard: () => {},
    doWin: () => {},
    doKong: () => {},
    resolveClaims: () => {},
    computeSelfOptions: () => ({ canWin: false, ckong: [], addKong: [], tenpaiHints: null }),
    roundMeta: () => ({ roundWind: '东', handNumber: 1, honba: 0 }),
    buildReconnectState: () => ({ phase: 'play', yourHand: [] }),
    wallRemaining: () => 83,
  };
}

// ---------------- rooms.ts ----------------

test('rooms: normalizeRoomCode 大写化 + 剔除非法字符 + 截断', () => {
  assert.equal(normalizeRoomCode('ab12'), 'AB12');
  assert.equal(normalizeRoomCode(' a-b!c '), 'ABC');
  assert.equal(normalizeRoomCode('1234567890'), '12345678');
  assert.equal(normalizeRoomCode(42), '');
  assert.equal(normalizeRoomCode(null), '');
  assert.equal(normalizeRoomCode(''), '');
});

test('rooms: 注册表增删查 + 默认房间保护', () => {
  const before = allRooms().length;
  const room = fakeRoom('ZZ9');
  stubCore(room);
  registerRoom(room);
  assert.equal(getRoom('ZZ9'), room);
  assert.ok(allRooms().includes(room));
  assert.equal(allRooms().length, before + 1);
  removeRoom('ZZ9');
  assert.equal(getRoom('ZZ9'), undefined);
  // 默认房间不可删除
  const def = fakeRoom('');
  registerRoom(def);
  removeRoom('');
  assert.equal(getRoom(''), def);
  removeRoom('');
});

// ---------------- records.ts ----------------

test('records: 战报落盘到自定义目录 (异步)', async () => {
  writeGameRecord({ room: 'covtest', reason: 'win', marker: 'hello-record' });
  // 异步写盘, 轮询等待
  const dir = tmpRecords;
  let found = false;
  for (let i = 0; i < 40 && !found; i++) {
    await new Promise((r) => setTimeout(r, 50));
    const day = new Date().toISOString().slice(0, 10);
    const dayDir = path.join(dir, day);
    if (fs.existsSync(dayDir)) {
      found = fs.readdirSync(dayDir).some((f) => {
        if (!f.endsWith('.json')) return false;
        const txt = fs.readFileSync(path.join(dayDir, f), 'utf-8');
        return txt.includes('hello-record');
      });
    }
  }
  assert.ok(found, '战报 JSON 应出现在 GAME_RECORDS_DIR 下');
});

test('records: 非法目录不抛异常 (静默降级)', () => {
  // 不应抛出 (内部 try/catch); 传一个会被 mkdir 拒绝的路径
  assert.doesNotThrow(() => {
    const bogus = path.join(tmpRecords, 'x', 'y');
    process.env.GAME_RECORDS_DIR = bogus;
    // 直接调用内部导出 (目录含保留字符等在 Windows 上可能成功, 这里只验证不抛)
    try {
      writeGameRecord({ room: 'bogus' });
    } finally {
      process.env.GAME_RECORDS_DIR = tmpRecords;
    }
  });
});

test('records: listGameRecords / readGameRecord — 列表元信息 + 全文读取 + 穿越拒绝', async () => {
  writeGameRecord({ room: 'covtest2', reason: 'win', marker: 'detail-probe' });
  // 轮询等待异步落盘
  let listed: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 40 && !listed.length; i++) {
    await new Promise((r) => setTimeout(r, 50));
    listed = (await listGameRecords(50)).filter((r) => r.room === 'covtest2');
  }
  assert.ok(listed.length, 'listGameRecords 应列出刚落的战报');
  const meta = listed[0];
  assert.ok(typeof meta.id === 'string' && (meta.id as string).includes('/'), 'id 应形如 day/file.json');
  // 全文读取 (S-11: 异步返回)
  const full = await readGameRecord(meta.id);
  assert.ok(full, 'readGameRecord 应能读取全文');
  assert.equal(full && full.marker, 'detail-probe');
  // 非法 id / 路径穿越全部拒绝
  assert.equal(await readGameRecord('../secrets.json'), null, '穿越 id 应被拒');
  assert.equal(await readGameRecord('no-such-day/record-1-a.json'), null, '不存在的 id 应返回 null');
  assert.equal(await readGameRecord(42), null, '非字符串 id 应返回 null');
  // 列表条目不含手牌明细 (元信息口径)
  assert.ok(!('lastWinBc' in meta), '列表条目不应带完整 lastWinBc');
});

// ---------------- room.ts: JOIN 四分支 ----------------

function seatOf(room: Room, i: number): Seat | null {
  return room.seats[i];
}

let room: Room;
let proto: Protocol;

beforeEach(() => {
  room = fakeRoom('UT');
  stubCore(room);
  registerRoom(room);
  proto = createProtocol(room, {
    scheduleActionTimer: () => {},
    scheduleDiceTimer: () => {},
    scheduleDealTimer: () => {},
    clearDiceTimer: () => {},
    clearAutoTimers: () => {},
  });
  room.handleMessage = proto.handleMessage;
});

test('join: 正常占座 — 座位写入 + WELCOME + seatToken 下发', () => {
  const ws = fakeWs();
  handleJoin(room, ws as never, { seat: 1, name: '张三' });
  const seat = seatOf(room, 1);
  assert.ok(seat, '座位应被占用');
  assert.equal(seat!.name, '张三');
  assert.equal(ws.mySeat, 1);
  const welcome = ws.sent.find((m) => m.type === MSG.WELCOME);
  assert.ok(welcome, '应收到 WELCOME');
  assert.ok(welcome!.seatToken, '应下发 seatToken');
});

test('join: 非法座位号 — NaN/字符串/越界 全部拒绝 (P3-#2 回归)', () => {
  for (const bad of [NaN, '2', 4, -1, 1.5, null]) {
    const ws = fakeWs();
    handleJoin(room, ws as never, { seat: bad as number, name: 'X' });
    const err = ws.sent.find((m) => m.type === MSG.ERROR);
    assert.ok(err, `seat=${String(bad)} 应被拒绝`);
    assert.equal(seatOf(room, 2), null, `seat=${String(bad)} 不应占用任何座位`);
  }
});

test('join: 已占座位再次占座 — SEAT_FULL', () => {
  const w1 = fakeWs();
  handleJoin(room, w1 as never, { seat: 0, name: 'A' });
  const w2 = fakeWs();
  handleJoin(room, w2 as never, { seat: 0, name: 'B' });
  const full = w2.sent.find((m) => m.type === MSG.SEAT_FULL);
  assert.ok(full, '后来者应收到 SEAT_FULL');
  assert.equal(seatOf(room, 0)!.name, 'A');
});

test('join: 已入座连接重复 JOIN — 忽略', () => {
  const ws = fakeWs();
  handleJoin(room, ws as never, { seat: 2, name: 'A' });
  const sentCount = ws.sent.length;
  handleJoin(room, ws as never, { seat: 3, name: 'A' });
  assert.equal(ws.sent.length, sentCount, '重复 JOIN 不产生新消息');
});

test('join: 浏览器刷新重连 (同名+token) — WELCOME 再次下发', () => {
  const w1 = fakeWs();
  handleJoin(room, w1 as never, { seat: 0, name: 'A' });
  const token = seatOf(room, 0)!.seatToken;
  const w2 = fakeWs();
  handleJoin(room, w2 as never, { seat: 0, name: 'A', seatToken: token });
  const welcome = w2.sent.find((m) => m.type === MSG.WELCOME);
  assert.ok(welcome, '刷新重连应成功');
  assert.equal(welcome!.seatToken, token, 'token 沿用不轮换');
});

test('join: 断线后同名重连 (token 匹配) — 恢复座位', () => {
  const w1 = fakeWs();
  handleJoin(room, w1 as never, { seat: 0, name: 'A' });
  const token = seatOf(room, 0)!.seatToken;
  // 模拟断线
  seatOf(room, 0)!.ws = null;
  seatOf(room, 0)!.disconnectedAt = Date.now();
  const w2 = fakeWs();
  handleJoin(room, w2 as never, { seat: 0, name: 'A', seatToken: token });
  assert.equal(seatOf(room, 0)!.ws, w2 as never, '座位应换绑到新连接');
});

test('join: 断线后异名宽限期内被拒 — 顶替倒计时提示', () => {
  const w1 = fakeWs();
  handleJoin(room, w1 as never, { seat: 0, name: 'A' });
  seatOf(room, 0)!.ws = null;
  seatOf(room, 0)!.disconnectedAt = Date.now();
  const w2 = fakeWs();
  handleJoin(room, w2 as never, { seat: 0, name: 'B' });
  const err = w2.sent.find((m) => m.type === MSG.ERROR);
  assert.ok(err, '宽限期内异名加入应被拒绝');
  assert.ok(String(err!.msg).includes('可顶替'), '提示应包含顶替倒计时语义');
});

test('unknown msg: 原型链属性名不会被当作 handler 执行 (P2 安全回归)', () => {
  const ws = fakeWs();
  for (const type of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
    assert.doesNotThrow(() => proto.handleMessage(ws as never, { type }), `type=${type} 不应抛异常`);
  }
  assert.equal(ws.sent.length, 0, '原型链属性名不得产生任何业务消息');
});

test('unknown msg: 非字符串 type 也不抛异常', () => {
  const ws = fakeWs();
  for (const type of [null, undefined, 42, {}, []]) {
    assert.doesNotThrow(() => proto.handleMessage(ws as never, { type } as never));
  }
});

test('takeover: 顶替者分数 = 其历史分, 原玩家分数仍可恢复', () => {
  const w1 = fakeWs();
  handleJoin(room, w1 as never, { seat: 0, name: 'A', playerId: 'ut-id-A' });
  room.seats[0]!.score = 12;
  room.seats[0]!.consecutiveDealerWins = 2;
  saveStats('ut-id-B', 'B', 5, 1);

  room.seats[0]!.ws = null;
  room.seats[0]!.disconnectedAt = Date.now() - 31_000;
  (room.core as unknown as { phase: string }).phase = PHASE.PLAY;
  room.buildReconnectState = () => ({ phase: 'play', yourHand: [] });

  const w2 = fakeWs();
  handleJoin(room, w2 as never, { seat: 0, name: 'B', playerId: 'ut-id-B' });

  assert.equal(room.seats[0]!.score, 5, '顶替者应继承自己的历史分, 而不是原玩家的');
  assert.equal(room.seats[0]!.consecutiveDealerWins, 1);
  assert.equal(loadStats('ut-id-A', 'A')?.score, 12, '原玩家分数应仍可按 playerId 恢复');
  assert.equal(loadStats('ut-id-A', 'A')?.consecutiveDealerWins, 2);
});

test('join: 游戏进行中的空座允许补位 — 下发 RECONNECT_STATE 并广播重连', () => {
  (room.core as unknown as { phase: string }).phase = PHASE.PLAY;
  room.seats[0] = null; // 模拟 5min 清座
  const w = fakeWs();
  handleJoin(room, w as never, { seat: 0, name: '补位者', playerId: 'ut-id-C' });

  const seated = room.seats[0] as { name: string } | null;
  assert.ok(seated, '空座应允许入座');
  assert.equal(seated.name, '补位者');
  assert.equal(
    w.sent.find((m) => m.type === MSG.ERROR),
    undefined,
    '不应再回"游戏已开始"'
  );
  assert.ok(
    w.sent.some((m) => m.type === MSG.RECONNECT_STATE),
    '接手者应收到完整状态包'
  );
  assert.ok(
    w.sent.some((m) => m.type === MSG.PLAYER_RECONNECTED),
    '应广播该座位重新有主'
  );
  // 座位数恒为 4 (数组长度), 不会出现第 5 个座位
  assert.equal(room.seats.length, 4);
});

test('takeover: 宽限期满后异名顶替 — 换绑/token 轮换/状态包下发', () => {
  const w1 = fakeWs();
  handleJoin(room, w1 as never, { seat: 0, name: 'A' });
  const oldToken = seatOf(room, 0)!.seatToken;
  seatOf(room, 0)!.ws = null;
  seatOf(room, 0)!.disconnectedAt = Date.now() - 31_000; // 缺席超过 TIMING.reconnect
  // 游戏进行中场景: phase=play, 下发完整状态包
  (room.core as unknown as { phase: string }).phase = PHASE.PLAY;
  room.buildReconnectState = () => ({ phase: 'play', yourHand: [] });
  const w2 = fakeWs();
  handleJoin(room, w2 as never, { seat: 0, name: 'B' });
  assert.equal(seatOf(room, 0)!.name, 'B', '座位名应换成顶替者');
  assert.notEqual(seatOf(room, 0)!.seatToken, oldToken, 'seatToken 必须轮换');
  assert.equal(seatOf(room, 0)!.disconnectedAt, null);
  const welcome = w2.sent.find((m) => m.type === MSG.WELCOME);
  const state = w2.sent.find((m) => m.type === MSG.RECONNECT_STATE);
  assert.ok(welcome && state, '顶替者应收到 WELCOME + RECONNECT_STATE');
});

// ---------------- protocol.ts: 消息分发 ----------------

test('join: 宽限期内无 token 刷新在线座位 — 拒绝 (防同名抢座)', () => {
  const w1 = fakeWs();
  handleJoin(room, w1 as never, { seat: 0, name: 'A' });
  // 原玩家仍在线 (seat.ws === w1): 宽限期只保护"座位无存活连接"的
  // WELCOME 丢失场景, 在线座位必须验 token, 否则 3 秒内同名者可直接踢座
  const w2 = fakeWs();
  handleJoin(room, w2 as never, { seat: 0, name: 'A' });
  const err = w2.sent.find((m) => m.type === MSG.ERROR);
  assert.ok(err, '在线座位的无 token JOIN 应被拒');
  assert.equal(seatOf(room, 0)!.ws, w1, '原玩家的连接不应被顶替');
});

test('protocol: 未知消息类型静默忽略', () => {
  const ws = fakeWs();
  assert.doesNotThrow(() => proto.handleMessage(ws as never, { type: 'noSuchMsg' }));
});

test('protocol: ROLL_DICE 座位不匹配被拒', () => {
  const ws = fakeWs();
  const core = room.core as unknown as { phase: string; diceCursor: number };
  core.phase = PHASE.DICE;
  core.diceCursor = 0; // 当前轮到 DICE_ORDER[0] = 3
  proto.handleMessage(ws as never, { type: MSG.ROLL_DICE });
  const err = ws.sent.find((m) => m.type === MSG.ERROR);
  assert.ok(err, '非当前骰位的投骰应被拒');
});

test('protocol: SYNC 未入座 — 静默忽略', () => {
  const ws = fakeWs();
  proto.handleMessage(ws as never, { type: MSG.SYNC });
  assert.ok(!ws.sent.some((m) => m.type === MSG.RECONNECT_STATE), '未入座不应回状态包');
});

test('protocol: SYNC 入座后 — 回 RECONNECT_STATE (失步恢复入口)', () => {
  const ws = fakeWs();
  handleJoin(room, ws as never, { seat: 1, name: 'S' });
  proto.handleMessage(ws as never, { type: MSG.SYNC });
  assert.ok(
    ws.sent.some((m) => m.type === MSG.RECONNECT_STATE),
    '应回权威状态包'
  );
});

test('protocol: RESTART 未入座 — 拒绝', () => {
  const ws = fakeWs();
  proto.handleMessage(ws as never, { type: MSG.RESTART });
  const err = ws.sent.find((m) => m.type === MSG.ERROR);
  assert.ok(err && String(err.msg).includes('未入座'));
});

test('protocol: RESTART 未满 4 人 — 拒绝', () => {
  const w = fakeWs();
  handleJoin(room, w as never, { seat: 0, name: 'A' });
  w.sent.length = 0;
  proto.handleMessage(w as never, { type: MSG.RESTART });
  const err = w.sent.find((m) => m.type === MSG.ERROR);
  assert.ok(err && String(err.msg).includes('4人'), '不足 4 人应拒绝 RESTART');
});

test('protocol: START_DEAL 非庄家 — 拒绝', () => {
  const w = fakeWs();
  handleJoin(room, w as never, { seat: 0, name: 'A' });
  (room.core as unknown as { phase: string; dealer: number }).phase = PHASE.DEAL;
  (room.core as unknown as { phase: string; dealer: number }).dealer = 1;
  w.sent.length = 0;
  proto.handleMessage(w as never, { type: MSG.START_DEAL });
  const err = w.sent.find((m) => m.type === MSG.ERROR);
  assert.ok(err, '非庄家发牌应被拒');
});

test('protocol: DISCARD 非数字 tileId — 明确错误 (claim-flow 守卫)', () => {
  const w = fakeWs();
  handleJoin(room, w as never, { seat: 0, name: 'A' });
  const core = room.core as unknown as { phase: string; currentTurn: number; hands: Tile[][] };
  core.phase = PHASE.PLAY;
  core.currentTurn = 0;
  core.hands[0] = [{ id: 1, type: 'wan', value: 1 }];
  w.sent.length = 0;
  proto.handleMessage(w as never, { type: MSG.DISCARD, tileId: 'junk' });
  const err = w.sent.find((m) => m.type === MSG.ERROR);
  assert.ok(err, '非数字 tileId 应被拒');
});

test('protocol: CLAIM 暗杠缺 value — 明确错误而非内部异常 (P3-#1 回归)', () => {
  const w = fakeWs();
  handleJoin(room, w as never, { seat: 0, name: 'A' });
  const core = room.core as unknown as { phase: string; currentTurn: number; mustDiscardOnly: boolean; claim: null };
  core.phase = PHASE.PLAY;
  core.currentTurn = 0;
  core.mustDiscardOnly = false;
  core.claim = null;
  w.sent.length = 0;
  proto.handleMessage(w as never, { type: MSG.CLAIM, action: 'ckong' });
  const err = w.sent.find((m) => m.type === MSG.ERROR);
  assert.ok(err, '缺 value 的暗杠应回明确错误');
  assert.ok(String(err!.msg).includes('value'), '错误信息应指明 value 缺失');
});

test('protocol: CLAIM 认领窗口响应 + 全员应答触发裁决', () => {
  const w = fakeWs();
  handleJoin(room, w as never, { seat: 0, name: 'A' });
  const claim = {
    tile: { id: -1, type: 'wan', value: 5 },
    fromSeat: 1,
    offers: { 0: ['pong'] },
    responses: {} as Record<number, unknown>,
    timer: null,
    deadline: Date.now() + 1000,
  };
  let resolved = 0;
  const core = room.core as unknown as Record<string, unknown>;
  core.phase = PHASE.PLAY;
  core.claim = claim;
  core.resolveClaims = () => {
    resolved++;
  };
  w.sent.length = 0;
  proto.handleMessage(w as never, { type: MSG.CLAIM, action: 'pong' });
  assert.equal(claim.responses[0] && (claim.responses[0] as { action: string }).action, 'pong');
  assert.equal(resolved, 1, '唯一被邀请者应答后应立即裁决');
});

test('protocol: CLAIM 窗口期间未提供动作 — 静默忽略', () => {
  const w = fakeWs();
  handleJoin(room, w as never, { seat: 0, name: 'A' });
  const core = room.core as unknown as { claim: Record<string, unknown>; phase: string };
  core.phase = PHASE.PLAY;
  core.claim = { tile: {}, fromSeat: 1, offers: { 0: ['pong'] }, responses: {}, timer: null, deadline: 0 };
  w.sent.length = 0;
  proto.handleMessage(w as never, { type: MSG.CLAIM, action: 'kong' });
  assert.equal(
    w.sent.find((m) => m.type === MSG.ERROR),
    undefined,
    '未提供的动作不回错误'
  );
});

test('protocol: TEST_DEAL 生产环境拒绝', () => {
  // 语义验证不依赖调用进程的 NODE_ENV (残留 NODE_ENV=test 会让本用例伪失败):
  // 拒绝逻辑的条件表达式用 scheduler.computeTestFlags 纯函数注入「未开启测试模式」直接断言。
  const flags = computeTestFlags({ NODE_ENV: 'production', MANUAL_TEST: undefined });
  assert.equal(flags.TEST_MODE, false, 'production 环境 TEST_MODE 必须为 false');
  assert.equal(flags.MANUAL_TEST, false, 'production 环境 MANUAL_TEST 必须为 false');
  assert.equal(flags.TEST_MODE || flags.MANUAL_TEST, false, 'TEST_DEAL_ENABLED 条件必须为 false');
  // 再验证 computeTestFlags 本身对两种开启方式的判定 (拒绝逻辑的反面)
  assert.equal(computeTestFlags({ NODE_ENV: 'test' }).TEST_MODE, true);
  assert.equal(computeTestFlags({ MANUAL_TEST: '1' }).MANUAL_TEST, true);
});

test('scheduler: computeTestFlags 默认读进程环境 (集成口径)', () => {
  // 默认参数走 process.env: 仅断言返回结构, 不对宿主环境值做假设
  const flags = computeTestFlags();
  assert.equal(typeof flags.TEST_MODE, 'boolean');
  assert.equal(typeof flags.MANUAL_TEST, 'boolean');
});

// ============================================================
// test/score-ledger.test.ts — 计分台账守恒测试基建
// ------------------------------------------------------------
// 背景: 番数明细 (calcScore) 有大量断言, 但台账增量 (addScore) 同样必须守恒 ——
// 自摸结算若非零和 (胡牌者 +N、三家各 −N, 净蒸发 2N) 不会被番数断言发现。
//
// 本文件用 stub host 驱动 GameCore 的真实结算路径 (doWin/handleDraw),
// 对台账增量做零和断言: 任何一局结束后 Σ(各座分差) 必须 === 0。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GameCore, type GameHost, type GameRules, type GameTiming } from '../../lib/game-core.ts';
import { PHASE, MSG, DICE_ORDER } from '../../public/proto/protocol.mjs';
import { makeTiles, type Tile } from '../../lib/mahjong.ts';

// ---------------- stub host ----------------

interface Ledger {
  core: GameCore;
  scores: number[];
  dealerWins: number[];
  /** 每条 addScore 的流水 (排查用) */
  entries: Array<{ seat: number; delta: number }>;
}

function makeHost(ledger: Ledger, rules?: Partial<GameRules>): GameHost {
  const timing: GameTiming = {
    diceAnim: 0,
    claimWindow: 100,
    turnDelay: 0,
    dealStep: 0,
    dealStepFast: 0,
  };
  return {
    proto: { PHASE, MSG, DICE_ORDER },
    timing,
    testMode: true,
    rules: {
      selfDrawPay: 'all',
      dealerContinue: true,
      drawPenaltyRounding: 'remainder-dealer',
      ...rules,
    },

    isOccupied: () => true, // 单测: 4 家恒满
    seatName: (seat) => `P${seat}`,
    getScore: (seat) => ledger.scores[seat],
    addScore: (seat, delta) => {
      ledger.scores[seat] += delta;
      ledger.entries.push({ seat, delta });
    },
    getDealerWins: (seat) => ledger.dealerWins[seat],
    addDealerWin: (seat) => {
      ledger.dealerWins[seat] += 1;
    },
    clearDealerWins: (seat) => {
      ledger.dealerWins[seat] = 0;
    },

    broadcast: () => {},
    broadcastRoom: () => {},
    sendToSeat: () => {},
    sendTileToAll: () => {},
    offerClaim: () => {},
    offerSelfOptions: () => {},

    // 同步执行: 骰子阶段的 nextDice 链在测试中即时完成
    schedule: (fn) => {
      fn();
      return null;
    },
    cancel: () => {},
    clearAutoTimers: () => {},
    scheduleActionTimer: () => {},
    scheduleDiceTimer: () => {},
    scheduleDealTimer: () => {},

    log: () => {},
  };
}

function makeCore(rules?: Partial<GameRules>): Ledger {
  const ledger: Ledger = {
    core: null as unknown as GameCore,
    scores: [0, 0, 0, 0],
    dealerWins: [0, 0, 0, 0],
    entries: [],
  };
  const host = makeHost(ledger, rules);
  ledger.core = new GameCore(host);
  return ledger;
}

const sumOf = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

// ---------------- 七对自摸 (P0 复现场景) ----------------

test('台账守恒: 庄家七对自摸 — Σ分差 === 0, 胡者收三家全额', () => {
  const l = makeCore();
  const core = l.core;
  core.resetRoundState(true);
  core.dealer = 0;
  // 七对手牌 (14 张, 已含摸到的第 14 张): 万 1-7 各一对
  core.hands[0] = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 4],
    ['wan', 4],
    ['wan', 5],
    ['wan', 5],
    ['wan', 6],
    ['wan', 6],
    ['wan', 7],
    ['wan', 7],
  ]);
  const before = l.scores.slice();
  core.doWin(0, null, -1, true);
  const deltas = l.scores.map((s, i) => s - before[i]);
  assert.equal(sumOf(deltas), 0, `自摸结算必须零和, 实际分差 ${deltas}`);
  assert.equal(deltas[0], -(deltas[1] + deltas[2] + deltas[3]), '胡牌者收入 = 三家支付之和');
  // 'all' 语义: 三家各付全额, 胡者收 3 倍
  const fan = core.roundMeta(),
    _ = fan; // roundMeta 与本断言无关, 仅防 tree-shake 误删
  assert.ok(deltas[0] > 0 && deltas[1] < 0 && deltas[1] === deltas[2] && deltas[2] === deltas[3]);
});

test('台账守恒: 闲家点炮 — Σ分差 === 0, 点炮者付全额', () => {
  const l = makeCore();
  const core = l.core;
  core.resetRoundState(true);
  core.dealer = 0;
  // seat2: 3 刻 + 1 对, 听 白
  core.hands[2] = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['tong', 2],
    ['tong', 2],
    ['tong', 2],
    ['tiao', 3],
    ['tiao', 3],
    ['tiao', 3],
    ['feng', '白'],
    ['feng', '白'],
    ['wan', 5],
    ['wan', 5],
  ]);
  const winTile: Tile = { id: 999, type: 'feng', value: '白' };
  const before = l.scores.slice();
  core.doWin(2, winTile, 1, false);
  const deltas = l.scores.map((s, i) => s - before[i]);
  assert.equal(sumOf(deltas), 0, `点炮结算必须零和, 实际分差 ${deltas}`);
  assert.ok(deltas[2] > 0, '胡牌者应为正分');
  assert.equal(deltas[1], -deltas[2], '点炮者付全额');
  assert.equal(deltas[0], 0, '无关座位不应有分差');
  assert.equal(deltas[3], 0, '无关座位不应有分差');
});

test('台账守恒: 自摸 split 语义 — 三家共付 totalFan, 仍零和', () => {
  const l = makeCore({ selfDrawPay: 'split' });
  const core = l.core;
  core.resetRoundState(true);
  core.dealer = 3;
  core.hands[3] = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 4],
    ['wan', 4],
    ['wan', 5],
    ['wan', 5],
    ['wan', 6],
    ['wan', 6],
    ['wan', 7],
    ['wan', 7],
  ]);
  const before = l.scores.slice();
  core.doWin(3, null, -1, true);
  const deltas = l.scores.map((s, i) => s - before[i]);
  assert.equal(sumOf(deltas), 0, `split 自摸必须零和, 实际分差 ${deltas}`);
  assert.ok(deltas[3] > 0);
  // 三家支付总额 = 胡者收入
  assert.equal(deltas[0] + deltas[1] + deltas[2], -deltas[3]);
});

// ---------------- 流局听牌罚分 (P2 复现场景) ----------------

const NOTEN_13 = (): Tile[] =>
  makeTiles([
    ['wan', 1],
    ['tong', 1],
    ['tiao', 1],
    ['wan', 9],
    ['tong', 9],
    ['tiao', 9],
    ['feng', '東'],
    ['feng', '南'],
    ['feng', '西'],
    ['feng', '北'],
    ['feng', '中'],
    ['feng', '發'],
    ['feng', '白'],
  ]);
const TENPAI_13 = (): Tile[] =>
  makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 3],
    ['wan', 4],
    ['wan', 5],
    ['wan', 6],
    ['wan', 7],
    ['wan', 9],
    ['wan', 9],
    ['tong', 3],
    ['tong', 3],
  ]);

test('台账守恒: 流局 3 听 1 不听 — floor 余数归庄家, Σ分差 === 0', () => {
  const l = makeCore();
  const core = l.core;
  core.resetRoundState(true);
  core.dealer = 0; // 庄家听牌 → 余数 +1 落在庄家
  core.hands[0] = TENPAI_13();
  core.hands[1] = NOTEN_13();
  core.hands[2] = TENPAI_13();
  core.hands[3] = TENPAI_13();
  const before = l.scores.slice();
  core.handleDraw();
  const deltas = l.scores.map((s, i) => s - before[i]);
  assert.equal(sumOf(deltas), 0, `流局罚分必须零和, 实际分差 ${deltas}`);
  // 庄家 (听牌, 顺位第一) 分得全部余数: +1; 其他听牌 +0; 不听 -1
  assert.equal(deltas[0], 1);
  assert.equal(deltas[2], 0);
  assert.equal(deltas[3], 0);
  assert.equal(deltas[1], -1);
});

test('台账守恒: 流局庄家不听 — 余数顺延给下一顺位听牌者, Σ分差 === 0', () => {
  const l = makeCore();
  const core = l.core;
  core.resetRoundState(true);
  core.dealer = 1; // 庄家不听 → 余数顺延给顺位最前的听牌者 (seat2)
  core.hands[0] = TENPAI_13();
  core.hands[1] = NOTEN_13();
  core.hands[2] = TENPAI_13();
  core.hands[3] = TENPAI_13();
  const before = l.scores.slice();
  core.handleDraw();
  const deltas = l.scores.map((s, i) => s - before[i]);
  assert.equal(sumOf(deltas), 0);
  assert.equal(deltas[2], 1, '余数应顺延给庄家后最近顺位的听牌者');
  assert.equal(deltas[1], -1);
});

// ---------------- 连庄/轮庄 (P1 复现场景) ----------------

test('连庄生效: doWin 后 pendingNextDealer 被记录, RESTART 后选庄沿用 (不再被骰子覆盖)', () => {
  const l = makeCore();
  const core = l.core;
  core.resetRoundState(true);
  core.dealer = 3;
  // 闲家 0 胡牌 → calcNextDealer: 下家 (3+1)%4 = 0 做庄
  core.hands[0] = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 4],
    ['wan', 4],
    ['wan', 5],
    ['wan', 5],
    ['wan', 6],
    ['wan', 6],
    ['wan', 7],
    ['wan', 7],
  ]);
  core.doWin(0, null, -1, true);
  assert.equal(core.pendingNextDealer, 0, '结算应记录下局庄家目标');
  // RESTART 流程: resetRoundState(false) + startDicePhase + 4 家投骰
  core.resetRoundState(false);
  core.startDicePhase();
  for (const seat of DICE_ORDER) core.rollDiceFor(seat); // stub host 同步执行 nextDice 链
  assert.equal(core.dealer, 0, '下局庄家必须等于结算宣称的 newDealer (不得被骰子重选覆盖)');
});

test('连庄生效: 流局后 RESTART — 庄家连庄', () => {
  const l = makeCore();
  const core = l.core;
  core.resetRoundState(true);
  core.dealer = 2;
  core.hands[0] = TENPAI_13();
  core.hands[1] = TENPAI_13();
  core.hands[2] = TENPAI_13();
  core.hands[3] = NOTEN_13();
  core.handleDraw();
  assert.equal(core.pendingNextDealer, 2, '流局连庄');
  core.resetRoundState(false);
  core.startDicePhase();
  for (const seat of DICE_ORDER) core.rollDiceFor(seat);
  assert.equal(core.dealer, 2, '流局后庄家应连庄');
});

test('本场 (honba): 流局 +1 跨 RESTART 保留, 闲家胡牌归零, 新会话归零', () => {
  const l = makeCore();
  const core = l.core;
  core.resetRoundState(true);
  core.dealer = 2;
  core.hands[0] = TENPAI_13();
  core.hands[1] = TENPAI_13();
  core.hands[2] = TENPAI_13();
  core.hands[3] = NOTEN_13();
  core.handleDraw();
  assert.equal(core.honba, 1, '流局本场 +1');
  core.resetRoundState(false); // 再来一局
  core.startDicePhase();
  assert.equal(core.honba, 1, '同一会话内本场跨局保留 (resetRoundState(false) 不得清零)');
  // 闲家胡牌 → 本场归零
  core.hands[0] = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 4],
    ['wan', 4],
    ['wan', 5],
    ['wan', 5],
    ['wan', 6],
    ['wan', 6],
    ['wan', 7],
    ['wan', 7],
  ]);
  core.dealer = 2;
  core.doWin(0, null, -1, true);
  assert.equal(core.honba, 0, '闲家胡牌本场归零');
  // 新会话归零 (无论当前值)
  core.honba = 5;
  core.resetRoundState(true);
  assert.equal(core.honba, 0, '新会话本场归零');
});

test('连庄规则关闭 (dealerContinue=false): 每局投骰定庄, 连庄加番停用', () => {
  const l = makeCore({ dealerContinue: false });
  const core = l.core;
  core.resetRoundState(true);
  core.dealer = 3;
  // 庄家 3 自摸 → pendingNextDealer 记录 3, 但规则关闭时选庄仍由骰子决定:
  // 让 0 号投出最大点数不可控 (随机骰), 断言改为: 选庄结果 = 骰子最高者而非 pending
  core.hands[3] = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 4],
    ['wan', 4],
    ['wan', 5],
    ['wan', 5],
    ['wan', 6],
    ['wan', 6],
    ['wan', 7],
    ['wan', 7],
  ]);
  core.doWin(3, null, -1, true);
  assert.equal(core.pendingNextDealer, 3);
  core.resetRoundState(false);
  core.startDicePhase();
  for (const seat of DICE_ORDER) core.rollDiceFor(seat);
  // dealerContinue=false 时 nextDice 不消费 pendingNextDealer
  let best = -1,
    bestSum = -1;
  for (const seat of DICE_ORDER) {
    const s = (core.diceResults[seat] || []).reduce((x, y) => x + y, 0);
    if (s > bestSum) {
      bestSum = s;
      best = seat;
    }
  }
  assert.equal(core.dealer, best, '规则关闭时庄家由骰子最高点数决定');
});

test('rollDiceFor 幂等: 同一座位重复投骰被忽略', () => {
  const l = makeCore();
  const core = l.core;
  core.resetRoundState(true);
  core.startDicePhase(); // diceCursor=0, 当前骰位 DICE_ORDER[0]=3
  core.rollDiceFor(DICE_ORDER[0]);
  assert.equal(core.diceCursor, 1, '投骰后推进到下一位');
  // settle 窗口内重复发送 (双击/竞态/非标准客户端): 旧实现会再次调度
  // nextDice, 跳过 DICE_ORDER[1] 的投骰并让 diceResults 缺项污染选庄
  core.rollDiceFor(DICE_ORDER[0]);
  assert.equal(core.diceCursor, 1, '重复投骰不得再次推进 diceCursor');
  assert.deepEqual(Object.keys(core.diceResults), [String(DICE_ORDER[0])], '每座只记一次点数');
});

test('本场停用 (dealerContinue=false): 流局与庄家胡牌都不再累计 honba', () => {
  const l = makeCore({ dealerContinue: false });
  const core = l.core;
  core.resetRoundState(true);
  core.dealer = 2;
  core.hands[0] = TENPAI_13();
  core.hands[1] = TENPAI_13();
  core.hands[2] = TENPAI_13();
  core.hands[3] = NOTEN_13();
  core.handleDraw();
  assert.equal(core.honba, 0, '规则关闭时流局不累计本场');
  // 庄家自摸 → 同样不累计 (旧实现结算帧仍 +1, 与 GameRules 契约矛盾)
  core.hands[2] = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 4],
    ['wan', 4],
    ['wan', 5],
    ['wan', 5],
    ['wan', 6],
    ['wan', 6],
    ['wan', 7],
    ['wan', 7],
  ]);
  core.doWin(2, null, -1, true);
  assert.equal(core.honba, 0, '规则关闭时庄家胡牌不累计本场');
});

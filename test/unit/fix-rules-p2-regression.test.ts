// ============================================================
// test/fix-rules-p2-regression.test.ts — P2-RULES (task-14) RULE-08 回归
// ------------------------------------------------------------
// RULE-08 (S3 防御路径): calcScore 抛异常/返回非法结果时, WIN_BC 宣称的
// 「按基准 1 番结算」必须真实入账 (支付/零和/广播一致), 不能无人支付。
// 通过 GameHost.calcScore 可选注入制造受控异常 (不依赖生产入口)。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TILE } from '../harness/core-harness.ts';
import type { Harness } from '../harness/core-harness.ts';
import { calcScore, makeTiles, type Tile } from '../../lib/mahjong.ts';
import { PHASE } from '../../public/proto/protocol.mjs';

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

const SEVEN_PAIRS = () =>
  makeTiles([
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

/** 摆成某座刚成胡的合法局面 (算番本身会被注入覆盖, 但手牌/阶段合法) */
function setupWin(seat: number, dealer: number): Harness {
  const h = createHarness();
  const core = h.core;
  core.phase = PHASE.PLAY;
  core.dealer = dealer;
  core.currentTurn = seat;
  core.hands[seat] = SEVEN_PAIRS();
  core.handCounts[seat] = 14;
  return h;
}

function winBcOf(h: Harness): any {
  const wins = h.ofType('winBc');
  assert.equal(wins.length, 1, '应广播且仅广播一条 WIN_BC');
  return wins[0];
}

test('RULE-08: 自摸时 calcScore 抛异常 → 仍按 1 番向三家各收 1 分并入账 (默认 all)', () => {
  const h = setupWin(0, 0);
  const core = h.core;
  h.host.calcScore = () => {
    throw new Error('injected calcScore failure');
  };
  assert.doesNotThrow(() => core.doWin(0, null, -1, true));
  const win = winBcOf(h);
  assert.equal(win.score.fan, 1);
  assert.equal(win.scoreError, true);
  assert.deepEqual(
    win.score.breakdown.map((b: any) => b.name),
    ['结算异常']
  );
  assert.deepEqual(h.scores, [3, -1, -1, -1], '自摸兜底: 胡者 +3, 三家各 -1');
  assert.deepEqual(win.scores, h.scores, 'WIN_BC.scores 必须与实际账本快照一致');
  assert.equal(sum(h.scores), 0, '兜底入账仍须零和');
  assert.equal(core.gameOver, true);
  assert.equal(core.phase, PHASE.WAITING);
  assert.equal(core.honba, 1, '庄家兜底胡牌仍累计本场计数');
  assert.equal(core.pendingNextDealer, 0);
  // 广播完整性: WIN_BC 必须发出, 且随后回到 WAITING PHASE
  const winIdx = h.broadcasts.indexOf(win);
  const phaseIdx = h.broadcasts.findIndex((m) => m.type === 'phase' && m.phase === 'waiting');
  assert.ok(winIdx >= 0 && phaseIdx > winIdx, '应广播 WIN_BC 之后再广播 PHASE(waiting)');
});

test('RULE-08: 点炮时 calcScore 抛异常 → 点炮者付 1 分, 胡者 +1, 零和', () => {
  const h = setupWin(1, 0);
  const core = h.core;
  h.host.calcScore = () => {
    throw new Error('injected calcScore failure');
  };
  core.doWin(1, TILE(999, 'feng', '白'), 0, false);
  const win = winBcOf(h);
  assert.equal(win.score.fan, 1);
  assert.equal(win.scoreError, true);
  assert.deepEqual(h.scores, [-1, 1, 0, 0], '点炮兜底: 炮者 -1, 胡者 +1');
  assert.deepEqual(win.scores, h.scores);
  assert.equal(sum(h.scores), 0);
  assert.equal(core.pendingNextDealer, 1, '闲家胡牌换庄到下家');
  assert.equal(core.honba, 0);
});

test('RULE-08: 自摸 split 规则下兜底 1 番 → 三家共付 1, 仍零和', () => {
  const h = setupWin(0, 0);
  const core = h.core;
  (h.host as any).rules = { selfDrawPay: 'split', dealerContinue: true, drawPenaltyRounding: 'remainder-dealer' };
  h.host.calcScore = () => {
    throw new Error('injected calcScore failure');
  };
  core.doWin(0, null, -1, true);
  const win = winBcOf(h);
  assert.equal(win.score.fan, 1);
  assert.equal(win.scoreError, true);
  assert.equal(sum(h.scores), 0, 'split 兜底仍零和');
  assert.equal(h.scores[0], 1, '胡牌者收实付总额 1');
  assert.equal(h.scores.filter((x) => x === -1).length, 1, '共付 1 分: 仅一家付 1');
  assert.deepEqual(win.scores, h.scores);
});

test('RULE-08: 兜底 1 番不叠加连庄加成 (bonusFan 归零), 但庄家胡牌计数照常推进', () => {
  const h = setupWin(0, 0);
  const core = h.core;
  let dealerWinsAdded = 0;
  h.host.getDealerWins = () => 2;
  h.host.addDealerWin = () => {
    dealerWinsAdded++;
  };
  h.host.calcScore = () => {
    throw new Error('injected calcScore failure');
  };
  core.doWin(0, null, -1, true);
  const win = winBcOf(h);
  const names = win.score.breakdown.map((b: any) => b.name);
  assert.equal(win.score.fan, 1, '兜底固定按基准 1 番, 不叠加连庄加成');
  assert.ok(!names.includes('连庄加成'), `兜底明细不应含连庄加成: ${names.join('、')}`);
  assert.deepEqual(h.scores, [3, -1, -1, -1], '支付按 1 番而非 1+bonus');
  assert.equal(dealerWinsAdded, 1, '庄家胡牌计数仍正常推进');
});

test('RULE-08: calcScore 返回 null / NaN / 负番 / 缺 breakdown 也走 1 番兜底入账', () => {
  const invalidResults: any[] = [
    null,
    { fan: Number.NaN, breakdown: [] },
    { fan: -2, breakdown: [{ name: 'bad', fan: -2, reason: 'x' }] },
    { fan: 2 },
  ];
  for (const bad of invalidResults) {
    const h = setupWin(0, 0);
    const core = h.core;
    h.host.calcScore = () => bad;
    assert.doesNotThrow(() => core.doWin(0, null, -1, true), '非法算番结果不得让 doWin 抛出');
    const win = winBcOf(h);
    assert.equal(win.score.fan, 1, `非法返回 ${JSON.stringify(bad)} 应兜底 1 番`);
    assert.equal(win.scoreError, true);
    assert.deepEqual(h.scores, [3, -1, -1, -1], `非法返回 ${JSON.stringify(bad)} 仍应支付`);
    assert.equal(sum(h.scores), 0);
    assert.deepEqual(win.scores, h.scores);
  }
});

test('RULE-08 集成: 点炮认领 win → 注入算番异常仍走完 resolveClaims 支付+广播', () => {
  const h = createHarness();
  const core = h.core;
  core.phase = PHASE.PLAY;
  core.dealer = 0;
  core.currentTurn = 0;
  core.turnReady = true;
  core.hands[0] = [TILE(900, 'tiao', 9)];
  core.handCounts[0] = 1;
  core.hands[1] = makeTiles(
    [
      ['wan', 1],
      ['wan', 1],
      ['wan', 1],
      ['wan', 2],
      ['wan', 3],
      ['wan', 4],
      ['tong', 5],
      ['tong', 5],
      ['tong', 5],
      ['tiao', 9],
      ['tiao', 9],
      ['feng', '東'],
      ['feng', '東'],
    ],
    100
  );
  core.handCounts[1] = 13;
  h.host.calcScore = () => {
    throw new Error('injected calcScore failure');
  };
  const discard = core.hands[0].pop() as Tile;
  core.handCounts[0] = 0;
  core.performDiscard(0, discard, false);
  assert.ok(core.claim && core.claim.offers[1].includes('win'), '应给 seat1 点炮胡选项');
  core.claim.responses[1] = { action: 'win' };
  assert.doesNotThrow(() => core.resolveClaims());
  const win = winBcOf(h);
  assert.equal(win.seat, 1);
  assert.equal(win.selfDraw, false);
  assert.equal(win.score.fan, 1);
  assert.equal(win.scoreError, true);
  assert.deepEqual(h.scores, [-1, 1, 0, 0]);
  assert.deepEqual(win.scores, h.scores);
  assert.equal(core.gameOver, true);
});

test('RULE-08 对照: 未注入时正常算番与支付不变 (scoreError=false)', () => {
  const h = setupWin(0, 0);
  const core = h.core;
  assert.equal(h.host.calcScore, undefined, '生产路径不注入 calcScore');
  core.doWin(0, null, -1, true);
  const win = winBcOf(h);
  assert.equal(win.scoreError, false);
  const expected = calcScore({ concealed: SEVEN_PAIRS(), selfDraw: true, isDealer: true });
  assert.equal(win.score.fan, expected.fan);
  assert.deepEqual(h.scores, [expected.fan * 3, -expected.fan, -expected.fan, -expected.fan]);
  assert.equal(sum(h.scores), 0);
});

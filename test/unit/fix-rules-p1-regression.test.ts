// ============================================================
// test/fix-rules-p1-regression.test.ts — P1-RULES (task-12) 回归
// ------------------------------------------------------------
// RULE-05: 全求人排除暗杠副露 (不再与门前清并存)
// RULE-06: 庄家第一手超时优先摸切第 14 张
// NEW-001: 碰后 mustDiscardOnly=true 时 buildReconnectState selfOptions=null
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHarness, TILE } from '../harness/core-harness.ts';
import type { Harness } from '../harness/core-harness.ts';
import { calcScore, makeTiles } from '../../lib/mahjong.ts';
import { PHASE } from '../../public/proto/protocol.mjs';
import { createAutoTimers } from '../../server/timers.ts';
import { TIMING, TEST_MODE } from '../../server/scheduler.ts';

function drainTimers(h: Harness): void {
  let guard = 0;
  while (h.timers.length && guard++ < 500) h.timers.shift()!.fn();
}

const pongOf = (type: any, value: any) => ({
  kind: 'pong' as const,
  tiles: makeTiles([
    [type, value],
    [type, value],
    [type, value],
  ] as any),
  fromSeat: 1,
});
const ckongOf = (type: any, value: any) => ({
  kind: 'ckong' as const,
  tiles: makeTiles([
    [type, value],
    [type, value],
    [type, value],
    [type, value],
  ] as any),
  fromSeat: 0,
});
const kongOf = (type: any, value: any) => ({
  kind: 'kong' as const,
  tiles: makeTiles([
    [type, value],
    [type, value],
    [type, value],
    [type, value],
  ] as any),
  fromSeat: 1,
});

// ============================================================
// RULE-05 — 全求人要求四组明副露，暗杠不算
// ============================================================

test('RULE-05 a: 四暗杠 + 点炮单钓 → 不含全求人 (门前清保留，不再与全求人并存)', () => {
  const ckongs = [ckongOf('wan', 1), ckongOf('wan', 2), ckongOf('wan', 3), ckongOf('tong', 4)];
  const r = calcScore({
    concealed: [{ type: 'feng', value: '東' }],
    melds: ckongs,
    winTile: { type: 'feng', value: '東' },
    selfDraw: false,
  });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(!names.includes('全求人'), `四暗杠不得计全求人, 实际: ${names.join('、')}`);
  assert.ok(names.includes('门前清'), '暗杠不破门前清');
  assert.ok(!(names.includes('全求人') && names.includes('门前清')), '全求人与门前清不得并存');
  // R-05: 4 组暗刻计四暗刻 6 番; 碰碰胡2 + 缺一门1 + 门前清1 + 单钓将1 + 四暗刻6 = 11
  assert.equal(r.fan, 11, `实际 ${r.fan} (${names.join('、')})`);
});

test('RULE-05 b: 3明碰 + 1暗杠 + 点炮单钓 → 不含全求人', () => {
  const melds = [pongOf('wan', 1), pongOf('wan', 2), pongOf('wan', 3), ckongOf('tong', 4)];
  const r = calcScore({
    concealed: [{ type: 'feng', value: '南' }],
    melds,
    winTile: { type: 'feng', value: '南' },
    selfDraw: false,
  });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(!names.includes('全求人'), `含暗杠副露不得计全求人, 实际: ${names.join('、')}`);
  assert.equal(r.fan, 4, `原 fan=6 去掉全求人2 → 4, 实际 ${r.fan} (${names.join('、')})`);
});

test('RULE-05 c: 四组明碰 + 点炮单钓 → 全求人正当成立 (回归保持)', () => {
  const melds = [pongOf('wan', 1), pongOf('wan', 2), pongOf('wan', 3), pongOf('tong', 4)];
  const r = calcScore({
    concealed: [{ type: 'feng', value: '東' }],
    melds,
    winTile: { type: 'feng', value: '東' },
    selfDraw: false,
  });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(names.includes('全求人'), `四明碰应计全求人, 实际: ${names.join('、')}`);
  assert.ok(!names.includes('门前清'));
  assert.equal(r.fan, 6);
});

test('RULE-05 d: 三明碰 + 一明杠 + 点炮单钓 → 仍计全求人 (只排除暗杠)', () => {
  const melds = [pongOf('wan', 1), pongOf('wan', 2), pongOf('wan', 3), kongOf('tong', 4)];
  const r = calcScore({
    concealed: [{ type: 'feng', value: '東' }],
    melds,
    winTile: { type: 'feng', value: '東' },
    selfDraw: false,
  });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(names.includes('全求人'), `明杠属明副露, 应计全求人, 实际: ${names.join('、')}`);
});

// ============================================================
// RULE-06 — 庄家第一手超时优先摸切第 14 张
// ============================================================

test('RULE-06: 发牌后 lastDrawnTileId[dealer] = 庄家第14张 (最后一张跳牌)', () => {
  const h = createHarness();
  const core = h.core;
  core.dealer = 0;
  core.runDealSequence(0, false);
  drainTimers(h);
  assert.equal(core.phase, PHASE.PLAY);
  assert.equal(core.hands[0].length, 14);
  const last = core.hands[0][13];
  assert.equal(core.lastDrawnTileId[0], last.id, '庄家第一手的 lastDrawnTileId 必须指向第14张');
  assert.deepEqual(core.lastDrawnTileId.slice(1), [null, null, null], '其他家发牌结束尚未摸牌, 应为 null');
  // server/timers.ts 的选牌表达式 (findIndex lastDrawnTileId) 命中第14张
  assert.equal(
    core.hands[0].findIndex((t) => t.id === core.lastDrawnTileId[0]),
    13,
    '超时摸切应选第 14 张'
  );
});

test(
  'RULE-06: server AutoTimers 超时后优先打出庄家第14张 (非随机)',
  { skip: TEST_MODE ? 'TEST_MODE 下自动代打被禁用' : false },
  async () => {
    const h = createHarness();
    const core = h.core;
    core.dealer = 0;
    core.runDealSequence(0, false);
    drainTimers(h);
    const lastId = core.hands[0][13].id;
    const timers = createAutoTimers(() => core);
    const oldTimeout = TIMING.turnTimeout;
    TIMING.turnTimeout = 25;
    try {
      timers.scheduleActionTimer(0);
      const deadline = Date.now() + 1500;
      while (core.discards[0].length === 0 && Date.now() < deadline) await sleep(10);
    } finally {
      timers.clearAutoTimers();
      TIMING.turnTimeout = oldTimeout;
    }
    assert.equal(core.discards[0].length, 1, '超时应自动代打出一张');
    assert.equal(core.lastDiscard?.tile.id, lastId, '超时自动代打应优先摸切庄家第14张');
    core.gameOver = true;
  }
);

// ============================================================
// NEW-001 — mustDiscardOnly 下重连包不再下发 selfOptions
// ============================================================

function pongThenReconnect(): { h: Harness; core: any } {
  const h = createHarness();
  const core = h.core as any;
  core.phase = PHASE.PLAY;
  core.dealer = 0;
  core.currentTurn = 0;
  core.turnReady = true;
  core.hands[0] = [TILE(1, 'feng', '東')];
  core.handCounts[0] = 1;
  core.hands[1] = [
    TILE(11, 'wan', 1),
    TILE(12, 'wan', 1),
    TILE(13, 'wan', 1),
    TILE(14, 'wan', 1),
    TILE(15, 'tong', 2),
    TILE(16, 'tong', 3),
    TILE(17, 'tong', 4),
    TILE(18, 'tiao', 5),
    TILE(19, 'tiao', 6),
    TILE(20, 'tiao', 7),
    TILE(21, 'feng', '白'),
    TILE(22, 'feng', '東'),
    TILE(23, 'feng', '東'),
  ];
  core.handCounts[1] = 13;
  const dong = core.hands[0].pop()!;
  core.handCounts[0] = 0;
  core.performDiscard(0, dong, false);
  assert.ok(core.claim && core.claim.offers[1].includes('pong'), 'seat1 应可碰 東');
  core.claim.responses[1] = { action: 'pong' };
  core.resolveClaims();
  assert.equal(core.mustDiscardOnly, true);
  assert.equal(core.currentTurn, 1);
  assert.equal(core.turnReady, true);
  assert.equal(core.hands[1].length, 11);
  return { h, core };
}

test('NEW-001: 碰后 mustDiscardOnly=true 的重连包 selfOptions/selfOptionsRemainingMs 为 null，turnRemainingMs 保留', () => {
  const { core } = pongThenReconnect();
  const rs = core.buildReconnectState(1);
  assert.equal(rs.mustDiscardOnly, true);
  assert.equal(rs.isMyTurn, true);
  assert.equal(rs.selfOptions, null, 'mustDiscardOnly 下不得下发 selfOptions (含 ckong/addKong 假按钮)');
  assert.equal(rs.selfOptionsRemainingMs, null, '无 selfOptions 时 selfOptionsRemainingMs 必须为 null');
  assert.equal(typeof rs.turnRemainingMs, 'number', '出牌 action timer 仍在跑, 应保留 turnRemainingMs');
  assert.ok(rs.turnRemainingMs > 0 && rs.turnRemainingMs <= 60000);
  assert.equal(rs.claimOffer, null);
});

test('NEW-001 对照: 非 mustDiscardOnly 且已就绪时仍返回 selfOptions 与同源 selfOptionsRemainingMs', () => {
  const h = createHarness();
  const core = h.core as any;
  core.phase = PHASE.PLAY;
  core.dealer = 0;
  core.currentTurn = 0;
  core.turnReady = true;
  core.mustDiscardOnly = false;
  core.turnDeadline = Date.now() + 60_000;
  core.hands[0] = [
    TILE(11, 'wan', 1),
    TILE(12, 'wan', 1),
    TILE(13, 'wan', 1),
    TILE(14, 'wan', 1),
    TILE(15, 'tong', 2),
    TILE(16, 'tong', 3),
    TILE(17, 'tong', 4),
    TILE(18, 'tiao', 5),
    TILE(19, 'tiao', 6),
    TILE(20, 'tiao', 7),
    TILE(21, 'feng', '白'),
  ];
  core.handCounts[0] = 11;
  const rs = core.buildReconnectState(0);
  assert.ok(rs.selfOptions, '非 mustDiscardOnly 仍应返回 selfOptions');
  assert.ok(
    rs.selfOptions.ckong.some((x: any) => x.type === 'wan' && x.value === 1),
    'computeSelfOptions 应报出万1 暗杠'
  );
  assert.equal(rs.selfOptionsRemainingMs, rs.turnRemainingMs);
  assert.equal(typeof rs.turnRemainingMs, 'number');
});

test('NEW-001: 真实碰牌链路后 resolveClaims 的碰方重连包不再带 selfOptions', () => {
  const { core } = pongThenReconnect();
  const rs1 = core.buildReconnectState(1);
  assert.equal(rs1.selfOptions, null);
  // 其他座位 (未轮到) 依旧为 null
  const rs0 = core.buildReconnectState(0);
  assert.equal(rs0.isMyTurn, false);
  assert.equal(rs0.selfOptions, null);
});

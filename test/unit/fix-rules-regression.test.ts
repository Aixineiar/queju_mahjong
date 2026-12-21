// ============================================================
// test/fix-rules-regression.test.ts — P0-FIX-01 规则公平性与回合权威回归
// ------------------------------------------------------------
// RULE-01 (S0): DEAL / DRAW_BC 非牌主载荷不得携带可推导牌面的 tile.id
// RULE-02 (S1): 点炮/抢杠胡时 winTile 补成的刻子不算暗刻
// RULE-03 (S1): turnDelay 窗口不得提前出牌；认领窗口内旧摸牌回调必须失效
// 另覆盖 UI-01/05 依赖的 remainingMs / turnRemainingMs 字段 (core 出口部分)
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TILE } from '../harness/core-harness.ts';
import type { Harness } from '../harness/core-harness.ts';
import { calcScore, makeTiles } from '../../lib/mahjong.ts';
import { classifyClaimMsg, takeDiscardTile } from '../../lib/claim-flow.ts';
import { PHASE } from '../../public/proto/protocol.mjs';

function runNextTimer(h: Harness): void {
  const t = h.timers.shift();
  if (!t) throw new Error('没有排队的定时器');
  t.fn();
}

// ============================================================
// RULE-01 — 隐藏手牌不得由非牌主 DEAL / DRAW_BC 的 tile 载荷反推
// ============================================================

test('RULE-01: 发牌 53 张: 非牌主 DEAL 载荷只有 {isBack:true}，不含 id/type/value；牌主仍收真实牌', () => {
  const h = createHarness();
  const core = h.core;
  core.dealer = 0;
  core.runDealSequence(0, false);
  let guard = 0;
  while (h.timers.length && guard++ < 500) runNextTimer(h);
  assert.equal(core.phase, PHASE.PLAY, '发牌应结束进入 play');
  assert.equal(core.hands[0].length, 14, '庄家 14 张');
  assert.deepEqual(
    core.hands.slice(1).map((x) => x.length),
    [13, 13, 13],
    '闲家各 13 张'
  );

  const deals = h.ofType('deal');
  const backs = deals.filter((m) => m.faceUp === false);
  const owners = deals.filter((m) => m.faceUp === true);
  assert.equal(backs.length, 53, '非牌主 DEAL 应为 53 条 (每张发牌一条)');
  assert.equal(owners.length, 53, '牌主 DEAL 应为 53 条');
  for (const m of backs) {
    assert.deepEqual(m.tile, { isBack: true }, '非牌主只应收 {isBack:true}');
    const tile = m.tile as Record<string, unknown>;
    assert.deepEqual(Object.keys(tile), ['isBack'], '非牌主 tile 不得含 id/type/value 键');
    assert.equal('id' in tile, false, 'RULE-01: 非牌主 DEAL 不得带真实牌 id');
    assert.equal('type' in tile, false);
    assert.equal('value' in tile, false);
  }
  // 牌主仍能按 id 收到完整牌面，且与其权威手牌逐张一致
  for (let s = 0; s < 4; s++) {
    const own = owners.filter((m) => m.toSeat === s).map((m) => m.tile);
    const expected = core.hands[s].map((t) => ({ id: t.id, type: t.type, value: t.value }));
    assert.deepEqual(own, expected, `seat${s} 牌主收到的 DEAL 应与权威手牌一致`);
  }
});

test('RULE-01: 摸牌 DRAW_BC 对非牌主同样只有 {isBack:true}，牌主收完整牌且牌墙只消耗一张', () => {
  const h = createHarness();
  const core = h.core;
  core.dealer = 0;
  core.finishDeal([0, 1, 2, 3]);
  const before = core.wallRemaining();
  const drawn = core.drawForSeat(1, false);
  assert.ok(drawn, '应摸到一张牌');
  assert.equal(core.wallRemaining(), before - 1);
  assert.equal(core.hands[1].length, 1);

  const draws = h.ofType('drawBc');
  assert.equal(draws.length, 2, '牌主 + 非牌主各一条 DRAW_BC');
  const back = draws.find((m) => (m.tile as Record<string, unknown>).isBack === true);
  const owner = draws.find((m) => (m.tile as Record<string, unknown>).isBack !== true);
  assert.ok(back, '应有非牌主 DRAW_BC');
  assert.ok(owner, '应有牌主 DRAW_BC');
  assert.deepEqual(back!.tile, { isBack: true });
  assert.deepEqual(Object.keys(back!.tile as Record<string, unknown>), ['isBack']);
  assert.equal(back!.bySeat, 1);
  assert.deepEqual(owner!.tile, { id: drawn!.id, type: drawn!.type, value: drawn!.value });
  // 非牌主消息的全文 (除消息 type 外) 不得出现该牌的真实 id
  assert.equal(JSON.stringify(back).includes('"tileId"'), false);
  const rawBackTile = JSON.stringify(back!.tile);
  assert.equal(rawBackTile, JSON.stringify({ isBack: true }));
});

test('RULE-01 兼容: WIN_BC 结算快照仍保留完整 hands (id/type/value)，旧格式战报回放字段不变', () => {
  const h = createHarness();
  const core = h.core;
  core.phase = PHASE.PLAY;
  core.dealer = 0;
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
  core.handCounts[0] = 14;
  core.doWin(0, null, -1, true);
  const win = h.ofType('winBc')[0];
  assert.ok(win, '应广播 WIN_BC');
  const hands = win!.hands as Array<Array<Record<string, unknown>>>;
  assert.equal(hands[0].length, 14);
  assert.deepEqual(hands[0][0], {
    id: core.hands[0][0].id,
    type: core.hands[0][0].type,
    value: core.hands[0][0].value,
  });
  assert.ok(typeof hands[0][0].id === 'number', 'WIN_BC 结算快照仍带 id (回放依赖)');
});

// ============================================================
// RULE-02 — 点炮/抢杠胡时 winTile 补成的刻子是明刻，不计暗刻
// ============================================================

test('RULE-02 案例1: 点炮 9条补成 999条 → 门前清 + 双暗刻 (不再三暗刻)', () => {
  const concealed = makeTiles([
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
  ]);
  const winTile = makeTiles([['tiao', 9]])[0];
  const r = calcScore({ concealed, winTile, selfDraw: false });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(names.includes('双暗刻'), `应含双暗刻, 实际: ${names.join('、')}`);
  assert.ok(!names.includes('三暗刻'), `点炮补成的刻子不得计暗刻, 实际: ${names.join('、')}`);
  assert.ok(names.includes('门前清'));
  assert.equal(r.fan, 2, `应为 门前清1 + 双暗刻1 = 2, 实际 ${r.fan}`);
});

test('RULE-02 案例2: 碰 222条 + 点炮 9条 → 碰碰胡 + 双暗刻 (不再三暗刻)', () => {
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['tong', 5],
    ['tong', 5],
    ['tong', 5],
    ['tiao', 9],
    ['tiao', 9],
    ['feng', '東'],
    ['feng', '東'],
  ]);
  const melds = [
    {
      kind: 'pong' as const,
      tiles: makeTiles([
        ['tiao', 2],
        ['tiao', 2],
        ['tiao', 2],
      ]),
      fromSeat: 1,
    },
  ];
  const winTile = makeTiles([['tiao', 9]])[0];
  const r = calcScore({ concealed, melds, winTile, selfDraw: false });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(names.includes('碰碰胡'));
  assert.ok(names.includes('双暗刻'), `应含双暗刻, 实际: ${names.join('、')}`);
  assert.ok(!names.includes('三暗刻'), `点炮补成的刻子不得计暗刻, 实际: ${names.join('、')}`);
  assert.equal(r.fan, 3, `应为 碰碰胡2 + 双暗刻1 = 3, 实际 ${r.fan}`);
});

test('RULE-02 对照: 同牌型自摸仍计三暗刻', () => {
  const hand = makeTiles([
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
    ['tiao', 9],
    ['feng', '東'],
    ['feng', '東'],
  ]);
  const r = calcScore({ concealed: hand, selfDraw: true });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(names.includes('三暗刻'), `自摸三组暗刻应保留, 实际: ${names.join('、')}`);
  assert.ok(!names.includes('双暗刻'), '三暗刻时不再重复计双暗刻');
});

test('RULE-02 对照: 点炮张不组成刻子 (单钓/顺子) 时暗刻计数不变', () => {
  const concealed = makeTiles([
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
    ['tiao', 9],
    ['feng', '東'],
  ]);
  const winTile = makeTiles([['feng', '東']])[0];
  const r = calcScore({ concealed, winTile, selfDraw: false });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(names.includes('三暗刻'), `点炮张仅补将牌时三暗刻应保留, 实际: ${names.join('、')}`);
});

// ============================================================
// RULE-03 — turnDelay 提前出牌 / 认领窗口旧回调并发
// ============================================================

function setupNoClaimDiscard(): Harness {
  const h = createHarness();
  const core = h.core;
  core.phase = PHASE.PLAY;
  core.dealer = 0;
  core.currentTurn = 0;
  core.turnReady = true;
  core.hands[0] = [TILE(1, 'wan', 5)];
  core.handCounts[0] = 1;
  core.hands[1] = [TILE(2, 'tong', 2), TILE(3, 'tiao', 4)];
  core.handCounts[1] = 2;
  core.hands[2] = [TILE(4, 'tiao', 8), TILE(5, 'feng', '北')];
  core.handCounts[2] = 2;
  core.hands[3] = [TILE(6, 'wan', 9), TILE(7, 'feng', '南')];
  core.handCounts[3] = 2;
  const discarded = core.hands[0].pop()!;
  core.handCounts[0] = 0;
  core.performDiscard(0, discarded, false);
  return h;
}

test('RULE-03: turnDelay 内 currentTurn 已指向下家但 turnReady=false — 提前 DISCARD 与自摸/杠均被拒', () => {
  const h = setupNoClaimDiscard();
  const core = h.core;
  assert.equal(core.claim, null, '无认领时应直接推进');
  assert.equal(core.currentTurn, 1);
  assert.equal(core.turnReady, false, '尚未摸牌, turnReady 必须为 false');
  assert.equal(core.hands[1].length, 2);
  assert.equal(core.turnRemainingMs(), null, '等待摸牌窗口无出牌期限');

  const early = takeDiscardTile(core.hands[1], core.hands[1][0].id, core.currentTurn, 1, false, core.turnReady);
  assert.equal(early.ok, false, 'RULE-03: turnDelay 内不得提前出牌');
  assert.equal(early.code, 'not_your_turn');
  assert.equal(core.hands[1].length, 2, '被拒时手牌不得被取走');
  assert.equal(h.ofType('discardBc').length, 1, '只应有庄家那张弃牌的广播');

  const view = {
    phase: core.phase,
    playPhase: PHASE.PLAY,
    gameOver: core.gameOver,
    claimActiveForSeat: false,
    claimOfferActions: [],
    isMyTurn: true,
    mustDiscardOnly: false,
    turnReady: core.turnReady,
    claimWindowOpen: false,
  };
  assert.deepEqual(classifyClaimMsg(view, { action: 'win' }), { kind: 'ignore' }, '未摸牌不得自摸胡');
  assert.deepEqual(
    classifyClaimMsg(view, { action: 'ckong', value: { type: 'wan', value: 5 } }),
    { kind: 'ignore' },
    '未摸牌不得暗杠'
  );
  assert.equal(h.ofType('drawBc').length, 0);

  // 延时到期后正常摸牌并解除门禁
  runNextTimer(h);
  assert.equal(core.currentTurn, 1);
  assert.equal(core.turnReady, true, '摸牌成功后 turnReady=true');
  assert.equal(core.hands[1].length, 3);
  const tc = h.ofType('turnChange').pop()!;
  assert.equal(tc.seat, 1);
  assert.ok(typeof tc.remainingMs === 'number' && (tc.remainingMs as number) > 0, 'TURN_CHANGE 应带 remainingMs');
  const later = takeDiscardTile(core.hands[1], core.hands[1][0].id, core.currentTurn, 1, false, core.turnReady);
  assert.equal(later.ok, true, '摸牌后正常出牌应受理');
  assert.equal(core.hands[1].length, 2);
});

test('RULE-03: 认领窗口开启后旧 advanceTurn 回调失效 — 不摸牌、不广播 TURN_CHANGE、不发 SELF_OPTIONS', () => {
  const h = setupNoClaimDiscard();
  const core = h.core;
  const pending = h.timers.shift();
  assert.ok(pending, '无认领时应排队一个延时摸牌回调');

  // 模拟在延时窗口内出现认领窗口 (给 seat2 两张 wan5 后直接开窗)。
  // 生产入口在 turnReady=false 时已被守卫拦住, 这里验证底层代次 + claim 的双重失效。
  core.hands[2] = [TILE(10, 'wan', 5), TILE(11, 'wan', 5)];
  core.handCounts[2] = 2;
  core.openClaimWindow(TILE(99, 'wan', 5), 0);
  assert.ok(core.claim, '认领窗口应已开启');
  assert.deepEqual(core.claim!.offers[2], ['pong']);
  assert.equal(core.turnReady, false);

  const handBefore = core.hands[1].length;
  const broadcastBefore = h.broadcasts.length;
  const selfOffersBefore = h.selfOffers.length;
  pending!.fn();
  assert.equal(core.hands[1].length, handBefore, '旧回调不得给 seat1 摸牌');
  assert.equal(h.broadcasts.length, broadcastBefore, '旧回调不得广播 TURN_CHANGE / DRAW_BC');
  assert.equal(h.selfOffers.length, selfOffersBefore, '旧回调不得下发 SELF_OPTIONS');
  assert.ok(core.claim, '认领窗口应保持开启');
  assert.equal(h.ofType('drawBc').length, 0);
  assert.ok(h.timers.length >= 1, '认领窗口自己的裁决定时器仍在');
});

// ============================================================
// UI-01/05 — 服务端权威剩余时间字段 (core 出口)
// ============================================================

test('剩余时间: finishDeal 的 PHASE(play)/TURN_CHANGE 带 remainingMs，RECONNECT_STATE 带 turnRemainingMs/selfOptionsRemainingMs', () => {
  const h = createHarness();
  const core = h.core;
  core.dealer = 0;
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
  core.handCounts[0] = 14;
  core.finishDeal([0, 1, 2, 3]);

  const phasePlay = h.ofType('phase').find((m) => m.phase === 'play')!;
  const tc = h.ofType('turnChange').pop()!;
  assert.ok(typeof phasePlay.remainingMs === 'number', 'PHASE(play) 应带 remainingMs');
  assert.ok((phasePlay.remainingMs as number) > 59_000 && (phasePlay.remainingMs as number) <= 60_000);
  assert.ok(typeof tc.remainingMs === 'number', 'TURN_CHANGE 应带 remainingMs');
  assert.ok((tc.remainingMs as number) > 59_000 && (tc.remainingMs as number) <= 60_000);

  const offer = h.selfOffers[h.selfOffers.length - 1];
  assert.ok(offer, '可胡时应下发 SELF_OPTIONS');
  assert.equal(offer.deadline, core.turnDeadline, 'SELF_OPTIONS deadline 应与 turnDeadline 同源');

  const rs0 = core.buildReconnectState(0);
  assert.equal(typeof rs0.turnRemainingMs, 'number', ' RECONNECT_STATE 应带 turnRemainingMs');
  assert.ok((rs0.turnRemainingMs as number) > 59_000 && (rs0.turnRemainingMs as number) <= 60_000);
  assert.equal(rs0.selfOptionsRemainingMs, rs0.turnRemainingMs, '自摸选项剩余时间与出牌期限同源');
  const rs1 = core.buildReconnectState(1);
  assert.equal(rs1.isMyTurn, false);
  assert.equal(rs1.turnRemainingMs, null, '非当前行动者 turnRemainingMs 为 null');
  assert.equal(rs1.selfOptionsRemainingMs, null);
});

test('剩余时间: 认领窗口 RECONNECT_STATE 的 claimOffer.remainingMs，turnRemainingMs 置 null', () => {
  const h = createHarness();
  const core = h.core;
  // harness 的 claimWindow 默认 0 (只为单测提速); 临时改成 5000 以得到有意义的 remainingMs
  const timing = (core as unknown as { host: { timing: { claimWindow: number } } }).host.timing;
  const oldClaimWindow = timing.claimWindow;
  timing.claimWindow = 5000;
  try {
    core.phase = PHASE.PLAY;
    core.dealer = 0;
    core.currentTurn = 3;
    core.turnReady = true;
    core.hands[3] = [TILE(1, 'wan', 5)];
    core.handCounts[3] = 1;
    core.hands[0] = [TILE(2, 'wan', 5), TILE(3, 'wan', 5)];
    core.handCounts[0] = 2;
    core.performDiscard(3, core.hands[3][0], false);
    assert.ok(core.claim, '应开认领窗口');

    const rs0 = core.buildReconnectState(0);
    const co = rs0.claimOffer as { deadline: number; remainingMs: number } | null;
    assert.ok(co, '应下发给可认领者的 claimOffer');
    assert.ok(co!.remainingMs > 4000 && co!.remainingMs <= 5000, `claimOffer.remainingMs=${co!.remainingMs}`);
    assert.ok(co!.deadline > Date.now(), '旧 deadline 字段仍保留');
    assert.equal(rs0.turnRemainingMs, null, '认领窗口内没有出牌 action timer');
    assert.equal(rs0.selfOptionsRemainingMs, null);
    assert.equal(rs0.selfOptions, null);
    const rs1 = core.buildReconnectState(1);
    assert.equal(rs1.claimOffer, null, '未被邀请者无 claimOffer');
  } finally {
    timing.claimWindow = oldClaimWindow;
  }
});

test('剩余时间: advanceTurn 等待摸牌窗口的 RECONNECT_STATE turnRemainingMs/selfOptions 为 null', () => {
  const h = setupNoClaimDiscard();
  const core = h.core;
  const rs1 = core.buildReconnectState(1);
  assert.equal(rs1.currentTurn, 1);
  assert.equal(rs1.turnRemainingMs, null, '尚未摸牌时没有出牌期限');
  assert.equal(rs1.selfOptionsRemainingMs, null);
  assert.equal(rs1.selfOptions, null, '尚未摸牌不得给出自摸选项');
  assert.equal(rs1.turnReady, undefined, 'RECONNECT_STATE 不新增 turnReady 字段 (客户端按 isMyTurn/选项判断)');
});

test('RULE-02 集成: GameCore 点炮胡 (winTile 补成刻子) 的 WIN_BC 番型不含三暗刻', () => {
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
  const tile = core.hands[0].pop()!;
  core.handCounts[0] = 0;
  core.performDiscard(0, tile, false);
  assert.ok(core.claim, '点炮应开认领窗口');
  assert.ok(core.claim!.offers[1].includes('win'), 'seat1 应可点炮胡');
  core.claim!.responses[1] = { action: 'win' };
  core.resolveClaims();
  const win = h.ofType('winBc').at(-1) as { score?: { breakdown: Array<{ name: string }> } } | undefined;
  assert.ok(win && win.score, '应有 WIN_BC 与 score');
  const names = win!.score!.breakdown.map((b) => b.name);
  assert.ok(names.includes('双暗刻'), `实际: ${names.join('、')}`);
  assert.ok(!names.includes('三暗刻'), `点炮张补成的刻子不得计入三暗刻: ${names.join('、')}`);
});

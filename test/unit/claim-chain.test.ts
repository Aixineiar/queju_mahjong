// ============================================================
// test/claim-chain.test.ts — "碰 → 打 → 明杠 → 自摸" 链式回归
// ------------------------------------------------------------
// mustDiscardOnly 是"碰后只能出牌"的临时闸门, 必须在本回合结束/杠补牌后复位。
// 若明杠后仍为 true, classifyClaimMsg 会把该家的自摸胡/暗杠静默降级为 ignore
// —— 杠上开花整条规则链失效, 而客户端仍然显示可用按钮。
//
// 本用例不走网络: 直接驱动 GameCore + classifyClaimMsg, 断言语义裁决。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, setBackTile, TILE } from '../harness/core-harness.ts';
import { classifyClaimMsg } from '../../lib/claim-flow.ts';
import { canWin } from '../../lib/mahjong.ts';
import { PHASE } from '../../public/proto/protocol.mjs';

test('碰→打→他家明杠→自摸: mustDiscardOnly 复位且自摸被受理', () => {
  const h = createHarness();
  const core = h.core;
  core.phase = PHASE.PLAY;

  // seat3 打出 wan5, seat0 手里两张 wan5 → 可碰
  core.hands[3] = [TILE(1, 'wan', 5)];
  core.handCounts[3] = 1;
  core.hands[0] = [TILE(2, 'wan', 5), TILE(3, 'wan', 5), TILE(4, 'tong', 3)];
  core.handCounts[0] = 3;
  // seat1 持有三张 tong3 (将用于明杠) + 成胡底牌
  core.hands[1] = [
    TILE(11, 'tong', 3),
    TILE(12, 'tong', 3),
    TILE(13, 'tong', 3),
    TILE(14, 'wan', 1),
    TILE(15, 'wan', 2),
    TILE(16, 'wan', 3),
    TILE(17, 'wan', 4),
    TILE(18, 'wan', 5),
    TILE(19, 'wan', 6),
    TILE(20, 'tong', 7),
    TILE(21, 'tong', 8),
    TILE(22, 'tong', 9),
    TILE(23, 'feng', '白'),
  ];
  core.handCounts[1] = 13;
  core.dealer = 3;
  core.currentTurn = 3;

  // seat3 出牌 (协议层已把牌从手牌取出) → 认领窗口
  const discarded = core.hands[3].pop()!;
  core.handCounts[3] = 0;
  core.performDiscard(3, discarded, false);
  assert.ok(core.claim, '应开认领窗口');
  assert.deepEqual(core.claim!.offers[0], ['pong'], 'seat0 应只能碰');

  // seat0 碰
  core.claim!.responses[0] = { action: 'pong' };
  core.resolveClaims();
  assert.equal(core.melds[0].length, 1);
  assert.equal(core.melds[0][0].kind, 'pong');
  assert.equal(core.currentTurn, 0);
  assert.equal(core.mustDiscardOnly, true, '碰后必须先出牌');

  // seat0 打出 tong3 → seat1 明杠
  const tong3 = core.hands[0].find((t) => t.type === 'tong' && t.value === 3)!;
  core.takeFromHand(0, (t) => t.id === tong3.id, 1);
  core.performDiscard(0, tong3, false);
  assert.ok(core.claim, '缸牌应开认领窗口');
  assert.ok(core.claim!.offers[1].includes('kong'), 'seat1 应可明杠');

  // 杠后补牌: 牌墙末尾预置成胡所需的第四张白板
  setBackTile(core, TILE(24, 'feng', '白'));
  core.claim!.responses[1] = { action: 'kong' };
  core.resolveClaims();

  assert.equal(core.melds[1].length, 1, 'seat1 应多一个杠副露');
  assert.equal(core.melds[1][0].kind, 'kong');
  assert.equal(core.melds[1][0].tiles.length, 4);
  assert.equal(core.currentTurn, 1, '明杠后轮到该家补牌');
  assert.equal(core.hands[1].length, 11, '碰杠后手牌应为 10 张 + 补 1 张');
  assert.equal(core.mustDiscardOnly, false, '明杠补牌后必须解除"只打不摸"闸门');
  // 被明杠认领的弃牌必须从服务端弃牌堆移除, 否则重连后同一张牌会同时出现在
  // 弃牌区与副露区 ("幽灵牌"), 弃牌落点 idx 也会因此错位。
  assert.equal(core.discards[0].length, 0, '弃牌堆不得保留已被明杠的牌');
  assert.equal(core.lastDiscard, null, 'lastDiscard 不得再指向被明杠的牌');
  const reconnect = core.buildReconnectState(1);
  assert.deepEqual(
    (reconnect.discards as Array<Array<{ id: number }>>).map((arr) => arr.length),
    [0, 0, 0, 0],
    '重连状态包的弃牌区不应包含被认领的牌'
  );

  // 自摸被受理: classifyClaimMsg 不再因 mustDiscardOnly 降级为 ignore
  const disposition = classifyClaimMsg(
    {
      phase: core.phase,
      playPhase: PHASE.PLAY,
      gameOver: core.gameOver,
      claimActiveForSeat: false,
      claimOfferActions: [],
      isMyTurn: core.currentTurn === 1,
      mustDiscardOnly: core.mustDiscardOnly,
      claimWindowOpen: core.claim !== null,
    },
    { action: 'win' }
  );
  assert.deepEqual(disposition, { kind: 'self-win' }, '杠上开花必须被受理');

  // 手牌确实可胡, doWin 可正常结算
  assert.equal(canWin(core.hands[1], core.melds[1].length), true, '杠后补牌应成胡');
  core.doWin(1, null, -1, true, { isAfterKong: core.kongDrawSeat === 1 });
  assert.equal(core.gameOver, true);
  const winBc = h.ofType('winBc')[0];
  assert.equal(winBc.seat, 1);
  assert.equal(winBc.selfDraw, true);
  assert.equal(winBc.isAfterKong ?? undefined, undefined, 'WIN_BC 不直接携带 isAfterKong (番型明细体现)');
  // 胡牌后必须补发 PHASE=waiting (且顺序在 WIN_BC 之后): 客户端顶栏据此显示"等待"、
  // 隐藏出牌行; 若先发 PHASE 会先切阶段再收到结算, UI 状态互相覆盖。
  const winIdx = h.broadcasts.indexOf(winBc);
  const phaseIdx = h.broadcasts.findIndex((m) => m.type === 'phase' && m.phase === 'waiting');
  assert.ok(phaseIdx > winIdx, 'PHASE(waiting) 必须排在 WIN_BC 之后');
});

test('碰后: 被认领的弃牌从 discards 与 lastDiscard 移除', () => {
  const h = createHarness();
  const core = h.core;
  core.phase = PHASE.PLAY;
  core.hands[3] = [TILE(1, 'wan', 5)];
  core.handCounts[3] = 1;
  core.hands[0] = [TILE(2, 'wan', 5), TILE(3, 'wan', 5)];
  core.handCounts[0] = 2;
  core.dealer = 3;
  core.currentTurn = 3;

  const discarded = core.hands[3].pop()!;
  core.handCounts[3] = 0;
  core.performDiscard(3, discarded, false);
  assert.equal(core.discards[3].length, 1, '出牌应先进入弃牌堆');
  assert.equal(core.lastDiscard?.tile.id, discarded.id);

  core.claim!.responses[0] = { action: 'pong' };
  core.resolveClaims();

  assert.equal(core.discards[3].length, 0, '弃牌堆不得保留已被碰走的牌');
  assert.equal(core.lastDiscard, null, 'lastDiscard 不得再指向被碰走的牌');
  const st = core.buildReconnectState(0);
  assert.deepEqual(st.discards, [[], [], [], []]);
  assert.equal(st.lastDiscardId, null);
});

test('自摸选项带 deadline (与出牌超时同源, 客户端据此显示倒计时)', () => {
  const h = createHarness();
  const core = h.core;
  h.occupied = [true, false, false, false];
  // 可胡手牌: 4 面子 + 1 对
  core.hands[0] = [
    TILE(1, 'wan', 1),
    TILE(2, 'wan', 2),
    TILE(3, 'wan', 3),
    TILE(4, 'wan', 4),
    TILE(5, 'wan', 5),
    TILE(6, 'wan', 6),
    TILE(7, 'wan', 7),
    TILE(8, 'wan', 8),
    TILE(9, 'wan', 9),
    TILE(10, 'tong', 1),
    TILE(11, 'tong', 2),
    TILE(12, 'tong', 3),
    TILE(13, 'feng', '白'),
    TILE(14, 'feng', '白'),
  ];
  core.handCounts[0] = 14;
  const before = Date.now();
  core.sendSelfOptions(0);
  const offer = h.selfOffers[h.selfOffers.length - 1];
  assert.ok(offer, '可胡时应下发自摸选项');
  assert.equal(offer.opts.canWin, true);
  assert.ok(offer.deadline >= before + 59_000, 'deadline 应是 turnTimeout 之后的绝对时间戳');
  assert.ok(offer.deadline <= Date.now() + 60_000);
});

test('碰后未出牌时, 自摸胡/暗杠仍被闸门拦下', () => {
  const h = createHarness();
  const core = h.core;
  core.phase = PHASE.PLAY;
  core.mustDiscardOnly = true;
  const disposition = classifyClaimMsg(
    {
      phase: core.phase,
      playPhase: PHASE.PLAY,
      gameOver: false,
      claimActiveForSeat: false,
      claimOfferActions: [],
      isMyTurn: true,
      mustDiscardOnly: true,
      claimWindowOpen: false,
    },
    { action: 'win' }
  );
  assert.deepEqual(disposition, { kind: 'ignore' }, '碰后未出牌不得自摸');
});

test('暗杠成功后 mustDiscardOnly 同样复位 (杠后补牌是正常自摸回合)', () => {
  const h = createHarness();
  const core = h.core;
  core.phase = PHASE.PLAY;
  core.mustDiscardOnly = true;
  core.hands[0] = [TILE(1, 'wan', 5), TILE(2, 'wan', 5), TILE(3, 'wan', 5), TILE(4, 'wan', 5)];
  core.handCounts[0] = 4;
  setBackTile(core, TILE(50, 'tong', 1));

  assert.equal(core.doKong(0, 'ckong', TILE(99, 'wan', 5)), true);
  assert.equal(core.mustDiscardOnly, false);
});

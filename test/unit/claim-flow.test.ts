// ============================================================
// test/claim-flow.test.ts — CLAIM/DISCARD 统一守卫 + 暗杠门前清回归
// ------------------------------------------------------------
// 覆盖:
//   1. classifyClaimMsg: 认领窗口分支 / 自摸分支 / 门禁 / value 形状校验 (P3-#1)
//   2. takeDiscardTile: 回合归属 / 认领窗口 / 牌归属守卫
//   3. 暗杠不破门前清/不求人 (P2-#1 国标对齐回归)
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyClaimMsg, takeDiscardTile, type ClaimCoreView } from '../../lib/claim-flow.ts';
import { calcScore, makeTiles, type Tile } from '../../lib/mahjong.ts';

const baseView = (): ClaimCoreView => ({
  phase: 'play',
  playPhase: 'play',
  gameOver: false,
  claimActiveForSeat: false,
  claimOfferActions: [],
  isMyTurn: true,
  mustDiscardOnly: false,
  claimWindowOpen: false,
});

// ---------------- classifyClaimMsg ----------------

test('classify: 认领窗口 — 提供的动作写入 responses', () => {
  const v: ClaimCoreView = { ...baseView(), claimActiveForSeat: true, claimOfferActions: ['pong', 'kong'] };
  const d = classifyClaimMsg(v, { action: 'pong' });
  assert.equal(d.kind, 'respond');
  if (d.kind === 'respond') assert.equal(d.response.action, 'pong');
});

test('classify: 认领窗口 — pass', () => {
  const v: ClaimCoreView = { ...baseView(), claimActiveForSeat: true, claimOfferActions: ['pong'] };
  const d = classifyClaimMsg(v, { action: 'pass' });
  assert.equal(d.kind, 'respond');
  if (d.kind === 'respond') assert.equal(d.response.action, 'pass');
});

test('classify: 认领窗口 — 未提供的动作静默忽略', () => {
  const v: ClaimCoreView = { ...baseView(), claimActiveForSeat: true, claimOfferActions: ['pong'] };
  assert.equal(classifyClaimMsg(v, { action: 'kong' }).kind, 'ignore');
});

test('classify: 认领窗口 — ckong/addKong 不属于窗口动作 (走 B 分支语义)', () => {
  const v: ClaimCoreView = { ...baseView(), claimActiveForSeat: true, claimOfferActions: ['pong'] };
  assert.equal(classifyClaimMsg(v, { action: 'ckong', value: { type: 'wan', value: 1 } }).kind, 'ignore');
});

test('classify: 认领窗口 — value 形状合法才记录 (server 单机漂移点回归)', () => {
  const v: ClaimCoreView = { ...baseView(), claimActiveForSeat: true, claimOfferActions: ['pong'] };
  const d1 = classifyClaimMsg(v, { action: 'pong', value: { type: 'wan', value: 5 } });
  if (d1.kind === 'respond') assert.deepEqual(d1.response.value, { type: 'wan', value: 5 });
  const d2 = classifyClaimMsg(v, { action: 'pong', value: 'junk' });
  if (d2.kind === 'respond') assert.equal(d2.response.value, undefined);
});

test('classify: 自摸胡 — 轮到自己且无窗口', () => {
  assert.equal(classifyClaimMsg(baseView(), { action: 'win' }).kind, 'self-win');
});

test('classify: 自摸胡 — 碰后必须先出牌 (mustDiscardOnly 拦截)', () => {
  const v: ClaimCoreView = { ...baseView(), mustDiscardOnly: true };
  assert.equal(classifyClaimMsg(v, { action: 'win' }).kind, 'ignore');
});

test('classify: 自摸操作 — 抢杠窗口开启期间 (claimWindowOpen) 拦截', () => {
  const v: ClaimCoreView = { ...baseView(), claimWindowOpen: true };
  assert.equal(classifyClaimMsg(v, { action: 'win' }).kind, 'ignore');
  assert.equal(classifyClaimMsg(v, { action: 'ckong', value: { type: 'wan', value: 1 } }).kind, 'ignore');
});

test('classify: 暗杠/续杠 — value 缺失或畸形回明确错误 (P3-#1)', () => {
  assert.equal(classifyClaimMsg(baseView(), { action: 'ckong' }).kind, 'error');
  assert.equal(classifyClaimMsg(baseView(), { action: 'addKong', value: 42 }).kind, 'error');
  const d = classifyClaimMsg(baseView(), { action: 'ckong', value: { type: 'tong', value: 3 } });
  assert.equal(d.kind, 'self-kong');
  if (d.kind === 'self-kong') assert.equal(d.kongKind, 'ckong');
});

test('classify: 门禁 — 非出牌阶段/已结束/非自己回合 静默忽略', () => {
  assert.equal(classifyClaimMsg({ ...baseView(), phase: 'deal' }, { action: 'win' }).kind, 'ignore');
  assert.equal(classifyClaimMsg({ ...baseView(), gameOver: true }, { action: 'win' }).kind, 'ignore');
  assert.equal(classifyClaimMsg({ ...baseView(), isMyTurn: false }, { action: 'win' }).kind, 'ignore');
});

// ---------------- takeDiscardTile ----------------

const hand13 = (): Tile[] =>
  makeTiles([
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

test('takeDiscardTile: 合法出牌 — 原地移除并返回该牌', () => {
  const hand = hand13();
  const id = hand[0].id!;
  const r = takeDiscardTile(hand, id, 0, 0, false);
  assert.ok(r.ok && r.tile);
  assert.equal(hand.length, 12);
  assert.ok(!hand.some((t) => t.id === id));
});

test('takeDiscardTile: 非自己回合拒绝', () => {
  const hand = hand13();
  const r = takeDiscardTile(hand, hand[0].id!, 1, 0, false);
  assert.equal(r.ok, false);
  assert.equal(hand.length, 13, '拒绝时手牌不被修改');
});

test('takeDiscardTile: 认领窗口期间拒绝', () => {
  const hand = hand13();
  const r = takeDiscardTile(hand, hand[0].id!, 0, 0, true);
  assert.equal(r.ok, false);
});

test('takeDiscardTile: 牌不在手中拒绝', () => {
  const hand = hand13();
  const r = takeDiscardTile(hand, 99999, 0, 0, false);
  assert.equal(r.ok, false);
  assert.equal(r.reason, '你没有这张牌');
});

test('takeDiscardTile: tileId 非数字拒绝 (手造客户端防护)', () => {
  const hand = hand13();
  const r = takeDiscardTile(hand, 'abc' as unknown as number, 0, 0, false);
  assert.equal(r.ok, false);
});

// ---------------- 暗杠不破门前清/不求人 (P2-#1) ----------------

test('番型回归: 暗杠后点炮仍计门前清 (国标: 暗杠不破门前清)', () => {
  // 暗手 10 张 (4 副露时胡牌 10 张): 3 组刻子 + 单钓, 外加 1 组暗杠副露
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['tong', 2],
    ['tong', 2],
    ['tong', 2],
    ['tiao', 3],
    ['tiao', 3],
    ['tiao', 3],
    ['wan', 5],
  ]);
  const melds = [
    {
      kind: 'ckong' as const,
      tiles: makeTiles([
        ['feng', '白'],
        ['feng', '白'],
        ['feng', '白'],
        ['feng', '白'],
      ]),
      fromSeat: 0,
    },
  ];
  const winTile: Tile = { id: 99, type: 'wan', value: 5 };
  const r = calcScore({ concealed, melds, winTile, selfDraw: false, lacksOneSuitBonus: true });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(names.includes('门前清'), `暗杠后点炮应计门前清, 实际: ${names.join('、')}`);
});

test('番型回归: 暗杠 + 自摸 仍计不求人', () => {
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['tong', 2],
    ['tong', 2],
    ['tong', 2],
    ['tiao', 3],
    ['tiao', 3],
    ['tiao', 3],
    ['wan', 5],
    ['wan', 5],
  ]);
  const melds = [
    {
      kind: 'ckong' as const,
      tiles: makeTiles([
        ['feng', '白'],
        ['feng', '白'],
        ['feng', '白'],
        ['feng', '白'],
      ]),
      fromSeat: 0,
    },
  ];
  const r = calcScore({ concealed, melds, winTile: undefined, selfDraw: true, lacksOneSuitBonus: true });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(names.includes('不求人'), `暗杠后自摸应计不求人, 实际: ${names.join('、')}`);
});

test('番型回归: 明杠仍破门前清/不求人 (行为不回退)', () => {
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['tong', 2],
    ['tong', 2],
    ['tong', 2],
    ['tiao', 3],
    ['tiao', 3],
    ['tiao', 3],
    ['wan', 5],
  ]);
  const melds = [
    {
      kind: 'kong' as const,
      tiles: makeTiles([
        ['feng', '白'],
        ['feng', '白'],
        ['feng', '白'],
        ['feng', '白'],
      ]),
      fromSeat: 1,
    },
  ];
  const winTile: Tile = { id: 99, type: 'wan', value: 5 };
  const r = calcScore({ concealed, melds, winTile, selfDraw: false, lacksOneSuitBonus: true });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(!names.includes('门前清'), '明杠必须破门前清');
});

test('番型回归: 零副露点炮仍计门前清 (原行为保持)', () => {
  const concealed = makeTiles([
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
  ]);
  const winTile: Tile = { id: 99, type: 'wan', value: 5 };
  const r = calcScore({ concealed, melds: [], winTile, selfDraw: false, lacksOneSuitBonus: true });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(names.includes('门前清'));
});

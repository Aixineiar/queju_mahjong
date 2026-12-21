// ============================================================
// test/visible-stats.test.ts — 记牌器只统计可见信息
// ------------------------------------------------------------
// 统计口径必须严格限制在: 自己手牌 + 全部弃牌 + 全部副露。
// 对家手牌 (handState.oppHands, 单机模式下的暗手) 一旦被计入就是作弊,
// 这里显式放一张对家牌进去断言它不出现。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handState } from '../../public/src/state/hand-state.ts';
import { collectVisibleStats } from '../../public/src/core/visible-stats.ts';

function reset() {
  handState.myHand = [];
  handState.discardTiles = [];
  handState.oppHands = { 0: [], 1: [], 2: [], 3: [] };
  handState.meldGroups = { 0: [], 1: [], 2: [], 3: [] };
}

const tile = (type: string, value: number | string) => ({ type, value }) as never;

test('visible-stats: 空场全部为 0', () => {
  reset();
  const { seen, totalSeen } = collectVisibleStats();
  assert.deepEqual(seen, {});
  assert.equal(totalSeen, 0);
});

test('visible-stats: 自己手牌计入', () => {
  reset();
  handState.myHand = [tile('wan', 1), tile('wan', 1), tile('feng', '白')];
  const { seen } = collectVisibleStats();
  assert.equal(seen['wan|1'], 2);
  assert.equal(seen['feng|白'], 1);
});

test('visible-stats: 弃牌 (四家) 计入', () => {
  reset();
  handState.discardTiles = [
    { id: 1, obj: tile('tong', 5), bySeat: 0 },
    { id: 2, obj: tile('tong', 5), bySeat: 2 },
    { id: 3, obj: tile('tiao', 9), bySeat: 3 },
  ];
  const { seen, totalSeen } = collectVisibleStats();
  assert.equal(seen['tong|5'], 2);
  assert.equal(seen['tiao|9'], 1);
  assert.equal(totalSeen, 3);
});

test('visible-stats: 副露 (四家) 计入, 含杠的 4 张', () => {
  reset();
  handState.meldGroups[0] = [
    { meldIdx: 0, slot: 0, kind: 'pong', objs: [tile('wan', 3), tile('wan', 3), tile('wan', 3)] },
  ];
  handState.meldGroups[2] = [{ meldIdx: 0, slot: 0, kind: 'kong', objs: [tile('tong', 7)] } as never];
  const { seen } = collectVisibleStats();
  assert.equal(seen['wan|3'], 3);
  assert.equal(seen['tong|7'], 1);
});

test('visible-stats: 对家暗手绝不计入 (不泄露暗牌)', () => {
  reset();
  handState.oppHands[1] = [tile('tiao', 1), tile('tiao', 1), tile('tiao', 6)];
  const { seen, totalSeen } = collectVisibleStats();
  assert.equal(seen['tiao|1'], undefined, '对家手牌不得计入记牌器');
  assert.equal(seen['tiao|6'], undefined);
  assert.equal(totalSeen, 0);
});

test('visible-stats: 牌背 (type=back) 不计入', () => {
  reset();
  handState.myHand = [{ type: 'back', value: 0 } as never];
  handState.discardTiles = [{ id: 9, obj: { type: 'back', value: 0 } as never, bySeat: 1 }];
  assert.equal(collectVisibleStats().totalSeen, 0);
});

test('visible-stats: 同一张牌在手牌 + 弃牌 + 副露时累加计数', () => {
  reset();
  handState.myHand = [tile('tong', 2)];
  handState.discardTiles = [{ id: 1, obj: tile('tong', 2), bySeat: 3 }];
  handState.meldGroups[1] = [{ meldIdx: 0, slot: 0, kind: 'pong', objs: [tile('tong', 2), tile('tong', 2)] } as never];
  assert.equal(collectVisibleStats().seen['tong|2'], 4);
});

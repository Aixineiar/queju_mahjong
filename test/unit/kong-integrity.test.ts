// ============================================================
// test/kong-integrity.test.ts — 杠操作的状态完整性
// ------------------------------------------------------------
// doKong 的失败路径绝不能改动权威手牌: 一条畸形的 CLAIM 消息
// (牌数不足 / 没有对应碰) 若先取牌再校验, 会把该家手牌静默削掉 1~3 张,
// 该家此后无法胡牌且客户端毫无提示。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, setBackTile, TILE } from '../harness/core-harness.ts';

test('ckong: 1/2/3 张同牌 → false, 手牌/张数/副露均不变', () => {
  for (const n of [1, 2, 3]) {
    const h = createHarness();
    const core = h.core;
    core.hands[0] = [TILE(1, 'wan', 5), TILE(2, 'wan', 5), TILE(3, 'wan', 5)].slice(0, n);
    core.handCounts[0] = n;
    const before = JSON.stringify(core.hands[0]);
    const meldsBefore = core.melds[0].length;

    const ok = core.doKong(0, 'ckong', TILE(99, 'wan', 5));

    assert.equal(ok, false, `${n} 张同牌不足以暗杠`);
    assert.equal(JSON.stringify(core.hands[0]), before, `${n} 张场景手牌不得被取走`);
    assert.deepEqual(core.handCounts, [n, 0, 0, 0], `${n} 张场景 handCounts 不得变化`);
    assert.equal(core.melds[0].length, meldsBefore, '不得新增副露');
    // 失败路径不得进入补牌/广播
    assert.equal(h.ofType('meldBc').length, 0);
    assert.equal(h.selfOffers.length, 0);
  }
});

test('ckong: 手里完全没有该牌 → false 且状态不变', () => {
  const h = createHarness();
  const core = h.core;
  core.hands[0] = [TILE(1, 'tong', 2), TILE(2, 'tong', 3)];
  core.handCounts[0] = 2;
  const before = JSON.stringify(core.hands[0]);
  assert.equal(core.doKong(0, 'ckong', TILE(99, 'wan', 5)), false);
  assert.equal(JSON.stringify(core.hands[0]), before);
  assert.deepEqual(core.handCounts, [2, 0, 0, 0]);
});

test('addKong: 无对应碰 → false, 手牌/张数/副露均不变', () => {
  const h = createHarness();
  const core = h.core;
  core.hands[0] = [TILE(1, 'wan', 5), TILE(2, 'wan', 6)];
  core.handCounts[0] = 2;
  const before = JSON.stringify(core.hands[0]);

  const ok = core.doKong(0, 'addKong', TILE(99, 'wan', 5));

  assert.equal(ok, false, '没有对应碰不得续杠');
  assert.equal(JSON.stringify(core.hands[0]), before, '失败路径不得先取走那张手牌');
  assert.deepEqual(core.handCounts, [2, 0, 0, 0]);
  assert.equal(core.melds[0].length, 0);
});

test('addKong: 有碰但手里没有该牌 → false, 副露保持碰 (3 张)', () => {
  const h = createHarness();
  const core = h.core;
  core.melds[0] = [{ kind: 'pong', tiles: [TILE(11, 'wan', 5), TILE(12, 'wan', 5), TILE(13, 'wan', 5)], fromSeat: 1 }];
  core.hands[0] = [TILE(1, 'tong', 1), TILE(2, 'tong', 2)];
  core.handCounts[0] = 2;
  const before = JSON.stringify(core.hands[0]);

  const ok = core.doKong(0, 'addKong', TILE(99, 'wan', 5));

  assert.equal(ok, false);
  assert.equal(JSON.stringify(core.hands[0]), before);
  assert.equal(core.melds[0][0].kind, 'pong', '失败时不得把碰升级为杠');
  assert.equal(core.melds[0][0].tiles.length, 3, '失败时不得往副露里塞牌');
});

test('ckong: 合法 4 张 → 成功, 副露 4 张 + 杠后补牌 1 张', () => {
  const h = createHarness();
  const core = h.core;
  core.hands[0] = [TILE(1, 'wan', 5), TILE(2, 'wan', 5), TILE(3, 'wan', 5), TILE(4, 'wan', 5)];
  core.handCounts[0] = 4;
  setBackTile(core, TILE(200, 'feng', '白'));

  const ok = core.doKong(0, 'ckong', TILE(99, 'wan', 5));

  assert.equal(ok, true);
  assert.equal(core.melds[0].length, 1);
  assert.equal(core.melds[0][0].kind, 'ckong');
  assert.deepEqual(
    core.melds[0][0].tiles.map((t) => t.value),
    [5, 5, 5, 5]
  );
  assert.equal(core.handCounts[0], 1, '杠后应从牌尾补 1 张');
  assert.equal(core.hands[0].length, 1);
  assert.equal(core.hands[0][0].id, 200, '补到的应是牌墙末尾那张');
  // R-02: 暗杠广播按接收者分两版 —— 牌主收真实牌面, 非牌主只收背面。
  const meldMsgs = h.ofType('meldBc');
  assert.equal(meldMsgs.length, 2, '应下发牌主/非牌主两版广播');
  const ownerView = meldMsgs.find((m) =>
    (m.tiles as Array<{ id: number; isBack?: boolean }>).some((t) => typeof t.id === 'number')
  );
  const otherView = meldMsgs.find((m) =>
    (m.tiles as Array<{ id?: number; isBack: boolean }>).every((t) => t.isBack === true)
  );
  assert.ok(ownerView, '牌主视图应携带真实暗杠牌面');
  assert.ok(otherView, '非牌主视图应只携带背面标记, 不带牌值');
});

test('ckong: 5 张同牌 (理论不可达) → false 且手牌原样保留', () => {
  // 合法暗杠要求"恰好 4 张"。5 张属于不可能由正常发牌产生的脏状态,
  // 此时任何取牌都会让脏状态更难复原, 因此同样走失败路径。
  const h = createHarness();
  const core = h.core;
  core.hands[0] = [TILE(1, 'wan', 5), TILE(2, 'wan', 5), TILE(3, 'wan', 5), TILE(4, 'wan', 5), TILE(5, 'wan', 5)];
  core.handCounts[0] = 5;
  setBackTile(core, TILE(201, 'tong', 1));
  const before = JSON.stringify(core.hands[0]);

  assert.equal(core.doKong(0, 'ckong', TILE(99, 'wan', 5)), false);
  assert.equal(JSON.stringify(core.hands[0]), before);
  assert.deepEqual(core.handCounts, [5, 0, 0, 0]);
  assert.equal(core.melds[0].length, 0);
});

test('addKong: 合法续杠 → 碰升级为 4 张杠, 手牌 -1 后再补 1 张', () => {
  const h = createHarness();
  const core = h.core;
  core.melds[0] = [{ kind: 'pong', tiles: [TILE(11, 'wan', 5), TILE(12, 'wan', 5), TILE(13, 'wan', 5)], fromSeat: 1 }];
  core.hands[0] = [TILE(1, 'wan', 5), TILE(2, 'tong', 3)];
  core.handCounts[0] = 2;
  setBackTile(core, TILE(202, 'tong', 4));

  const ok = core.doKong(0, 'addKong', TILE(99, 'wan', 5));

  assert.equal(ok, true);
  assert.equal(core.melds[0][0].kind, 'kong');
  assert.equal(core.melds[0][0].tiles.length, 4);
  assert.equal(core.handCounts[0], 2, '手牌去掉 1 张续杠牌, 再补 1 张');
  assert.ok(
    core.hands[0].some((t) => t.id === 202),
    '续杠后应从牌尾补牌'
  );
  const meldMsg = h.ofType('meldBc')[0];
  assert.equal(meldMsg.upgrade, true, '续杠广播应带 upgrade 标记');
});

test('doKong: 未知 kind → false 且状态不变', () => {
  const h = createHarness();
  const core = h.core;
  core.hands[0] = [TILE(1, 'wan', 5)];
  assert.equal(core.doKong(0, 'pong', TILE(1, 'wan', 5)), false);
  assert.equal(core.hands[0].length, 1);
});

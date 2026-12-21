// ============================================================
// test/regression.test.ts — 牌墙游标与番型判定回归
// ============================================================
// 覆盖两类容易回归的问题:
//   1. 牌墙头尾游标交叉: 杠后从牌墙尾摸牌, 头尾游标相遇后必须判流局,
//      不能发出已被取走的重复牌
//   2. 番型判定必须基于真实牌型拆分: 听牌型番 (边张/坎张/单钓将)
//      只在胡牌张确实承担该角色时才计番
// 运行: node --test test/regression.test.ts
// ------------------------------------------------------------
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcScore, makeTiles, type Tile } from '../../lib/mahjong.ts';
import * as server from '../../server.ts';

// ------------------------------------------------------------
// 牌墙游标交叉 (严重缺陷回归)
// ------------------------------------------------------------

test('牌墙: 杠后摸牌不发出重复牌, 头尾相遇即流局', () => {
  server.resetRoundState();
  const drawn = new Set<number>();
  // 发牌 53 张 (全部从头部)
  for (let i = 0; i < 53; i++) {
    const t = server.drawForSeat(0, false);
    assert.ok(t, '发牌阶段不应耗尽');
    const id0 = t.id!;
    assert.ok(!drawn.has(id0), `重复发牌: tile id=${id0}`);
    drawn.add(id0);
  }
  // 杠后补牌 1 次 (从尾部)
  const back1 = server.drawForSeat(0, true);
  assert.ok(back1, '杠后应能摸牌');
  const backId = back1.id!;
  assert.ok(!drawn.has(backId), '杠后摸到重复牌');
  drawn.add(backId);
  // 继续从头摸直到流局: 总摸牌数必须恰好 136, 不得出现重复
  let total = drawn.size;
  for (;;) {
    const t = server.drawForSeat(0, false);
    if (!t) break; // 流局
    const id1 = t.id!;
    assert.ok(!drawn.has(id1), `流局前发出重复牌: tile id=${id1}`);
    drawn.add(id1);
    total++;
  }
  assert.equal(drawn.size, 136, '恰好发出 136 张不重复的牌');
});

test('牌墙: 多次杠后摸牌仍不重复', () => {
  server.resetRoundState();
  const drawn = new Set<number>();
  const check = (tile: Tile | null) => {
    assert.ok(tile, '不应提前耗尽');
    const id = tile.id!;
    assert.ok(!drawn.has(id), `重复牌: id=${id}`);
    drawn.add(id);
  };
  for (let i = 0; i < 53; i++) check(server.drawForSeat(0, false)); // 发牌
  for (let k = 0; k < 4; k++) check(server.drawForSeat(0, true)); // 4 次杠后摸牌
  for (;;) {
    const t = server.drawForSeat(0, false);
    if (!t) break;
    check(t);
  }
  assert.equal(drawn.size, 136);
});

// ------------------------------------------------------------
// 听牌型番必须基于真实拆分 (误判回归)
// ------------------------------------------------------------

test('番型: 两面听不算单钓将/边张/坎张 (胡牌张为顺子端点起始)', () => {
  // 45万 听 3万/6万 两面; 胡 3万时 3万是顺子 345万 的起始张 —
  // 非单钓 (不是将)、非边张 (不是 12等3 / 89等7)、非坎张 (不是嵌张)
  const concealed = makeTiles([
    ['wan', 4],
    ['wan', 5],
    ['tong', 1],
    ['tong', 2],
    ['tong', 3],
    ['tong', 7],
    ['tong', 8],
    ['tong', 9],
    ['tiao', 4],
    ['tiao', 5],
    ['tiao', 6],
    ['wan', 7],
    ['wan', 8],
  ]);
  const winTile: Tile = { type: 'wan', value: 3 };
  const score = calcScore({ concealed, winTile, selfDraw: false });
  const waitFans = score.breakdown.filter((b) => ['单钓将', '边张', '坎张'].includes(b.name));
  assert.deepEqual(
    waitFans.map((b) => b.name),
    [],
    '两面听不应计任何听牌型番'
  );
});

test('番型: 胡牌张作将才计单钓将', () => {
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 2],
    ['wan', 3],
    ['wan', 4],
    ['wan', 5],
    ['wan', 6],
    ['wan', 7],
    ['wan', 8],
    ['wan', 9],
    ['tong', 2],
    ['tong', 2],
    ['tong', 2],
    ['tiao', 5],
  ]);
  const winTile: Tile = { type: 'tiao', value: 5 };
  const score = calcScore({ concealed, winTile, selfDraw: false });
  assert.ok(
    score.breakdown.some((b) => b.name === '单钓将'),
    '单钓应计单钓将'
  );
});

test('番型: 手里恰好有 1/2 万但胡牌拆分用不到时不算边张', () => {
  // 12万 只是散牌对子的组成部分? 构造: 胡牌张与 12万 无顺子关系
  // 手牌: 111万 222万 333万 444筒 + 1万2万 + 胡 5条
  // 拆分: 111/222/333万 + 444筒 + 55条 (1万2万不可能成顺子也无对位) — 非胡牌型, 换一个
  // 改为: 胡 3条 单钓, 手里 12万 成不了任何与 3条 相关的顺子
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 2],
    ['tong', 3],
    ['tong', 3],
    ['tong', 3],
    ['tong', 4],
    ['tong', 4],
    ['tong', 4],
    ['tiao', 3],
  ]);
  const winTile: Tile = { type: 'tiao', value: 3 };
  const score = calcScore({ concealed, winTile, selfDraw: false });
  // 胡牌张是单钓将; 边张要求胡牌张为顺子端点, 字段与 12万 无关 — 不应计边张
  assert.ok(!score.breakdown.some((b) => b.name === '边张'), '胡牌张不在顺子中不应计边张');
  assert.ok(
    score.breakdown.some((b) => b.name === '单钓将'),
    '应计单钓将'
  );
});

test('番型: 和牌方式加番 (杠上开花/海底/抢杠)', () => {
  const hand = makeTiles([
    ['wan', 1],
    ['wan', 2],
    ['wan', 3],
    ['tong', 4],
    ['tong', 5],
    ['tong', 6],
    ['tiao', 7],
    ['tiao', 8],
    ['tiao', 9],
    ['wan', 5],
    ['wan', 5],
    ['wan', 5],
    ['feng', '中'],
    ['feng', '中'],
  ]);
  const base = calcScore({ concealed: hand, selfDraw: true });
  const kong = calcScore({ concealed: hand, selfDraw: true, isAfterKong: true });
  const last = calcScore({ concealed: hand, selfDraw: true, isLastTile: true });
  const rob = calcScore({
    concealed: hand.slice(0, 13),
    winTile: { type: 'feng', value: '中' },
    selfDraw: false,
    isRobKong: true,
  });
  assert.equal(kong.fan - base.fan, 1, '杠上开花 +1 番');
  assert.equal(last.fan - base.fan, 1, '海底捞月 +1 番');
  assert.ok(
    rob.breakdown.some((b) => b.name === '抢杠胡'),
    '抢杠胡应计番'
  );
});

test('番型: 复合听牌只计最高一项 (单钓 > 坎张 > 边张)', () => {
  // 单钓 5条 同时手里有 34万 — 只有胡牌张 (5条) 相关番生效
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 2],
    ['wan', 3],
    ['wan', 4],
    ['wan', 5],
    ['wan', 6],
    ['tong', 7],
    ['tong', 8],
    ['tong', 9],
    ['tong', 2],
    ['tong', 2],
    ['tong', 2],
    ['tiao', 5],
  ]);
  const winTile: Tile = { type: 'tiao', value: 5 };
  const score = calcScore({ concealed, winTile, selfDraw: false });
  const waitFans = score.breakdown.filter((b) => ['单钓将', '坎张', '边张'].includes(b.name));
  assert.equal(waitFans.length, 1, `听牌型番应互斥, 实际: ${waitFans.map((b) => b.name).join(',')}`);
});

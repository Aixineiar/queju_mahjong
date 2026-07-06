// 验证已修复的关键 BUG: 01/02/07/08/09
// 使用 node:test 标准 API, 每个 BUG 修复一个独立 test, CI 可看到具体哪个回归
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canWin, calcScore, tenpai, makeTiles } from '../lib/mahjong.ts';
import type { Meld, Tile } from '../lib/mahjong.ts';

// === 七对+四张同牌 → calcScore 应给七对番 ===
test('BUG-01 canWin 七对+四张同牌 → true', () => {
  const hand = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['wan', 1], // 4 张 1万 (作两对)
    ['wan', 2],
    ['wan', 2],
    ['tiao', 3],
    ['tiao', 3],
    ['tong', 4],
    ['tong', 4],
    ['wan', 5],
    ['wan', 5],
    ['feng', '東'],
    ['feng', '東'],
  ]);
  assert.equal(canWin(hand, 0), true);
});

test('BUG-01 calcScore 含七对番 (七对+四张同牌)', () => {
  const hand = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['tiao', 3],
    ['tiao', 3],
    ['tong', 4],
    ['tong', 4],
    ['wan', 5],
    ['wan', 5],
    ['feng', '東'],
    ['feng', '東'],
  ]);
  const score = calcScore({ concealed: hand, selfDraw: true });
  assert.ok(
    score.breakdown.some((b) => b.name === '七对'),
    '应含七对番'
  );
});

// === 带副露的碰碰胡 → calcScore 应给碰碰胡番 ===
test('BUG-02 calcScore 含碰碰胡番 (带副露)', () => {
  const concealed = makeTiles([
    ['wan', 2],
    ['wan', 2],
    ['wan', 2],
    ['tong', 3],
    ['tong', 3],
    ['tong', 3],
    ['tiao', 4],
    ['tiao', 4],
    ['tiao', 4],
    ['feng', '東'],
    ['feng', '東'],
  ]);
  const melds: Meld[] = [
    {
      kind: 'pong',
      tiles: makeTiles([
        ['wan', 1],
        ['wan', 1],
        ['wan', 1],
      ]),
      fromSeat: 1,
    },
  ];
  const score = calcScore({ concealed, melds, selfDraw: true });
  assert.ok(
    score.breakdown.some((b) => b.name === '碰碰胡'),
    '应含碰碰胡番'
  );
});

// === tenpai 不污染入参 ===
test('BUG-07 tenpai 不污染入参', () => {
  const hand = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 3],
    ['tong', 4],
    ['tong', 5],
    ['tong', 6],
    ['tiao', 7],
    ['tiao', 7],
    ['tiao', 7],
    ['feng', '東'],
    ['feng', '東'],
    ['feng', '白'],
  ]);
  const counts: Record<string, number> = {};
  for (let i = 1; i <= 9; i++) {
    counts['wan|' + i] = 4;
    counts['tong|' + i] = 4;
    counts['tiao|' + i] = 4;
  }
  for (const ch of ['東', '南', '西', '北', '中', '發', '白']) counts['feng|' + ch] = 4;
  const snapshot = JSON.stringify(counts);
  tenpai(hand, 0, counts);
  tenpai(hand, 0, counts);
  assert.equal(JSON.stringify(counts), snapshot, 'counts 应未被污染');
});

// === 碰碰胡 melds.every 含 addKong ===
test('BUG-08 calcScore 含碰碰胡番 (addKong 副露)', () => {
  const concealed = makeTiles([
    ['wan', 2],
    ['wan', 2],
    ['wan', 2],
    ['tong', 3],
    ['tong', 3],
    ['tong', 3],
    ['tiao', 4],
    ['tiao', 4],
    ['tiao', 4],
    ['feng', '東'],
    ['feng', '東'],
  ]);
  const melds: Meld[] = [
    {
      kind: 'addKong',
      tiles: makeTiles([
        ['wan', 1],
        ['wan', 1],
        ['wan', 1],
        ['wan', 1],
      ]),
      fromSeat: 1,
    },
  ];
  const score = calcScore({ concealed, melds, selfDraw: true });
  assert.ok(
    score.breakdown.some((b) => b.name === '碰碰胡'),
    'addKong 副露应也算碰碰胡'
  );
});

// === 字一色不再叠加缺一门 ===
test('BUG-09 字一色番存在', () => {
  const hand = makeTiles([
    ['feng', '東'],
    ['feng', '東'],
    ['feng', '東'],
    ['feng', '南'],
    ['feng', '南'],
    ['feng', '南'],
    ['feng', '西'],
    ['feng', '西'],
    ['feng', '西'],
    ['feng', '北'],
    ['feng', '北'],
    ['feng', '北'],
    ['feng', '中'],
    ['feng', '中'],
  ]);
  const score = calcScore({ concealed: hand, selfDraw: false, isDealer: false });
  assert.ok(
    score.breakdown.some((b) => b.name === '字一色'),
    '应含字一色番'
  );
});

test('BUG-09 字一色不叠加缺一门', () => {
  const hand = makeTiles([
    ['feng', '東'],
    ['feng', '東'],
    ['feng', '東'],
    ['feng', '南'],
    ['feng', '南'],
    ['feng', '南'],
    ['feng', '西'],
    ['feng', '西'],
    ['feng', '西'],
    ['feng', '北'],
    ['feng', '北'],
    ['feng', '北'],
    ['feng', '中'],
    ['feng', '中'],
  ]);
  const score = calcScore({ concealed: hand, selfDraw: false, isDealer: false });
  assert.ok(!score.breakdown.some((b) => b.name === '缺一门'), '字一色不应叠加缺一门');
});

// === E1 修复验证: 点炮路径 winTile 补入 concealed ===
test('E1 点炮路径 winTile 补入 concealed (碰碰胡+缺一门)', () => {
  // 13 张暗手: 111 222 333 万 + 444 筒 + 55 万 (单钓 5万)
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 3],
    ['tong', 4],
    ['tong', 4],
    ['tong', 4],
    ['wan', 5],
  ]);
  const winTile = makeTiles([['wan', 5]])[0];
  const score = calcScore({
    concealed,
    winTile,
    selfDraw: false, // 点炮
    isDealer: false,
  });
  // 应含碰碰胡番 (4 刻子 + 1 对)
  assert.ok(
    score.breakdown.some((b) => b.name === '碰碰胡'),
    '点炮路径应算碰碰胡'
  );
  // 应含缺一门番 (无条子)
  assert.ok(
    score.breakdown.some((b) => b.name === '缺一门'),
    '应含缺一门番'
  );
  // 不应含自摸番
  assert.ok(!score.breakdown.some((b) => b.name === '自摸'), '点炮不应含自摸番');
});

test('E1 自摸路径不重复加 winTile (hands[seat] 已 push)', () => {
  // 14 张暗手: 已含摸到的牌 (drawForSeat 已 push)
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 3],
    ['tong', 4],
    ['tong', 4],
    ['tong', 4],
    ['wan', 5],
    ['wan', 5],
  ]);
  // winTile=null (自摸, hands[seat] 已含)
  const score = calcScore({
    concealed,
    winTile: undefined as unknown as Tile,
    selfDraw: true,
    isDealer: false,
  });
  assert.ok(
    score.breakdown.some((b) => b.name === '碰碰胡'),
    '自摸应算碰碰胡'
  );
  assert.ok(
    score.breakdown.some((b) => b.name === '自摸'),
    '应含自摸番'
  );
});

// === E1 抢杠胡路径验证: concealed + winTile + melds 组合 ===
test('E1 抢杠胡路径 winTile 补入 (concealed+melds+winTile)', () => {
  // 模拟抢杠胡: 玩家有 1 副露 (pong), 10 张暗手 + winTile = 11 张 (needSets=3, 3*3+2=11)
  // 暗手: 222 筒 + 333 万 + 44 万 (单钓 4万 抢杠胡)
  const concealed = makeTiles([
    ['tong', 2],
    ['tong', 2],
    ['tong', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 3],
    ['wan', 4],
  ]);
  const melds: Meld[] = [
    {
      kind: 'pong',
      tiles: makeTiles([
        ['wan', 1],
        ['wan', 1],
        ['wan', 1],
      ]),
      fromSeat: 1,
    },
    {
      kind: 'pong',
      tiles: makeTiles([
        ['tong', 5],
        ['tong', 5],
        ['tong', 5],
      ]),
      fromSeat: 2,
    },
  ];
  const winTile = makeTiles([['wan', 4]])[0];
  const score = calcScore({
    concealed,
    melds,
    winTile,
    selfDraw: false, // 抢杠胡属点炮性质
    isDealer: false,
  });
  // 应含碰碰胡番 (4 刻子 + 1 对)
  assert.ok(
    score.breakdown.some((b) => b.name === '碰碰胡'),
    '抢杠胡路径应算碰碰胡 (4 刻子+1 对)'
  );
  // 不应含自摸番 (抢杠胡是点炮性质)
  assert.ok(!score.breakdown.some((b) => b.name === '自摸'), '抢杠胡不应含自摸番');
});

// === N5 修复验证: trySplit 漏判碰碰胡/平和 ===
test('N5 碰碰胡漏判修复 (222+333+444+555+66万)', () => {
  const hand = makeTiles([
    ['wan', 2],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 3],
    ['wan', 4],
    ['wan', 4],
    ['wan', 4],
    ['wan', 5],
    ['wan', 5],
    ['wan', 5],
    ['wan', 6],
    ['wan', 6],
  ]);
  const score = calcScore({ concealed: hand, selfDraw: true, isDealer: false });
  assert.ok(
    score.breakdown.some((b) => b.name === '碰碰胡'),
    '222+333+444+555+66万应含碰碰胡 (N5 修复前漏算)'
  );
});

test('N5 平和漏判修复 (123+234+345+456+55万)', () => {
  const hand = makeTiles([
    ['wan', 1],
    ['wan', 2],
    ['wan', 3],
    ['wan', 2],
    ['wan', 3],
    ['wan', 4],
    ['wan', 3],
    ['wan', 4],
    ['wan', 5],
    ['wan', 4],
    ['wan', 5],
    ['wan', 6],
    ['wan', 5],
    ['wan', 5],
  ]);
  const score = calcScore({ concealed: hand, selfDraw: true, isDealer: false });
  assert.ok(
    score.breakdown.some((b) => b.name === '平和'),
    '123+234+345+456+55万应含平和 (N5 修复前漏算)'
  );
});

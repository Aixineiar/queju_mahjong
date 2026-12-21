// ============================================================
// test/scoring-extended.test.ts — 扩展番型单元测试
// ============================================================
// 测试国标常见 20+ 种番型的正确性 + 番型叠加组合
// 运行: node --test test/scoring-extended.test.ts
// ------------------------------------------------------------
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canWin, calcScore, makeTiles, type Tile, type Meld } from '../../lib/mahjong.ts';

// === 门前清 (1 番) ===
test('门前清 — 无副露 + 点炮胡 → 含门前清番', () => {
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
  const score = calcScore({ concealed, melds: [], winTile, selfDraw: false });
  assert.ok(
    score.breakdown.some((b) => b.name === '门前清'),
    '应含门前清番'
  );
});

// === 不求人 (1 番) ===
test('不求人 — 门前清 + 自摸 → 含不求人番', () => {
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
    ['tiao', 5],
  ]);
  const score = calcScore({ concealed, melds: [], selfDraw: true });
  assert.ok(
    score.breakdown.some((b) => b.name === '不求人'),
    '应含不求人番'
  );
});

// === 三暗刻 (2 番) ===
test('三暗刻 — 3 组暗刻 → 含三暗刻番', () => {
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['tong', 5],
    ['tong', 5],
    ['tong', 5],
    ['tiao', 9],
    ['tiao', 9],
    ['tiao', 9],
    ['wan', 2],
    ['wan', 3],
    ['feng', '東'],
    ['feng', '東'],
  ]);
  const winTile: Tile = { type: 'wan', value: 4 };
  const score = calcScore({ concealed, melds: [], winTile, selfDraw: false });
  assert.ok(
    score.breakdown.some((b) => b.name === '三暗刻'),
    '应含三暗刻番'
  );
});

// === 双暗刻 (1 番) ===
test('双暗刻 — 2 组暗刻 → 含双暗刻番', () => {
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['tong', 5],
    ['tong', 5],
    ['tong', 5],
    ['wan', 2],
    ['wan', 3],
    ['wan', 4],
    ['tiao', 7],
    ['tiao', 8],
    ['tiao', 9],
    ['feng', '東'],
    ['feng', '東'],
  ]);
  const score = calcScore({ concealed, melds: [], selfDraw: true });
  assert.ok(
    score.breakdown.some((b) => b.name === '双暗刻'),
    '应含双暗刻番'
  );
});

// === 一气通贯 (2 番) ===
test('一气通贯 — 同花色 123+456+789 → 含一气通贯番', () => {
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
    ['tiao', 5],
  ]);
  const score = calcScore({ concealed, melds: [], selfDraw: true });
  assert.ok(
    score.breakdown.some((b) => b.name === '一气通贯'),
    '应含一气通贯番'
  );
});

// === 三色三同顺 (2 番) ===
test('三色三同顺 — 万筒条各 123 → 含三色三同顺番', () => {
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 2],
    ['wan', 3],
    ['tong', 1],
    ['tong', 2],
    ['tong', 3],
    ['tiao', 1],
    ['tiao', 2],
    ['tiao', 3],
    ['wan', 5],
    ['wan', 6],
    ['wan', 7],
    ['feng', '東'],
    ['feng', '東'],
  ]);
  const score = calcScore({ concealed, melds: [], selfDraw: true });
  assert.ok(
    score.breakdown.some((b) => b.name === '三色三同顺'),
    '应含三色三同顺番'
  );
});

// === 三色三节高 (2 番) ===
test('三色三节高 — 万筒条各 555 → 含三色三节高番', () => {
  const concealed = makeTiles([
    ['wan', 5],
    ['wan', 5],
    ['wan', 5],
    ['tong', 5],
    ['tong', 5],
    ['tong', 5],
    ['tiao', 5],
    ['tiao', 5],
    ['tiao', 5],
    ['wan', 1],
    ['wan', 2],
    ['wan', 3],
    ['feng', '東'],
    ['feng', '東'],
  ]);
  const score = calcScore({ concealed, melds: [], selfDraw: true });
  assert.ok(
    score.breakdown.some((b) => b.name === '三色三节高'),
    '应含三色三节高番'
  );
});

// === 五门齐 (3 番) ===
test('五门齐 — 万筒条风箭全有 → 含五门齐番', () => {
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 2],
    ['wan', 3],
    ['tong', 4],
    ['tong', 5],
    ['tong', 6],
    ['tiao', 7],
    ['tiao', 8],
    ['tiao', 9],
    ['feng', '東'],
    ['feng', '東'],
    ['feng', '中'],
    ['feng', '中'],
  ]);
  // winTile 用北补对子
  const winTile: Tile = { type: 'feng', value: '北' };
  // 不太对, 改用 14 张自摸
  const concealed2 = makeTiles([
    ['wan', 1],
    ['wan', 2],
    ['wan', 3],
    ['tong', 4],
    ['tong', 5],
    ['tong', 6],
    ['tiao', 7],
    ['tiao', 8],
    ['tiao', 9],
    ['feng', '東'],
    ['feng', '東'],
    ['feng', '中'],
    ['feng', '中'],
  ]);
  const score = calcScore({ concealed: concealed2, melds: [], selfDraw: true });
  assert.ok(
    score.breakdown.some((b) => b.name === '五门齐'),
    '应含五门齐番'
  );
});

// === 边张 (1 番) ===
test('边张 — 胡 3 万 (12 万已就位) → 含边张番', () => {
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 2], // 等 3 万
    ['wan', 4],
    ['wan', 5],
    ['wan', 6],
    ['tong', 7],
    ['tong', 8],
    ['tong', 9],
    ['tiao', 3],
    ['tiao', 3],
    ['tiao', 3],
    ['feng', '東'],
    ['feng', '東'],
  ]);
  const winTile: Tile = { type: 'wan', value: 3 };
  const score = calcScore({ concealed, melds: [], winTile, selfDraw: false });
  assert.ok(
    score.breakdown.some((b) => b.name === '边张'),
    '应含边张番'
  );
});

// === 坎张 (1 番) ===
test('坎张 — 胡 5 万 (46 万已就位) → 含坎张番', () => {
  const concealed = makeTiles([
    ['wan', 4],
    ['wan', 6], // 等 5 万
    ['wan', 1],
    ['wan', 2],
    ['wan', 3],
    ['tong', 7],
    ['tong', 8],
    ['tong', 9],
    ['tiao', 3],
    ['tiao', 3],
    ['tiao', 3],
    ['feng', '東'],
    ['feng', '東'],
  ]);
  const winTile: Tile = { type: 'wan', value: 5 };
  const score = calcScore({ concealed, melds: [], winTile, selfDraw: false });
  assert.ok(
    score.breakdown.some((b) => b.name === '坎张'),
    '应含坎张番'
  );
});

// === 单钓将 (1 番) ===
test('单钓将 — 手牌只剩 1 张等对 → 含单钓将番', () => {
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
    ['tiao', 5], // 等 5 条对
  ]);
  const winTile: Tile = { type: 'tiao', value: 5 };
  const score = calcScore({ concealed, melds: [], winTile, selfDraw: false });
  assert.ok(
    score.breakdown.some((b) => b.name === '单钓将'),
    '应含单钓将番'
  );
});

test('七对 + 清一色 + 自摸 叠加 (R-07: 不计断幺/缺一门/无字/混一色/五门齐)', () => {
  // 七对全筒子, 无 1/9/字, 缺万条
  const concealed = makeTiles([
    ['tong', 2],
    ['tong', 2],
    ['tong', 3],
    ['tong', 3],
    ['tong', 4],
    ['tong', 4],
    ['tong', 5],
    ['tong', 5],
    ['tong', 6],
    ['tong', 6],
    ['tong', 7],
    ['tong', 7],
    ['tong', 8],
    ['tong', 8],
  ]);
  const score = calcScore({ concealed, melds: [], selfDraw: true });
  const names = score.breakdown.map((b) => b.name);
  assert.ok(names.includes('七对'), '应含七对');
  assert.ok(names.includes('清一色'), '七对可与清一色叠加');
  assert.ok(names.includes('自摸'), '应含自摸');
  // R-07 互斥口径: 七对不计断幺/无字/缺一门/混一色/五门齐
  assert.ok(!names.includes('断幺'), '七对不应计断幺');
  assert.ok(!names.includes('无字'), '七对不应计无字');
  assert.ok(!names.includes('缺一门'), '七对不应计缺一门');
  // 七对 (2) + 清一色 (4) + 自摸 (1) = 7 番
  assert.equal(score.fan, 7, `总番应为 7, 实际 ${score.fan}`);
});

test('碰碰胡 + 断幺 + 四暗刻 叠加 (R-05: 4 组暗刻取最高档)', () => {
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
    ['wan', 5],
    ['wan', 5],
    ['wan', 5],
    ['tong', 6],
    ['tong', 6],
  ]);
  const score = calcScore({ concealed, melds: [], selfDraw: true });
  const names = score.breakdown.map((b) => b.name);
  assert.ok(names.includes('碰碰胡'), '应含碰碰胡');
  assert.ok(names.includes('四暗刻'), '4 组暗刻应计四暗刻');
  // 档位互斥: 四暗刻不再同时计三暗刻/双暗刻
  assert.ok(!names.includes('三暗刻'), '四暗刻不应再叠加三暗刻');
  assert.ok(!names.includes('双暗刻'), '四暗刻不应再叠加双暗刻');
  // 全 2-6 无 1/9/字 → 断幺
  assert.ok(names.includes('断幺'), '应含断幺');
});

test('清一色 + 一气通贯 + 碰碰胡 不应叠加 (一气需顺子)', () => {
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
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['wan', 9],
    ['wan', 9],
  ]);
  const score = calcScore({ concealed, melds: [], selfDraw: true });
  const names = score.breakdown.map((b) => b.name);
  assert.ok(names.includes('清一色'), '应含清一色');
  assert.ok(names.includes('一气通贯'), '应含一气通贯');
  // 碰碰胡需要全刻子, 一气需要全顺子, 互斥
  assert.ok(!names.includes('碰碰胡'), '不应含碰碰胡 (与一气互斥)');
});

test('自摸 + 庄家 + 门前清 + 不求人 叠加', () => {
  const concealed = makeTiles([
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
  const score = calcScore({ concealed, melds: [], selfDraw: true, isDealer: true });
  const names = score.breakdown.map((b) => b.name);
  assert.ok(names.includes('自摸'), '应含自摸');
  assert.ok(names.includes('庄家'), '应含庄家');
  assert.ok(names.includes('不求人'), '应含不求人');
});

// === 番型不重复计算测试 ===

test('断幺不与无字重复叠加', () => {
  // 顺子 + 暗刻 + 对子, 全 2-7 无 1/9/字 (非七对, 走面子拆分口径)。
  // 断幺成立时 hasTerminalOrHonor=false, 无字分支不执行, 二者不重复计番。
  const concealed = makeTiles([
    ['wan', 2],
    ['wan', 3],
    ['wan', 4],
    ['tong', 3],
    ['tong', 4],
    ['tong', 5],
    ['tiao', 4],
    ['tiao', 5],
    ['tiao', 6],
    ['tong', 7],
    ['tong', 7],
    ['tong', 7],
    ['wan', 5],
    ['wan', 5],
  ]);
  const score = calcScore({ concealed, melds: [], selfDraw: true });
  const names = score.breakdown.map((b) => b.name);
  assert.ok(names.includes('断幺'), '应含断幺');
  assert.ok(!names.includes('无字'), '断幺时无字不应叠加');
});

test('三暗刻不与双暗刻同时计算', () => {
  // 3 组暗刻 → 三暗刻, 不应再算双暗刻 (darkTriplets >= 3, 不等于 2)
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['tong', 5],
    ['tong', 5],
    ['tong', 5],
    ['tiao', 9],
    ['tiao', 9],
    ['tiao', 9],
    ['wan', 2],
    ['wan', 3],
    ['wan', 4],
    ['feng', '東'],
    ['feng', '東'],
  ]);
  const score = calcScore({ concealed, melds: [], selfDraw: true });
  const names = score.breakdown.map((b) => b.name);
  assert.ok(names.includes('三暗刻'), '应含三暗刻');
  assert.ok(!names.includes('双暗刻'), '不应含双暗刻 (与三暗刻互斥)');
});

// === 三暗刻 — 暗杠计入暗刻数 (国标口径) ===
test('三暗刻 — 1 暗杠 + 2 组暗手刻子 → 计三暗刻', () => {
  // 1 副露 (暗杠) → 暗手 10 张 = (4-1)*3+1 (点炮等待手)
  const concealed = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['wan', 9],
    ['wan', 9],
    ['wan', 9],
    ['tong', 1],
    ['tong', 2],
    ['tong', 3],
    ['tiao', 5],
  ]);
  const melds: Meld[] = [
    {
      kind: 'ckong',
      tiles: makeTiles([
        ['tiao', 7],
        ['tiao', 7],
        ['tiao', 7],
        ['tiao', 7],
      ]),
      fromSeat: 0,
    },
  ];
  const winTile: Tile = { type: 'tiao', value: 5 };
  const score = calcScore({ concealed, melds, winTile, selfDraw: false });
  assert.ok(
    score.breakdown.some((b) => b.name === '三暗刻'),
    '暗杠应计入暗刻数: 1 暗杠 + 2 暗手刻 = 三暗刻 (旧实现漏计, 只给双暗刻)'
  );
});

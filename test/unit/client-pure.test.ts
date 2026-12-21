// ============================================================
// test/client-pure.test.ts — 客户端纯函数单测 (布局 / 提示 / AI 策略)
// ------------------------------------------------------------
// 这些函数此前零自动化覆盖: 手牌排序、弃牌落点、副露排列、听牌提示文案、
// AI 出牌策略都是"改一处只能靠肉眼"的核心逻辑。本文件只测无 DOM 的纯函数
// (claim 文案已拆到 claim-text.ts, 单机策略经 _lib-resolver 加载)。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CFG, tileSortKey, normalizeRoom, alongToWorld, discardCell, handTrack } from '../../public/src/constants.ts';
import { meldAlong } from '../../public/src/animation/tile-anims.ts';
import { tenpaiHintsSubtitle } from '../../public/src/core/claim-text.ts';
import { setLocale } from '../../public/src/i18n/index.ts';
import type { Tile, Meld } from '../../lib/mahjong.ts';

// UI-09 后 tileLabel 是 locale 感知的: Node 默认 navigator.language=en-US, 这里显式用 zh 断言原中文文案。
setLocale('zh');

let _id = 0;
const T = (type: string, value: number | string): Tile => ({ id: _id++, type, value }) as unknown as Tile;

// ---------------- tileSortKey ----------------
test('tileSortKey: 花色优先 万<筒<条<字', () => {
  assert.ok(tileSortKey(T('wan', 9)) < tileSortKey(T('tong', 1)));
  assert.ok(tileSortKey(T('tong', 9)) < tileSortKey(T('tiao', 1)));
  assert.ok(tileSortKey(T('tiao', 9)) < tileSortKey(T('feng', '東')));
});

test('tileSortKey: 同花色按点数递增', () => {
  const sorted = [T('wan', 9), T('wan', 1), T('wan', 5)].sort((a, b) => tileSortKey(a) - tileSortKey(b));
  assert.deepEqual(
    sorted.map((t) => t.value),
    [1, 5, 9]
  );
});

test('tileSortKey: 字牌按 东南西北中發白 顺序', () => {
  const order = ['東', '南', '西', '北', '中', '發', '白'];
  const sorted = ['白', '東', '中', '南'].map((v) => T('feng', v)).sort((a, b) => tileSortKey(a) - tileSortKey(b));
  assert.deepEqual(
    sorted.map((t) => t.value),
    ['東', '南', '中', '白']
  );
  assert.equal(order.indexOf('東'), 0);
});

test('tileSortKey: 未知字牌排到最后且不抛异常', () => {
  const unknown = tileSortKey(T('feng', 'X'));
  assert.ok(unknown > tileSortKey(T('feng', '白')), '未知字牌应排在已知字牌之后');
});

// ---------------- normalizeRoom ----------------
test('normalizeRoom: 大写化 + 剔除非法字符 + 截断 8 位', () => {
  assert.equal(normalizeRoom('ab12'), 'AB12');
  assert.equal(normalizeRoom(' a-b!c '), 'ABC');
  assert.equal(normalizeRoom('1234567890'), '12345678');
});

test('normalizeRoom: 非字符串/空值 → 空串', () => {
  assert.equal(normalizeRoom(null), '');
  assert.equal(normalizeRoom(42), '');
  assert.equal(normalizeRoom(''), '');
});

// ---------------- alongToWorld ----------------
test('alongToWorld: 每家只有一条轴跟随 along, 另一轴为常量', () => {
  for (let seat = 0; seat < 4; seat++) {
    const a = alongToWorld(seat, 1.5);
    const b = alongToWorld(seat, -3);
    const tr = handTrack(seat);
    if (tr.axis === 'z') {
      assert.equal(a.x, 1.5);
      assert.equal(b.x, -3);
      assert.equal(a.z, tr.constZ);
      assert.equal(b.z, tr.constZ);
    } else {
      assert.equal(a.z, 1.5);
      assert.equal(b.z, -3);
      assert.equal(a.x, tr.constX);
      assert.equal(b.x, tr.constX);
    }
  }
});

test('alongToWorld: 对座 (0/2、1/3) 的常量轴符号相反', () => {
  assert.equal(alongToWorld(0, 0).z, -alongToWorld(2, 0).z);
  assert.equal(alongToWorld(1, 0).x, -alongToWorld(3, 0).x);
});

// ---------------- discardCell ----------------
test('discardCell: 前 6 张同排, 第 7 张换行', () => {
  const row0 = discardCell(0, 0);
  const row0b = discardCell(0, 5);
  const row1 = discardCell(0, 6);
  assert.equal(row0.z, row0b.z, '同一行 z 相同');
  assert.notEqual(row1.z, row0.z, '换行后 z 变化');
});

test('discardCell: 同座位不同 index 落点唯一', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 12; i++) {
    const c = discardCell(0, i);
    seen.add(`${c.x.toFixed(3)}_${c.z.toFixed(3)}`);
  }
  assert.equal(seen.size, 12);
});

test('discardCell: 四家弃牌区都朝各自桌边方向递增', () => {
  const d0 = discardCell(0, 0);
  const d2 = discardCell(2, 0);
  const d1 = discardCell(1, 0);
  const d3 = discardCell(3, 0);
  assert.ok(d0.z > 0 && d2.z < 0, '南家 z 为正, 北家为负');
  assert.ok(d1.x < 0 && d3.x > 0, '西家 x 为负, 东家为正');
});

test('discardCell: 超出行数继续向外排, 不产生 NaN', () => {
  const c = discardCell(0, 59);
  assert.ok(Number.isFinite(c.x) && Number.isFinite(c.z));
});

// ---------------- meldAlong ----------------
test('meldAlong: 列号递增则沿桌边方向单调远离', () => {
  const a = meldAlong(0, 0, 0);
  const b = meldAlong(0, 0, 1);
  const c = meldAlong(0, 0, 2);
  assert.ok(b > a && c > b);
});

test('meldAlong: 副露按碰 3 列 / 杠 4 列累加偏移', () => {
  const sp = CFG.tile.w + CFG.spacing.meldGap;
  const base = meldAlong(0, 0, 0);
  // seat 0 的列方向为正 (leftSign=-1), 每多一列偏移 1×sp
  assert.ok(Math.abs(meldAlong(0, 0, 1) - (base + sp)) < 1e-9, '碰: 下一列偏移 1×sp');
  assert.ok(Math.abs(meldAlong(0, 0, 2) - (base + 2 * sp)) < 1e-9);
});

test('meldAlong: 前一组副露的宽度决定下一组起点 (碰 3 / 杠 4)', () => {
  const sp = CFG.tile.w + CFG.spacing.meldGap;
  const base = meldAlong(0, 0, 0);
  assert.ok(Math.abs(meldAlong(0, 1, 0, ['pong']) - (base + 3 * sp)) < 1e-9);
  assert.ok(Math.abs(meldAlong(0, 1, 0, ['kong']) - (base + 4 * sp)) < 1e-9);
  assert.ok(Math.abs(meldAlong(0, 2, 0, ['pong', 'kong']) - (base + 7 * sp)) < 1e-9);
});

test('meldAlong: 0–4 组副露 (cksong/kong/pong 混合) 均返回有限值', () => {
  for (let n = 0; n <= 4; n++) {
    const kinds = Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 'pong' : 'kong'));
    const v = meldAlong(n % 4, n, 3, kinds);
    assert.ok(Number.isFinite(v), `n=${n} 应返回有限值`);
  }
});

// ---------------- tenpaiHintsSubtitle ----------------
test('tenpaiHintsSubtitle: null / 空数组 → null', () => {
  assert.equal(tenpaiHintsSubtitle(null), null);
  assert.equal(tenpaiHintsSubtitle(undefined), null);
  assert.equal(tenpaiHintsSubtitle([]), null);
});

test('tenpaiHintsSubtitle: 有弃牌提示 → "打X听Y"', () => {
  const s = tenpaiHintsSubtitle([{ discard: T('wan', 3), waits: [T('wan', 4)] }]);
  assert.ok(s && s.includes('3万') && s.includes('4万'));
});

test('tenpaiHintsSubtitle: 整手听牌 (discard=null) → "听Y"', () => {
  const s = tenpaiHintsSubtitle([{ discard: null, waits: [T('feng', '白')] }]);
  assert.ok(s && s.includes('白'));
});

test('tenpaiHintsSubtitle: 多个 wait 用顿号连接', () => {
  const s = tenpaiHintsSubtitle([{ discard: T('wan', 1), waits: [T('wan', 2), T('wan', 3)] }]);
  assert.ok(s && s.includes('2万') && s.includes('3万'));
});

test('tenpaiHintsSubtitle: 超过 3 组时截断并加省略号', () => {
  const hints = Array.from({ length: 5 }, (_, i) => ({ discard: T('wan', i + 1), waits: [T('tong', i + 1)] }));
  const s = tenpaiHintsSubtitle(hints);
  assert.ok(s && s.endsWith('…'));
  assert.equal(s!.includes('5万'), false, '第 4 组起不应出现在副标题里');
});

// ---------------- aiPickDiscard ----------------
await import('../../scripts/lib/lib-resolver.mjs');
const { aiPickDiscard } = await import('../../public/src/single-player/engine.ts');

test('aiPickDiscard: 能入听的弃牌优先于孤立字牌', () => {
  // 4 面子 + 单张白板 + 单张 tong5: 打任意一孤张都听另一张
  const hand = [
    T('wan', 1),
    T('wan', 2),
    T('wan', 3),
    T('wan', 4),
    T('wan', 5),
    T('wan', 6),
    T('wan', 7),
    T('wan', 8),
    T('wan', 9),
    T('tong', 1),
    T('tong', 2),
    T('tong', 3),
    T('feng', '白'),
    T('tong', 5),
  ];
  const picked = aiPickDiscard(hand, []);
  assert.ok(
    (picked.type === 'feng' && picked.value === '白') || (picked.type === 'tong' && picked.value === 5),
    `应优先打能入听的孤张, 实际打出 ${picked.type}|${picked.value}`
  );
});

test('aiPickDiscard: 无听牌时打孤立字牌', () => {
  const hand = [
    T('wan', 1),
    T('wan', 4),
    T('wan', 7),
    T('tong', 1),
    T('tong', 4),
    T('tong', 7),
    T('tiao', 1),
    T('tiao', 4),
    T('tiao', 7),
    T('feng', '東'),
    T('feng', '南'),
    T('feng', '西'),
    T('feng', '北'),
    T('feng', '中'),
  ];
  const picked = aiPickDiscard(hand, []);
  assert.equal(picked.type, 'feng');
});

test('aiPickDiscard: 无字牌时优先孤立端牌 (1/9)', () => {
  const hand = [
    T('wan', 1),
    T('wan', 4),
    T('wan', 7),
    T('tong', 1),
    T('tong', 4),
    T('tong', 7),
    T('tiao', 1),
    T('tiao', 4),
    T('tiao', 7),
    T('wan', 2),
    T('wan', 5),
    T('tong', 2),
    T('tiao', 2),
    T('tiao', 5),
  ];
  const picked = aiPickDiscard(hand, []);
  assert.ok(picked.value === 1 || picked.value === 9, `应优先打端牌, 实际 ${picked.value}`);
});

test('aiPickDiscard: 任何输入都返回手牌中的一张 (不凭空造牌)', () => {
  const hand = [T('wan', 2), T('wan', 2), T('tong', 3), T('feng', '發')];
  const picked = aiPickDiscard(hand, []);
  assert.ok(hand.includes(picked));
});

test('aiPickDiscard: 副露 1–4 组时按剩余手牌长度工作', () => {
  const meld = (k: string): Meld =>
    ({ kind: k, tiles: [T('wan', 1), T('wan', 1), T('wan', 1)], fromSeat: 1 }) as unknown as Meld;
  const sizes = [
    [11, 1],
    [8, 2],
    [5, 3],
    [2, 4],
  ];
  for (const [size, melds] of sizes) {
    const hand = Array.from({ length: size as number }, (_, i) => T(i % 2 ? 'wan' : 'tong', (i % 9) + 1));
    for (let m = 0; m < (melds as number); m++) hand.push(T('tiao', 9));
    const picked = aiPickDiscard(
      hand,
      Array.from({ length: melds as number }, () => meld('pong'))
    );
    assert.ok(hand.includes(picked), `副露 ${melds} 组时应从手牌中选一张`);
  }
});

test('aiPickDiscard: 空手显式抛错 (调用方 bug, 不返回 undefined)', () => {
  assert.throws(() => aiPickDiscard([], []), /手牌为空/);
});

// ============================================================
// test/r3-layout.test.ts — 第三轮「四方归序」摆牌重构专项 (task-28)
//   r3-layout-design / r3-layout-impl 的纯几何回归:
//   ① 弃牌河：每行居中、连续、前缀稳定（旧容量/安全扇区数值不动）
//   ② 副露架：第4行带、同轴居中、组间净缝 .30、不越扇区/墙/手牌/牌河;
//      27↔28 与超宽回退旧外沿带
//   ③ 四座位旋转对称（第三轮牌河部分保留）
// 浏览器实拍与 before/after 指标见 docs/fix-2026-12-21-round3/01-layout-redesign.md
// 与 docs/fix-2026-12-21-round3/evidence/layout/。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CFG,
  DISCARD_LAYOUT,
  SEAT_DISCARD_ZONE,
  discardCell,
  discardCells,
  handTrack,
} from '../../public/src/constants.ts';
import { generateWallPositions } from '../../public/src/core/wall-positions.ts';

const HW = CFG.tile.w / 2; // .4
const HH = CFG.tile.h / 2; // .55
const HD = CFG.tile.d / 2; // .25
const PITCH = DISCARD_LAYOUT.colPitch; // .81
const ALL = Array.from({ length: DISCARD_LAYOUT.capacity }, (_, i) => i);

interface Rect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}
function overlaps(a: Rect, b: Rect, eps = 1e-9): boolean {
  return Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > eps && Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > eps;
}
/** 座位本地坐标: a=切向 (沿中轴向右为正), r=径向 (向桌外为正)。四座统一。 */
function seatLocal(seat: number, x: number, z: number): { a: number; r: number } {
  if (seat === 0) return { a: x, r: z };
  if (seat === 1) return { a: z, r: -x };
  if (seat === 2) return { a: -x, r: -z };
  return { a: -z, r: x };
}
/** 平放牌 (弃牌/副露同姿态: 切向 .8 × 径向 1.1) 的轴对齐矩形。 */
function flatRect(seat: number, x: number, z: number): Rect {
  // 世界矩形: 南/北座位 (切向=x, 径向=z); 西/东座位 (切向=z, 径向=x)
  if (seat === 0 || seat === 2) return { x0: x - HW, x1: x + HW, z0: z - HH, z1: z + HH };
  return { x0: x - HH, x1: x + HH, z0: z - HW, z1: z + HW };
}
const wallRects: Rect[] = generateWallPositions(136).map((p) => {
  const tangentX = Math.abs(Math.sin(p.rotY)) < 0.5;
  return tangentX
    ? { x0: p.x - HW, x1: p.x + HW, z0: p.z - HD, z1: p.z + HD }
    : { x0: p.x - HD, x1: p.x + HD, z0: p.z - HW, z1: p.z + HW };
});

// ---------- ① 弃牌河：按实际张数精确居中 ----------
interface RowStat {
  row: number;
  k: number;
  as: number[];
  ctr: number;
  left: number;
  right: number;
}
function rowStats(seat: number, n: number): RowStat[] {
  const byRow = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const c = discardCell(seat, i, n);
    const loc = seatLocal(seat, c.x, c.z);
    const row = Math.round((loc.r - DISCARD_LAYOUT.rowCenters[0]) / DISCARD_LAYOUT.rowPitch);
    if (!byRow.has(row)) byRow.set(row, []);
    byRow.get(row)!.push(loc.a);
  }
  return [...byRow.entries()]
    .sort((x, y) => x[0] - y[0])
    .map(([row, as]) => {
      as.sort((x, y) => x - y);
      const ctr = (as[0] + as[as.length - 1]) / 2;
      return { row, k: as.length, as, ctr, left: as[0] - HW, right: as[as.length - 1] + HW };
    });
}
const jitter = (a: number[]) => Math.max(...a) - Math.min(...a);
/** 审计口径: 每座 leftJitter / rightJitter / centerJitter */
function seatJitters(seat: number, n: number) {
  const rows = rowStats(seat, n);
  return {
    left: jitter(rows.map((r) => r.left)),
    right: jitter(rows.map((r) => r.right)),
    center: jitter(rows.map((r) => r.ctr)),
    min: Math.min(jitter(rows.map((r) => r.left)), jitter(rows.map((r) => r.right)), jitter(rows.map((r) => r.ctr))),
    rows,
  };
}

test('r3 弃牌河: 不改容量/行数/列距/安全边 (数值红线原样)', () => {
  assert.deepEqual([...DISCARD_LAYOUT.rowCounts], [6, 9, 12, 15]);
  assert.equal(DISCARD_LAYOUT.capacity, 42);
  assert.ok(Math.abs(DISCARD_LAYOUT.innerEdge - 2.505) < 1e-9);
  assert.ok(Math.abs(DISCARD_LAYOUT.outerEdge - 7.25) < 1e-9);
  assert.ok(Math.abs(DISCARD_LAYOUT.wallInnerEdge - 7.35) < 1e-9);
  assert.ok(Math.abs(DISCARD_LAYOUT.colPitch - 0.81) < 1e-9);
  assert.ok(Math.abs(DISCARD_LAYOUT.rowPitch - 1.215) < 1e-9);
  assert.equal(DISCARD_LAYOUT.rowCenters.length, 4);
});

test('r3 弃牌河 G1: 用户张数 [12,10,11,10] 四座每行严格居中 (left/right/center jitter = 0 ≤ .05)', () => {
  const counts = [12, 10, 11, 10];
  for (let seat = 0; seat < 4; seat++) {
    const j = seatJitters(seat, counts[seat]);
    // G1 口径: min(left/right/center jitter) ≤ .05 —— 这里 center 恰为 0 (用户态各行都精确居中)
    assert.ok(j.min <= 0.05, `seat${seat} minJitter=${j.min}`);
    assert.ok(Math.abs(j.center) < 1e-9, `seat${seat} centerJitter=${j.center}`);
    for (const r of j.rows) {
      assert.ok(Math.abs(r.ctr) < 1e-9, `seat${seat} row${r.row} ctr=${r.ctr}`);
      assert.ok(Math.abs(r.left + r.right) < 1e-9, `seat${seat} row${r.row} 左右沿不对称`);
    }
    // 行分布: 12→6/6; 10→6/4; 11→6/5
    assert.deepEqual(
      j.rows.map((r) => r.k),
      counts[seat] === 12 ? [6, 6] : counts[seat] === 11 ? [6, 5] : [6, 4]
    );
  }
});

test('r3 弃牌河 G2: [1,1,1,1] 首张弃牌在轴上 (centerMean=0 ≤ .05)', () => {
  for (let seat = 0; seat < 4; seat++) {
    const rows = rowStats(seat, 1);
    assert.equal(rows.length, 1);
    assert.ok(Math.abs(rows[0].ctr) < 1e-9, `seat${seat} 首张偏离中轴 ${rows[0].ctr}`);
    const c = discardCell(seat, 0, 1);
    const loc = seatLocal(seat, c.x, c.z);
    assert.ok(Math.abs(loc.a) < 1e-9);
  }
});

test('r3 弃牌河: n=0..42 × 四座，每一行都「连续 + 精确居中」，行宽由实际张数决定', () => {
  for (let seat = 0; seat < 4; seat++) {
    for (let n = 1; n <= 42; n++) {
      const rows = rowStats(seat, n);
      // 行分布 = 6/9/12/15 顺序填
      const expK: number[] = [];
      let left = n;
      for (const c of DISCARD_LAYOUT.rowCounts) {
        const k = Math.min(c, left);
        if (k > 0) expK.push(k);
        left -= k;
      }
      assert.deepEqual(
        rows.map((r) => r.k),
        expK,
        `seat${seat} n${n} 行分布`
      );
      for (let r = 0; r < rows.length; r++) {
        const st = rows[r];
        assert.ok(Math.abs(st.ctr) < 1e-9, `seat${seat} n${n} row${st.row} 质心 ${st.ctr}`);
        for (let i = 1; i < st.as.length; i++) {
          assert.ok(Math.abs(st.as[i] - st.as[i - 1] - PITCH) < 1e-9, `seat${seat} n${n} 列距`);
        }
        // 行心在 rowCenters[row]
        const c0 = discardCell(
          seat,
          st.row === 0 ? 0 : DISCARD_LAYOUT.rowCounts.slice(0, st.row).reduce((x, y) => x + y, 0),
          n
        );
        assert.ok(Math.abs(seatLocal(seat, c0.x, c0.z).r - DISCARD_LAYOUT.rowCenters[st.row]) < 1e-9);
      }
    }
  }
});

test('r3 弃牌河: 两条关键样例 — n=12 → 6/6 完美矩形; n=11 → 6/5; n=10 → 6/4; 张数变化会重新居中 (按 total)', () => {
  const a10 = rowStats(0, 10)[1].as;
  const a11 = rowStats(0, 11)[1].as;
  const a12 = rowStats(0, 12)[1].as;
  assert.deepEqual(
    a10.map((x) => +x.toFixed(3)),
    [-1.215, -0.405, 0.405, 1.215]
  );
  assert.deepEqual(
    a11.map((x) => +x.toFixed(3)),
    [-1.62, -0.81, 0, 0.81, 1.62]
  );
  assert.deepEqual(
    a12.map((x) => +x.toFixed(3)),
    [-2.025, -1.215, -0.405, 0.405, 1.215, 2.025]
  );
  // 两参调用默认 = 满载 42 布局（旧行为，旧测试依赖）
  for (let i = 0; i < 42; i++) assert.deepEqual(discardCell(0, i), discardCell(0, i, 42));
  // discardCells 便捷数组与逐张一致
  assert.deepEqual(
    discardCells(0, 12),
    Array.from({ length: 12 }, (_, i) => discardCell(0, i, 12))
  );
  // 满载 42 = 旧规则（各行为满容量居中）: 例如行1 index 6..14 沿 −3.24..3.24
  const full1 = rowStats(0, 42)[1].as;
  assert.equal(full1[0].toFixed(2), '-3.24');
  assert.equal(full1[8].toFixed(2), '3.24');
});

test('r3 弃牌河: 任意 n (0..52) × 四座 — 安全扇区 / 同座不重叠 / 不压墙 (总数 total=n)', () => {
  for (let seat = 0; seat < 4; seat++) {
    for (const n of [1, 5, 6, 7, 10, 11, 12, 15, 16, 20, 24, 27, 28, 30, 40, 42]) {
      const cells = Array.from({ length: n }, (_, i) => discardCell(seat, i, n));
      for (let i = 0; i < n; i++) {
        const p = seatLocal(seat, cells[i].x, cells[i].z);
        assert.ok(p.r - HH >= DISCARD_LAYOUT.innerEdge - 1e-9, `seat${seat} n${n} i${i} 越内沿`);
        assert.ok(p.r + HH <= DISCARD_LAYOUT.outerEdge + 1e-9);
        assert.ok(Math.abs(p.a) + HW <= p.r - HH + 1e-9, `seat${seat} n${n} i${i} 越对角分界 a=${p.a}`);
      }
      const rs = cells.map((c) => flatRect(seat, c.x, c.z));
      for (let x = 0; x < rs.length; x++)
        for (let y = x + 1; y < rs.length; y++) assert.ok(!overlaps(rs[x], rs[y]), `seat${seat} n${n} 重叠 ${x}×${y}`);
      for (const r of rs) for (const w of wallRects) assert.ok(!overlaps(r, w), `seat${seat} n${n} 压墙`);
    }
  }
  // 42 满载四家同屏: 168 张两两不重叠
  const all: Array<{ seat: number; i: number; r: Rect }> = [];
  for (let seat = 0; seat < 4; seat++)
    for (const i of ALL) {
      const c = discardCell(seat, i, 42);
      all.push({ seat, i, r: flatRect(seat, c.x, c.z) });
    }
  for (let x = 0; x < all.length; x++)
    for (let y = x + 1; y < all.length; y++)
      assert.ok(!overlaps(all[x].r, all[y].r), `42 跨座 ${all[x].seat}#${all[x].i}×${all[y].seat}#${all[y].i}`);
});

test('r3 弃牌河: >42 张仍走原末行中央格 9 微偏移兜底 (不越墙/不碰前行, total=52)', () => {
  for (let seat = 0; seat < 4; seat++) {
    for (let i = 42; i < 60; i++) {
      const c = discardCell(seat, i, 52);
      const p = seatLocal(seat, c.x, c.z);
      assert.ok(Number.isFinite(c.x) && Number.isFinite(c.z));
      assert.ok(Math.abs(p.a) <= 0.08 + 1e-9);
      assert.ok(p.r - HH >= 6.035 - 1e-9 && p.r + HH <= 7.25 + 1e-9);
    }
  }
  assert.deepEqual(discardCell(0, -1, 12), discardCell(0, 0, 12));
  assert.deepEqual(discardCell(0, Number.NaN, 12), discardCell(0, 0, 12));
  // total 缺省 / 52 / 42 对 0..41 的满载布局一致
  for (let i = 0; i < 42; i++) assert.deepEqual(discardCell(0, i, 52), discardCell(0, i, 42));
});

// ---------- ② 副露架：已被 2026-12-21 第五轮用户反馈取代 ----------
// 用户要求「碰杠的牌别放锅底，就放原来的桌角」：第三轮 meldShelfCells 的 6 条断言全部移出本文件，
// 按旧 meldAlong+flatSlot 桌角外沿的新断言见 test/r5-meld-corner.test.ts。
// 本文件只保留第三轮牌河（按张数居中/容量/扇区/旋转对称）仍有效的断言。

test('r3 四座位旋转对称: discardCell 旋转 90° 后逐张相等', () => {
  const rot = (p: { x: number; z: number }, k: number) => {
    let x = p.x,
      z = p.z;
    for (let i = 0; i < k; i++) {
      const nx = -z;
      z = x;
      x = nx;
    }
    return { x, z };
  };
  for (let seat = 0; seat < 4; seat++) {
    for (let i = 0; i < 42; i++) {
      const a = discardCell(0, i),
        b = discardCell(seat, i);
      const ra = rot(a, seat);
      assert.ok(Math.abs(ra.x - b.x) < 1e-9 && Math.abs(ra.z - b.z) < 1e-9, `discardCell seat${seat} i${i}`);
    }
  }
});

test('r3 source: 取消旧“左缩进”表达式, 且不再有未走前端的 discardCell 调用面', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../../public/src/constants.ts', import.meta.url), 'utf8');
  assert.ok(!/along = \(i - \(DISCARD_ROW_COUNTS\[row\] - 1\) \/ 2\) \* DISCARD_COL_PITCH/.test(src), '旧左缩进式仍在');
  assert.ok(/中心开花/.test(src));
  // 第五轮：第三轮副露架已退休（constants 不再有 MELD_SHELF/meldShelfCells 的生产定义）
  assert.ok(!/const MELD_SHELF\b/.test(src) && !/function meldShelfCells\b/.test(src));
  // 手牌轨道/副露旧轨道常量未动
  assert.equal(handTrack(0).constZ, 9.1);
});

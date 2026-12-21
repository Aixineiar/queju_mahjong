// ============================================================
// test/r5-meld-corner.test.ts — 第五轮：碰/杠副露恢复旧桌角外沿 (task-33)
//   · 旧 meldAlong + flatSlot 坐标基准 (第三轮之前，r3 before 证据)
//   · 3 张碰 / 4 张明杠暗杠补杠续杠 / 加杠 3→4 后整家重排
//   · 弃牌张数不再影响副露；四座旋转对称；四家满载 4 组 4 张不重叠/不出桌
//   · 源码不再走第三轮 meldShelf 生产路径
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CFG, FELT_OUTER_LIMIT, leftSign, discardCell, handTrack } from '../../public/src/constants.ts';
import { meldTargets, meldAlong, flatSlot } from '../../public/src/animation/tile-anims.ts';
import { generateWallPositions } from '../../public/src/core/wall-positions.ts';

const HW = CFG.tile.w / 2; // .4
const HH = CFG.tile.h / 2; // .55
const seed = (counts: number[]) => counts.map((n) => ({ objs: Array.from({ length: n }, () => ({})) }));
const prevOf = (counts: number[]) => counts.map((n) => (n >= 4 ? 'kong' : 'pong'));
function expected(seat: number, counts: number[]) {
  const out: { x: number; y: number; z: number }[] = [];
  for (let slot = 0; slot < counts.length; slot++) {
    const prev = prevOf(counts.slice(0, slot));
    for (let col = 0; col < counts[slot]; col++) out.push(flatSlot(seat, meldAlong(seat, slot, col, prev)));
  }
  return out;
}
type Rect = { x0: number; x1: number; z0: number; z1: number };
function flatRect(seat: number, p: { x: number; z: number }): Rect {
  return seat === 0 || seat === 2
    ? { x0: p.x - HW, x1: p.x + HW, z0: p.z - HH, z1: p.z + HH }
    : { x0: p.x - HH, x1: p.x + HH, z0: p.z - HW, z1: p.z + HW };
}
function overlaps(a: Rect, b: Rect): boolean {
  return Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 1e-9 && Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > 1e-9;
}

test('r5 旧桌角基准: meldAlong 从 corner 10.1 起 / .84 列距; flatSlot 径向 9.95 外沿 10.5', () => {
  assert.ok(Math.abs(FELT_OUTER_LIMIT - 10.5) < 1e-9);
  assert.equal(meldAlong(0, 0, 0, []), -10.1);
  assert.ok(Math.abs(meldAlong(0, 0, 1, []) + 10.1 - 0.84) < 1e-9);
  assert.ok(Math.abs(meldAlong(0, 1, 0, ['pong']) + 10.1 - 3 * 0.84) < 1e-9);
  const s0 = flatSlot(0, -10.1);
  assert.ok(Math.abs(s0.x + 10.1) < 1e-9 && Math.abs(s0.z - 9.95) < 1e-9);
  assert.ok(Math.abs(s0.y - 0.65) < 1e-9, '平放 y=GROUND_Y+HALF_D=.65');
  assert.ok(Math.abs(flatSlot(1, -10.1).x + 9.95) < 1e-9 && Math.abs(flatSlot(1, -10.1).z + 10.1) < 1e-9);
  assert.ok(Math.abs(flatSlot(2, 10.1).z + 9.95) < 1e-9 && Math.abs(flatSlot(2, 10.1).x - 10.1) < 1e-9);
  assert.ok(Math.abs(flatSlot(3, 10.1).x - 9.95) < 1e-9 && Math.abs(flatSlot(3, 10.1).z - 10.1) < 1e-9);
  // 边界口径 (V-05 修复): 平放牌长 HALF_H=.55 落径向, 中心 9.95, 外沿 = 9.95 + .55 = 10.5 ≤ 绒布设计界,
  // 内沿 9.40 与站立手牌带 (8.85..9.35) 留 .05 净空, 不再越界也不压手牌。
  for (const seat of [0, 1, 2, 3]) {
    const s = flatSlot(seat, 10.1);
    const radial = seat === 0 || seat === 2 ? Math.abs(s.z) : Math.abs(s.x);
    assert.ok(radial + HH <= FELT_OUTER_LIMIT + 1e-9, `越绒布设计界 seat${seat}: ${radial + HH}`);
  }
  assert.deepEqual([0, 1, 2, 3].map(leftSign), [-1, -1, 1, 1]);
  assert.equal(handTrack(0).constZ, 9.1);
  // 用户态南家 2 组碰 = 6 连张: x −10.1,−9.26,−8.42,−7.58,−6.74,−5.90 (与 r3 前 bbox x−10.5..−5.5 一致)
  const south = expected(0, [3, 3]).map((p) => +p.x.toFixed(2));
  assert.deepEqual(south, [-10.1, -9.26, -8.42, -7.58, -6.74, -5.9]);
});

test('r5 meldTargets === 旧 meldAlong+flatSlot: 四座 × 碰/杠/混合 / 与弃牌数无关', () => {
  const cases = [
    [3],
    [3, 3],
    [3, 3, 3],
    [3, 3, 3, 3],
    [4],
    [4, 3],
    [3, 4],
    [4, 4],
    [3, 3, 4],
    [4, 3, 4, 3],
    [4, 4, 4, 4],
  ];
  for (let seat = 0; seat < 4; seat++)
    for (const cols of cases) {
      const exp = expected(seat, cols);
      const base = meldTargets(seat, seed(cols));
      assert.equal(
        base.length,
        cols.reduce((a, b) => a + b, 0)
      );
      for (let i = 0; i < exp.length; i++) {
        assert.ok(
          Math.abs(base[i].x - exp[i].x) < 1e-9 &&
            Math.abs(base[i].z - exp[i].z) < 1e-9 &&
            Math.abs(base[i].y - exp[i].y) < 1e-9,
          `seat${seat} ${cols} #${i}`
        );
      }
      for (const dc of [0, 6, 12, 15, 16, 27, 28, 42, NaN]) {
        const other = meldTargets(seat, seed(cols), dc);
        assert.deepEqual(
          other.map((t) => [t.x, t.z]),
          base.map((t) => [t.x, t.z]),
          `弃牌数 ${dc} 不应改变副露落点`
        );
      }
    }
  assert.deepEqual(meldTargets(0, []), []);
});

test('r5 加杠/续杠 3→4 列: 后续组按实际牌数顺延 .84, 不得停在旧槽', () => {
  const before = meldTargets(0, seed([3, 3]));
  const after = meldTargets(0, seed([4, 3]));
  assert.equal(before.length, 6);
  assert.equal(after.length, 7);
  assert.deepEqual(
    after.slice(0, 4).map((t) => +t.x.toFixed(2)),
    [-10.1, -9.26, -8.42, -7.58]
  );
  assert.ok(Math.abs(after[4].x + 6.74) < 1e-9, '原第二组首张由 −7.58 顺延到 −6.74');
  assert.ok(Math.abs(after[4].x - before[3].x - 0.84) < 1e-9);
  assert.ok(
    after.every((t) => Math.abs(t.z - 9.95) < 1e-9),
    '在 addKong 后仍在旧桌角径向 9.95'
  );
  // 4 组含杠也不得复用第三轮 shelf 的 row2 带 r=5.485
  for (const t of meldTargets(0, seed([4, 4, 4, 4]))) assert.ok(Math.abs(t.z - 9.95) < 1e-9);
});

test('r5 四家 4 组全杠 (最饱合) 仍在桌内且互不重叠 / 不压手牌牌墙', () => {
  const wallRects: Rect[] = generateWallPositions(136).map((p) => {
    const tx = Math.abs(Math.sin(p.rotY)) < 0.5;
    return tx
      ? { x0: p.x - HW, x1: p.x + HW, z0: p.z - 0.25, z1: p.z + 0.25 }
      : { x0: p.x - 0.25, x1: p.x + 0.25, z0: p.z - HW, z1: p.z + HW };
  });
  const patterns = [
    [3, 3],
    [4, 3, 4, 3],
    [4, 4, 4, 4],
  ];
  for (const cols of patterns) {
    const all: { seat: number; r: Rect; x: number; z: number }[] = [];
    for (let seat = 0; seat < 4; seat++)
      for (const t of meldTargets(seat, seed(cols))) {
        assert.ok(
          Math.abs(t.x) + HW <= CFG.table.outerSize / 2 + 1e-9 && Math.abs(t.z) + HH <= CFG.table.outerSize / 2 + 1e-9,
          `出桌 seat${seat} ${t.x},${t.z}`
        );
        const r = flatRect(seat, t);
        all.push({ seat, r, x: t.x, z: t.z });
        for (const w of wallRects) assert.ok(!overlaps(r, w), `压牌墙 seat${seat} ${t.x},${t.z}`);
      }
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++)
        assert.ok(!overlaps(all[i].r, all[j].r), `副露互叠 seat${all[i].seat}×${all[j].seat} ${patterns}`);
  }
  // 用户态: 副露 (径向 9.95, 外沿 10.5) 与同座手牌带 (8.85..9.35)、牌河 (≤7.25) 留净空
  const hand0: Rect = { x0: -5.73, x1: 5.73, z0: 8.85, z1: 9.35 };
  for (const t of meldTargets(0, seed([3, 3]))) assert.ok(!overlaps(flatRect(0, t), hand0));
  for (let i = 0; i < 42; i++) {
    const c = discardCell(0, i, 42);
    for (const t of meldTargets(0, seed([3, 3, 3, 3]))) assert.ok(!overlaps(flatRect(0, t), flatRect(0, c)));
  }
});

test('r5 四座旋转对称: 同组型绕桌心转 90° 重合', () => {
  const rot90 = (p: { x: number; z: number }) => ({ x: -p.z, z: p.x });
  for (const cols of [
    [3, 3],
    [4, 3],
    [3, 4, 3, 4],
    [4, 4, 4, 4],
  ]) {
    for (let seat = 1; seat < 4; seat++) {
      const a = meldTargets(0, seed(cols));
      let b = a.map((p) => ({ x: p.x, z: p.z }));
      for (let k = 0; k < seat; k++) b = b.map(rot90);
      const c = meldTargets(seat, seed(cols));
      for (let i = 0; i < c.length; i++)
        assert.ok(Math.abs(b[i].x - c[i].x) < 1e-9 && Math.abs(b[i].z - c[i].z) < 1e-9, `seat${seat} ${cols} #${i}`);
    }
  }
});

test('r5 source: meldShelf 生产路径已移除 (不再打回锅底)', () => {
  const anim = fs.readFileSync(new URL('../../public/src/animation/tile-anims.ts', import.meta.url), 'utf8');
  const consts = fs.readFileSync(new URL('../../public/src/constants.ts', import.meta.url), 'utf8');
  assert.ok(!/meldShelfCells\(/.test(anim), 'tile-anims 仍调用 meldShelfCells');
  assert.ok(
    !/const MELD_SHELF\b/.test(consts) && !/function meldShelfCells\b/.test(consts),
    'constants 仍有副露架生产定义'
  );
  const board = fs.readFileSync(new URL('../../public/src/board.ts', import.meta.url), 'utf8');
  assert.ok(/meldTargets\(seat, groups as any\)/.test(board), 'board 仍应唯一走 meldTargets');
});

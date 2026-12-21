// ============================================================
// test/fix-scene-round2.test.ts — 第二轮场景修复回归 (fix-scene)
//   r2-scene-view: 相机抬高 (四座位 / 1440×900 / 1920×1080 / 竖屏 / 矮横屏)
//   r2-discard:    弃牌堆放算法 (24/30/40/42 张 × 四家, 墙/骰盘/手牌/副露/彼此)
//   + 盆景土面开腔的几何静态回归
// 只测纯函数/源码不变量; 真实像素证据见 tmp/fix-scene/ (浏览器截图)。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import {
  CFG,
  DISCARD_LAYOUT,
  SEAT_DISCARD_ZONE,
  discardCell,
  camAzimuthForSeat,
  FELT_INNER_LIMIT,
  FELT_OUTER_LIMIT,
  HAND_DIST,
  MELD_DIST,
} from '../../public/src/constants.ts';
import { CAMERA } from '../../public/src/scene/env/layout.ts';
import { generateWallPositions } from '../../public/src/core/wall-positions.ts';

const HW = CFG.tile.w / 2; // .4
const HH = CFG.tile.h / 2; // .55
const HD = CFG.tile.d / 2; // .25

// ---------- 弃牌: 矩形工具 ----------
interface Rect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}
function discardRect(seat: number, i: number): Rect {
  const c = discardCell(seat, i);
  // 平放牌: 切向宽 .8, 径向长 1.1; 南/北座位切向=x, 西/东切向=z
  return seat === 0 || seat === 2
    ? { x0: c.x - HW, x1: c.x + HW, z0: c.z - HH, z1: c.z + HH }
    : { x0: c.x - HH, x1: c.x + HH, z0: c.z - HW, z1: c.z + HW };
}
function overlaps(a: Rect, b: Rect, eps = 1e-9): boolean {
  return Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > eps && Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > eps;
}
/** 座位本地坐标: a=切向 (可负), r=径向 (向桌外为正) */
function seatLocal(seat: number, x: number, z: number): { a: number; r: number } {
  if (seat === 0) return { a: x, r: z };
  if (seat === 1) return { a: z, r: -x };
  if (seat === 2) return { a: x, r: -z };
  return { a: z, r: x };
}
function assertCellInsideSafeSector(seat: number, i: number, note = ''): void {
  const rect = discardRect(seat, i);
  const rMin = seat === 0 ? rect.z0 : seat === 1 ? -rect.x1 : seat === 2 ? -rect.z1 : rect.x0;
  const rMax = seat === 0 ? rect.z1 : seat === 1 ? -rect.x0 : seat === 2 ? -rect.z0 : rect.x1;
  const maxAbsAlong =
    seat === 0 || seat === 2
      ? Math.max(Math.abs(rect.x0), Math.abs(rect.x1))
      : Math.max(Math.abs(rect.z0), Math.abs(rect.z1));
  assert.ok(Number.isFinite(rMin) && Number.isFinite(rMax), `${note} seat${seat} i${i} 非有限`);
  assert.ok(rMin >= DISCARD_LAYOUT.innerEdge - 1e-9, `${note} seat${seat} i${i} 越骰盘内沿: rMin=${rMin}`);
  assert.ok(rMax <= DISCARD_LAYOUT.outerEdge + 1e-9, `${note} seat${seat} i${i} 越牌墙外沿: rMax=${rMax}`);
  // 对角线分界: 每张牌整块落在本家扇区 |along| <= radial 内 (留 .08 余量 → 这里不会抠到边界)
  assert.ok(
    maxAbsAlong <= rMin + 1e-9,
    `${note} seat${seat} i${i} 越过对角分界: |along|max=${maxAbsAlong} rMin=${rMin}`
  );
}
const ALL_INDICES = Array.from({ length: DISCARD_LAYOUT.capacity }, (_, i) => i);

test('弃牌布局: 容量 42 = 6/9/12/15 四行, 内沿 2.505 / 外沿 7.25 / 牌墙内沿 7.35', () => {
  assert.deepEqual([...DISCARD_LAYOUT.rowCounts], [6, 9, 12, 15]);
  assert.equal(DISCARD_LAYOUT.capacity, 42);
  assert.equal(DISCARD_LAYOUT.innerEdge, 2.505);
  assert.ok(Math.abs(DISCARD_LAYOUT.outerEdge - 7.25) < 1e-9);
  assert.ok(Math.abs(DISCARD_LAYOUT.wallInnerEdge - 7.35) < 1e-9);
  assert.equal(DISCARD_LAYOUT.colPitch, 0.81);
  assert.ok(DISCARD_LAYOUT.rowPitch > CFG.tile.h, '行距必须大于牌长 (.1 1)');
  assert.ok(DISCARD_LAYOUT.colPitch >= CFG.tile.w, '列距不得小于牌宽');
  assert.ok(DISCARD_LAYOUT.innerEdge >= FELT_INNER_LIMIT, '不得越过绒布内限/骰盘');
  assert.ok(DISCARD_LAYOUT.outerEdge <= HAND_DIST - HD, '不得碰手牌内沿');
  assert.ok(DISCARD_LAYOUT.wallInnerEdge - DISCARD_LAYOUT.outerEdge >= 0.1 - 1e-9, '距牌墙内沿至少留 .10');
  assert.equal(DISCARD_LAYOUT.rowCenters.length, 4);
});
test('弃牌布局: 0..41 全部落入本家安全扇区 (四家 × 42)', () => {
  for (let seat = 0; seat < 4; seat++) for (const i of ALL_INDICES) assertCellInsideSafeSector(seat, i);
});
test('弃牌布局: 0..41 同座位落点唯一; 确定性可重复', () => {
  for (let seat = 0; seat < 4; seat++) {
    const seen = new Set<string>();
    for (const i of ALL_INDICES) {
      const c = discardCell(seat, i);
      const k = `${c.x.toFixed(4)}_${c.z.toFixed(4)}`;
      assert.ok(!seen.has(k), `seat${seat} i${i} 重复 ${k}`);
      seen.add(k);
      assert.deepEqual(discardCell(seat, i), c, '同一 index 必须确定返回同一格');
    }
    assert.equal(seen.size, 42);
  }
});
test('弃牌布局: 同座位 42 张两两不重叠 (列缝 .01 / 行缝 .115)', () => {
  for (let seat = 0; seat < 4; seat++) {
    const rects = ALL_INDICES.map((i) => discardRect(seat, i));
    for (let a = 0; a < rects.length; a++)
      for (let b = a + 1; b < rects.length; b++) {
        assert.ok(!overlaps(rects[a], rects[b]), `seat${seat} ${a}×${b} 重叠`);
      }
  }
});
test('弃牌布局: 四家全部 42 张同时存在也两两不穿模 (对角扇区)', () => {
  const all: Array<{ seat: number; i: number; r: Rect }> = [];
  for (let seat = 0; seat < 4; seat++) for (const i of ALL_INDICES) all.push({ seat, i, r: discardRect(seat, i) });
  assert.equal(all.length, 168);
  for (let a = 0; a < all.length; a++)
    for (let b = a + 1; b < all.length; b++) {
      assert.ok(!overlaps(all[a].r, all[b].r), `seat${all[a].seat}#${all[a].i} × seat${all[b].seat}#${all[b].i} 重叠`);
    }
});
test('弃牌布局: 与真实牌墙 footprint 无重叠; 最外沿距墙内沿 .10', () => {
  const wp = generateWallPositions(136);
  assert.equal(wp.length, 136);
  const wallRects: Rect[] = wp.map((p) => {
    // 站立牌宽 .8 (切向) 深 .5 (径向); rotY=0/π 时切向 x, ±π/2 时切向 z
    const tangentX = Math.abs(Math.sin(p.rotY)) < 0.5;
    return tangentX
      ? { x0: p.x - HW, x1: p.x + HW, z0: p.z - HD, z1: p.z + HD }
      : { x0: p.x - HD, x1: p.x + HD, z0: p.z - HW, z1: p.z + HW };
  });
  assert.ok(Math.min(...wallRects.map((r) => (Math.abs(r.z0) > 1 ? 99 : Math.max(r.z0, -r.z1)))) <= 7.35 + 1e-9);
  for (let seat = 0; seat < 4; seat++)
    for (const i of ALL_INDICES) {
      const r = discardRect(seat, i);
      for (const w of wallRects) assert.ok(!overlaps(r, w), `seat${seat} #${i} 与牌墙重叠`);
    }
  // 最外张 (#41) 外沿与牌墙内沿 (7.35) 的间隙
  const last = discardRect(0, 41);
  assert.ok(Math.abs(last.z1 - DISCARD_LAYOUT.outerEdge) < 1e-9);
  assert.ok(Math.abs(DISCARD_LAYOUT.wallInnerEdge - last.z1 - 0.1) < 1e-9);
});
test('弃牌布局: 24/30/40/42 张的外沿 (改前 → 改后), 四家同构', () => {
  // 旧的「每行 6 张, 行距 1.25, 首行中心 4.425」算法 — 只做回归对照
  const legacy = (seat: number, index: number) => {
    const col = index % 6,
      row = Math.floor(index / 6);
    const colSpacing = CFG.tile.w + 0.12,
      rowSpacing = CFG.tile.h + 0.15;
    const along = (col - 2.5) * colSpacing;
    const radial = 3.8 + (row + 0.5) * rowSpacing;
    if (seat === 0) return { a: along, r: radial };
    if (seat === 2) return { a: along, r: -radial };
    if (seat === 1) return { a: along, r: -radial };
    return { a: along, r: radial };
  };
  const legacySpan = (n: number) => {
    let m = 0;
    for (let i = 0; i < n; i++) {
      const c = legacy(0, i);
      m = Math.max(m, Math.abs(c.r) + HH);
    }
    return m;
  };
  const newSpan = (n: number) => {
    let m = 0;
    for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(discardCell(0, i).z) + HH);
    return m;
  };
  assert.ok(legacySpan(18) > 7.35, '旧算法第 18 张已压墙');
  assert.ok(Math.abs(legacySpan(24) - 8.725) < 1e-9, '旧 24 张外沿 8.725');
  assert.ok(Math.abs(legacySpan(40) - 11.925 - HH) < 1e-9);
  for (const n of [24, 30, 40, 42]) assert.ok(newSpan(n) <= DISCARD_LAYOUT.outerEdge + 1e-9, `新 ${n} 张不得越外沿`);
  assert.ok(Math.abs(newSpan(24) - 6.035) < 1e-9); // 24 张: 占到第 2 行 (远沿 6.035)
  assert.ok(Math.abs(newSpan(30) - 7.25) < 1e-9);
  assert.ok(Math.abs(newSpan(40) - 7.25) < 1e-9);
  assert.ok(Math.abs(newSpan(42) - 7.25) < 1e-9);
  assert.ok(DISCARD_LAYOUT.wallInnerEdge - newSpan(42) > 0.099);
  // 四家同构: 把座位本地极坐标换回世界后, 外沿半径一致
  for (let seat = 0; seat < 4; seat++) for (const i of ALL_INDICES) assertCellInsideSafeSector(seat, i);
});
test('弃牌布局: 超容量 (≥42) 兜底不越界: 叠在末行中央格 9 偏移内', () => {
  for (let seat = 0; seat < 4; seat++) {
    let base = 0;
    for (let i = 0; i < 42; i++) {
      const c = discardCell(seat, i);
      base = Math.max(base, Math.hypot(c.x, c.z));
    }
    for (const i of [42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 59, 64, 100, 500]) {
      assertCellInsideSafeSector(seat, i, 'overflow');
      const c = discardCell(seat, i);
      assert.ok(Number.isFinite(c.x) && Number.isFinite(c.z));
      // 最近 z 也落在第 2 行远沿 (6.035) 之外, 不碰前一行
      const loc = seatLocal(seat, c.x, c.z);
      assert.ok(Math.abs(loc.a) <= 0.08 + 1e-9, `超容量沿切线偏移 ≤ .08, got ${loc.a}`);
      if (seat === 0) assert.ok(c.z + HH <= 7.25 + 1e-9 && c.z - HH >= 6.035);
    }
  }
  // 超容量仍无 NaN/undefined; 负/非有限 index 兜回首格
  assert.deepEqual(discardCell(0, -1), discardCell(0, 0));
  assert.deepEqual(discardCell(0, Number.NaN), discardCell(0, 0));
  assert.deepEqual(discardCell(0, Number.POSITIVE_INFINITY), discardCell(0, 0));
});
test('弃牌布局: SEAT_DISCARD_ZONE 与新布局一致 (四家包围盒)', () => {
  for (let seat = 0; seat < 4; seat++) {
    const z = SEAT_DISCARD_ZONE[seat];
    for (const i of ALL_INDICES) {
      const c = discardCell(seat, i);
      assert.ok(c.x >= z.minX - 1e-9 && c.x <= z.maxX + 1e-9, `seat${seat} #${i} x 出包围盒`);
      assert.ok(c.z >= z.minZ - 1e-9 && c.z <= z.maxZ + 1e-9, `seat${seat} #${i} z 出包围盒`);
    }
    assert.ok(Math.abs(z.far) === DISCARD_LAYOUT.outerEdge);
    assert.ok(Math.abs(z.near) === DISCARD_LAYOUT.innerEdge);
  }
});

// ---------- 相机 ----------
type CamSpec = { fov: number; dist: number; polar: number; targetY: number };
function makeCam(spec: CamSpec, w: number, h: number, azi = 90): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(spec.fov, w / h, 0.1, 200);
  const p = (spec.polar * Math.PI) / 180,
    a = (azi * Math.PI) / 180;
  // 与 scene/shared.ts setCam 完全同式: 距原点 dist, 再 lookAt target
  c.position.set(spec.dist * Math.sin(p) * Math.cos(a), spec.dist * Math.cos(p), spec.dist * Math.sin(p) * Math.sin(a));
  c.lookAt(0, spec.targetY, 0);
  c.updateMatrixWorld();
  c.updateProjectionMatrix();
  return c;
}
type V3 = [number, number, number];
function boxPts(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): V3[] {
  const out: V3[] = [];
  for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) out.push([x, y, z]);
  return out;
}
function ndc(cam: THREE.Camera, pts: V3[]) {
  let nx0 = 9,
    nx1 = -9,
    ny0 = 9,
    ny1 = -9,
    out = 0;
  for (const p of pts) {
    const v = new THREE.Vector3(...p).project(cam);
    nx0 = Math.min(nx0, v.x);
    nx1 = Math.max(nx1, v.x);
    ny0 = Math.min(ny0, v.y);
    ny1 = Math.max(ny1, v.y);
    if (Math.abs(v.x) > 1 || Math.abs(v.y) > 1) out++;
  }
  return { nx0, nx1, ny0, ny1, out };
}
function specOf(mode: 'desktop' | 'mobile' | 'short'): CamSpec {
  if (mode === 'mobile')
    return {
      fov: CAMERA.fovMobile,
      dist: CAMERA.distMobile,
      polar: CAMERA.polarDegMobile,
      targetY: CAMERA.targetYMobile,
    };
  if (mode === 'short')
    return { fov: CAMERA.fovShort, dist: CAMERA.distShort, polar: CAMERA.polarDegShort, targetY: CAMERA.targetYShort };
  return { fov: CAMERA.fov, dist: CAMERA.dist, polar: CAMERA.polarDeg, targetY: CAMERA.targetY };
}
const BASE_SPEC = {
  desktop: { fov: 45, dist: 20, polar: 50, targetY: -3 } as CamSpec,
  mobile: { fov: 74, dist: 27.5, polar: 64, targetY: 5.2 } as CamSpec,
  short: { fov: 60, dist: 22, polar: 55, targetY: -3.5 } as CamSpec,
};
const HAND_BOX: V3[][] = [
  boxPts(-5.73, 5.73, 0.4, 1.5, 8.95, 9.45), // 南 (seat0)
  boxPts(-9.45, -8.95, 0.4, 1.5, -5.73, 5.73), // 西 (seat1)
  boxPts(-5.73, 5.73, 0.4, 1.5, -9.45, -8.95), // 北 (seat2)
  boxPts(8.95, 9.45, 0.4, 1.5, -5.73, 5.73), // 东 (seat3)
];
const FELT_CORNERS = boxPts(-11, 11, 0.4, 0.4, -11, 11);
const FAR_WALL = boxPts(-6.92, 6.92, 0.4, 1.9, -7.85, -7.35);

test('相机约束 (第六轮更新): maxDist 收紧到 30; maxPolar 0.37π / minPolar 0.08π / 移动端距离不变; 新默认值仍在边界内', () => {
  assert.equal(CAMERA.minDist, 9.5);
  assert.equal(CAMERA.maxDist, 30);
  // 第五轮「摄像头太低了」: 收紧允许的最低机位 (maxPolar 记法: 极角越大越低)。
  // 第六轮「有点远」: 桌面 maxDist 44→30, 防止滚轮/双指把镜头拉到半空看全屋。
  assert.equal(CAMERA.minPolar, Math.PI * 0.08);
  assert.equal(CAMERA.maxPolar, Math.PI * 0.37);
  assert.equal(CAMERA.maxDistMobile, 38);
  assert.equal(CAMERA.maxDistShort, 40);
  assert.equal(CAMERA.fov, 45);
  assert.equal(CAMERA.fovMobile, 74);
  assert.equal(CAMERA.fovShort, 60);
  for (const spec of [specOf('desktop'), specOf('mobile'), specOf('short')]) {
    const c = makeCam(spec, 1440, 900);
    const d = c.position.distanceTo(new THREE.Vector3(0, spec.targetY, 0));
    assert.ok(d >= CAMERA.minDist && d <= CAMERA.maxDist, `距目标 ${d} 越界`);
    const polar = Math.acos((c.position.y - spec.targetY) / d);
    assert.ok(polar >= CAMERA.minPolar && polar <= CAMERA.maxPolar, `等效极角 ${polar} 越界`);
  }
});
test('相机抬高 (第二轮 + 第五/六轮累计): 桌面 camY 12.856→16.709 (+30.0%) / 等效 44.02°→34.47°; 手牌仍在屏内', () => {
  const oldCam = makeCam(BASE_SPEC.desktop, 1440, 900);
  const newCam = makeCam(specOf('desktop'), 1440, 900);
  assert.ok(Math.abs(oldCam.position.y - 12.856) < 0.002);
  assert.ok(Math.abs(newCam.position.y - 16.709) < 0.003, `new camY=${newCam.position.y}`);
  const rise = newCam.position.y / oldCam.position.y - 1;
  assert.ok(rise > 0.25, '相机抬高应 ≥25%');
  const eff = (c: THREE.Camera, ty: number) =>
    (Math.atan2(Math.hypot(c.position.x, c.position.z), c.position.y - ty) * 180) / Math.PI;
  assert.ok(Math.abs(eff(oldCam, -3) - 44.02) < 0.05);
  // 第二轮 44° 字面 → 等效 38.97°；第五轮 41° → 36.265°；第六轮再抬到 39° 字面 → 等效 34.470°。
  assert.ok(Math.abs(eff(newCam, -3) - 34.47) < 0.05, `eff=${eff(newCam, -3)}`);
  for (const [w, h] of [
    [1440, 900],
    [1920, 1080],
  ] as const) {
    for (const [tag, spec] of [
      ['old', BASE_SPEC.desktop],
      ['new', specOf('desktop')],
    ] as const) {
      const cam = makeCam(spec, w, h);
      const own = ndc(cam, HAND_BOX[0]);
      assert.equal(own.out, 0, `${w}×${h} ${tag} 手牌不应出画`);
      assert.ok(own.nx0 > -1 && own.nx1 < 1, '手牌横向在屏内');
      assert.ok(own.ny0 > -1, '手牌底部在屏内');
      const felt = ndc(cam, FELT_CORNERS);
      const far = ndc(cam, FAR_WALL);
      assert.equal(far.out, 0, `${tag} 远墙(含牌墙顶)仍应在屏内`);
      if (tag === 'new') {
        assert.ok(own.ny0 >= -0.92, `第六轮新手牌底 NDC ${own.ny0} (预期 -0.899) 不能出画/不越界`);
        assert.ok(felt.nx1 < (w === 1440 ? 1.2 : 1.08), `桌面横向 ${felt.nx1} 应比旧版更完整`);
      }
    }
  }
  // 1920×1080 / 1440×900 的桌面横向 (第六轮抬高后 1.004 / 1.116)
  assert.ok(Math.abs(ndc(makeCam(specOf('desktop'), 1920, 1080), FELT_CORNERS).nx1 - 1.004) < 0.01);
  assert.ok(Math.abs(ndc(makeCam(specOf('desktop'), 1440, 900), FELT_CORNERS).nx1 - 1.116) < 0.01);
});
test('相机抬高: 四个座位方位 (90/180/270/0) 手牌都在屏内', () => {
  assert.deepEqual([0, 1, 2, 3].map(camAzimuthForSeat), [90, 180, 270, 0]);
  for (let seat = 0; seat < 4; seat++) {
    const cam = makeCam(specOf('desktop'), 1440, 900, camAzimuthForSeat(seat));
    const own = ndc(cam, HAND_BOX[seat]);
    assert.equal(own.out, 0, `seat${seat} 手牌出画`);
    assert.ok(own.ny0 >= -0.92);
    const far = ndc(cam, FAR_WALL);
    assert.equal(far.out, 0, `seat${seat} 远墙出画`);
  }
});
test('相机抬高: 竖屏 390×844 与矮横屏 844×390 (不破手牌/整桌视界)', () => {
  const oldM = makeCam(BASE_SPEC.mobile, 390, 844);
  const newM = makeCam(specOf('mobile'), 390, 844);
  assert.ok(Math.abs(oldM.position.y - 12.056) < 0.01);
  assert.ok(Math.abs(newM.position.y - 18.355) < 0.02);
  const om = ndc(oldM, HAND_BOX[0]),
    nm = ndc(newM, HAND_BOX[0]);
  assert.equal(nm.out, 0);
  assert.ok(nm.nx1 <= om.nx1 - 0.1, '竖屏手牌应更收拢 (更不贴边)');
  assert.ok(nm.ny0 >= -0.54, `竖屏手牌底 ${nm.ny0}`);
  const oldS = makeCam(BASE_SPEC.short, 844, 390);
  const newS = makeCam(specOf('short'), 844, 390);
  assert.ok(Math.abs(oldS.position.y - 12.618) < 0.02);
  assert.ok(Math.abs(newS.position.y - 16.368) < 0.02);
  const ns = ndc(newS, HAND_BOX[0]);
  assert.equal(ns.out, 0);
  assert.ok(ns.ny0 >= -0.46);
  for (const [w, h] of [
    [1440, 900],
    [1920, 1080],
  ] as const) {
    // 校验: 旧版手牌底 -0.821 → 新版不低过 -0.92
    const b = ndc(makeCam(BASE_SPEC.desktop, w, h), HAND_BOX[0]);
    const n = ndc(makeCam(specOf('desktop'), w, h), HAND_BOX[0]);
    assert.ok(Math.abs(b.ny0 + 0.821) < 0.005);
    assert.ok(n.ny0 >= -0.92 + 1e-9, `${w}×${h} new ${n.ny0}`);
    // 第六轮: 手牌底 NDC 由第五轮 -0.873 稍降到 -0.899 (仍在屏内, 手牌顶下移 ≈17.3px@1280×640)。
    assert.ok(Math.abs(n.ny0 + 0.899) < 0.005);
  }
});

// ---------- 土壤 / 方位字 静态回归 (像素证据见 tmp/fix-scene/*-soil-*.png) ----------
const propsSrc = fs.readFileSync(new URL('../../public/src/scene/env/props.ts', import.meta.url), 'utf8');
const marksSrc = fs.readFileSync(new URL('../../public/src/scene/marks.ts', import.meta.url), 'utf8');
const plantsSrc = fs.readFileSync(new URL('../../public/src/scene/env/plants.ts', import.meta.url), 'utf8');

test('盆景盆开腔: 无 y=.3 的 celadon 封盖; 土面在盆内底之上 / 盆沿之下并嵌到内壁', () => {
  const block = /const pot: Profile = \[([\s\S]*?)\];/.exec(propsSrc);
  assert.ok(block, '找不到盆景 pot profile');
  const pairs = [...block![1].matchAll(/\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]/g)].map((m) => [
    Number(m[1]),
    Number(m[2]),
  ]);
  assert.ok(pairs.length >= 10);
  assert.equal(Math.max(...pairs.map((p) => p[1])), 0.34, '盆沿顶仍为 .34');
  assert.ok(!pairs.some(([r, y]) => r === 0 && y === 0.3), '旧封盖 [0,0.3] 必须删掉');
  const floorY = Math.min(...pairs.map((p) => p[1]));
  assert.ok(floorY <= 0.24, '盆内应下挖到 <=.24');
  const soilY = Number(/soil\.translate\(0, standY \+ ([\d.]+), 0\)/.exec(propsSrc)![1]);
  const soilR = Number(/new THREE\.CircleGeometry\(([\d.]+), IS_MOBILE/.exec(propsSrc)![1]);
  assert.ok(soilY === 0.29, `soilY=${soilY}`);
  assert.ok(soilY > floorY && soilY < 0.34, '土面在盆底之上、盆沿之下');
  assert.ok(soilR === 0.34);
  // 土面高度处内壁半径 (在 .3,.24 → .35,.31 的内壁段线性插值) 必须 <= 土面半径 (不露盆底白圈)
  const innerBottom = pairs.find(([r, y]) => r === 0.3 && y === 0.24)!;
  const innerTop = pairs.find(([r, y]) => r === 0.35 && y === 0.31)!;
  const rAtSoil =
    innerBottom[0] + ((soilY - innerBottom[1]) / (innerTop[1] - innerBottom[1])) * (innerTop[0] - innerBottom[0]);
  assert.ok(soilR >= rAtSoil - 1e-9, `土面 ${soilR} 需盖到内壁 ${rAtSoil.toFixed(3)} 以上`);
  assert.ok(
    /tree\.position\.set\(spot\.x, FLOOR_Y \+ \(standY \+ 0\.29\) \* PROP_SCALE, spot\.z\)/.test(propsSrc),
    '树基与土面同步到 .29'
  );
  assert.ok(
    /M\.soil/.test(propsSrc) &&
      /#241a12/.test(fs.readFileSync(new URL('../../public/src/scene/env/materials.ts', import.meta.url), 'utf8'))
  );
});
test('大盆栽陶盆同样下挖: 内壁/盆底到 potH−.16 (.46), 不再被 latheGeo 自动封盖', () => {
  // plants.ts 的 latheGeo 会在 profile 末尾 r>0 时自动补 (0,last.y) 轴心点 → 旧 profile
  // 最后 [0.45,potH−.08] 会被封成 y=.54 的 celadon 平盖, 压住 y=.52 的土面。
  const block = /const potProfile: Array<\[number, number\]> = \[([\s\S]*?)\];/.exec(plantsSrc);
  assert.ok(block, '找不到大盆栽 potProfile');
  const texts = [...block![1].matchAll(/\[([^\],]+),([^\]]+)\]/g)].map((m) => [m[1].trim(), m[2].trim()]);
  const val = (e: string) =>
    e.trim() === 'potH' ? 0.62 : e.includes('potH') ? 0.62 - Number(e.split('-').pop()) : Number(e);
  const pairs = texts.map(([r, y]) => [val(r), val(y)]);
  const last = pairs[pairs.length - 1];
  assert.equal(last[0], 0, '末尾必须显式到轴心 (r=0), 才能让 latheGeo 不再自动封盖');
  assert.ok(Math.abs(last[1] - 0.46) < 1e-9, `内部盆底 y=${last[1]} 应为 .46`);
  assert.ok(Math.abs(Math.max(...pairs.map((p) => p[1])) - 0.62) < 1e-9, '盆沿顶仍 .62');
  // 在土面 y=.52 处内壁半径 .4425 → 土面半径 .46 必须 >= 它, 不留 celadon 环/盖
  const soilY = 0.52,
    soilR = 0.46;
  const a = pairs.find((p) => Math.abs(p[0] - 0.45) < 1e-9)!; // (.45,.54)
  const b = pairs.find((p) => Math.abs(p[0] - 0.42) < 1e-9 && p[1] < 0.5)!; // (.42,.46)
  const rAtSoil = a[0] + ((soilY - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
  assert.ok(soilR >= rAtSoil - 1e-9, `土面 ${soilR} 应盖到内壁 ${rAtSoil.toFixed(4)}`);
  assert.ok(/new THREE\.CircleGeometry\(0\.46/.test(plantsSrc));
  assert.ok(/soil\.position\.y = potH - 0\.1/.test(plantsSrc));
});
test('方位字/庄标收进 1.9–2.505 窄带, 不与新第 0 行弃牌重叠 (四家对称)', () => {
  const seatR = Number(/const SEAT_MARK_R = ([\d.]+);/.exec(marksSrc)![1]);
  const dealerR = Number(/const DEALER_MARK_R = ([\d.]+);/.exec(marksSrc)![1]);
  const seatS = Number(/const SEAT_MARK_SIZE = ([\d.]+);/.exec(marksSrc)![1]);
  const dealerS = Number(/const DEALER_MARK_SIZE = ([\d.]+);/.exec(marksSrc)![1]);
  const off = Number(/const DEALER_MARK_OFFSET = ([\d.]+);/.exec(marksSrc)![1]);
  assert.ok(seatR - seatS / 2 >= 1.9 - 1e-9, '方位字不得压骰盘铜围(1.9)');
  assert.ok(seatR + seatS / 2 <= DISCARD_LAYOUT.innerEdge + 1e-9, '方位字不得被第0行弃牌压');
  assert.ok(dealerR - dealerS / 2 >= 1.9 - 1e-9);
  assert.ok(dealerR + dealerS / 2 <= DISCARD_LAYOUT.innerEdge + 1e-9);
  assert.ok(seatS / 2 + dealerS / 2 < off, '庄标与方位字不相互重叠');
  assert.ok(off + dealerS / 2 < seatR + seatS / 2, '庄标仍靠近该座位');
  assert.ok(/DEALER_TANGENT/.test(marksSrc));
});
test('相机源码: layout.ts 三档默认值已按第六轮方案更新 (防回退)', () => {
  const src = fs.readFileSync(new URL('../../public/src/scene/env/layout.ts', import.meta.url), 'utf8');
  assert.ok(/dist: 21\.5,/.test(src) && /polarDeg: 39,/.test(src));
  assert.ok(/distMobile: 30\.5,/.test(src) && /polarDegMobile: 53,/.test(src));
  assert.ok(/distShort: 24,/.test(src) && /polarDegShort: 47,/.test(src));
  assert.ok(/maxPolar: Math\.PI \* 0\.37,/.test(src));
  assert.ok(/maxDist: 30,/.test(src));
});

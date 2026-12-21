// ============================================================
// test/r5-camera.test.ts — 第五轮：默认机位再抬高 + maxPolar 收紧到 66.6° (task-33)
//   · 第六轮更新: 桌面 polarDeg 41→39、maxDist 44→30 (视角更舒服/不能拉太远), 竖屏与短屏默认不动
//   · 默认三档 polarDeg 39/53/47，fov/dist/targetY/minDist 不动, maxPolar 保持 66.6°
//   · 根因回归：旧 maxPolar 88.2° 时桌面 camY 低于绒布(.4)；66.6° 时六视口仍见桌+手牌
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CAMERA } from '../../public/src/scene/env/layout.ts';

type Spec = { fov: number; dist: number; polar: number; targetY: number };
const D = (mode: 'desktop' | 'mobile' | 'short'): Spec =>
  mode === 'mobile'
    ? { fov: CAMERA.fovMobile, dist: CAMERA.distMobile, polar: CAMERA.polarDegMobile, targetY: CAMERA.targetYMobile }
    : mode === 'short'
      ? { fov: CAMERA.fovShort, dist: CAMERA.distShort, polar: CAMERA.polarDegShort, targetY: CAMERA.targetYShort }
      : { fov: CAMERA.fov, dist: CAMERA.dist, polar: CAMERA.polarDeg, targetY: CAMERA.targetY };
const VIEWS: Array<[string, number, number, 'desktop' | 'mobile' | 'short']> = [
  ['2040x1020@1.25', 2040, 1020, 'desktop'],
  ['1280x640@2', 1280, 640, 'desktop'],
  ['1280x800', 1280, 800, 'desktop'],
  ['1440x900', 1440, 900, 'desktop'],
  ['375x667', 375, 667, 'mobile'],
  ['812x375', 812, 375, 'short'],
];
function camFromDefault(spec: Spec, w: number, h: number) {
  const c = new THREE.PerspectiveCamera(spec.fov, w / h, 0.1, 200);
  const p = (spec.polar * Math.PI) / 180;
  c.position.set(0, spec.dist * Math.cos(p), spec.dist * Math.sin(p));
  c.lookAt(0, spec.targetY, 0);
  c.updateMatrixWorld();
  c.updateProjectionMatrix();
  return c;
}
/** OrbitControls 的极角是相对 controls.target 的 effective polar。 */
function orbitCam(spec: Spec, w: number, h: number, effDeg: number, R: number) {
  const c = new THREE.PerspectiveCamera(spec.fov, w / h, 0.1, 200);
  const p = (effDeg * Math.PI) / 180;
  c.position.set(0, spec.targetY + R * Math.cos(p), R * Math.sin(p));
  c.lookAt(0, spec.targetY, 0);
  c.updateMatrixWorld();
  c.updateProjectionMatrix();
  return c;
}
function sphere(spec: Spec) {
  const p = (spec.polar * Math.PI) / 180,
    y = spec.dist * Math.cos(p),
    hz = spec.dist * Math.sin(p);
  return { camY: y, R: Math.hypot(hz, y - spec.targetY), effDeg: (Math.atan2(hz, y - spec.targetY) * 180) / Math.PI };
}
type P = [number, number, number];
function box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): P[] {
  const o: P[] = [];
  for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) o.push([x, y, z]);
  return o;
}
const HAND: P[] = box(-5.73, 5.73, 0.4, 1.5, 8.95, 9.45);
const FAR_WALL: P[] = box(-6.92, 6.92, 0.4, 1.9, -7.85, -7.35);
const CENTER: P[] = [
  [0, 0.4, 0],
  [0, 1.2, 0],
];
function ndcRange(cam: THREE.Camera, pts: P[]) {
  let x0 = 9,
    x1 = -9,
    y0 = 9,
    y1 = -9;
  const out: number[] = [];
  for (const p of pts) {
    const v = new THREE.Vector3(...p).project(cam);
    x0 = Math.min(x0, v.x);
    x1 = Math.max(x1, v.x);
    y0 = Math.min(y0, v.y);
    y1 = Math.max(y1, v.y);
    if (Math.abs(v.x) > 1 || Math.abs(v.y) > 1) out.push(1);
  }
  return { x0, x1, y0, y1, out: out.length };
}

test('r5 相机默认参数 (第六轮更新): 三档 polar 39/53/47, maxPolar 0.37π=66.6°, minPolar 14.4°, maxDist 30', () => {
  assert.equal(CAMERA.polarDeg, 39);
  assert.equal(CAMERA.polarDegMobile, 53);
  assert.equal(CAMERA.polarDegShort, 47);
  assert.equal(CAMERA.maxPolar, Math.PI * 0.37);
  assert.equal(CAMERA.minPolar, Math.PI * 0.08);
  assert.equal(CAMERA.minDist, 9.5);
  assert.equal(CAMERA.maxDist, 30);
  assert.equal(CAMERA.dist, 21.5);
  assert.equal(CAMERA.distMobile, 30.5);
  assert.equal(CAMERA.distShort, 24);
  assert.equal(CAMERA.targetY, -3);
  assert.equal(CAMERA.targetYMobile, 5.2);
  assert.equal(CAMERA.targetYShort, -3.5);
  assert.equal(CAMERA.fov, 45);
  assert.equal(CAMERA.fovMobile, 74);
  assert.equal(CAMERA.fovShort, 60);
  assert.equal(CAMERA.maxDistMobile, 38);
  assert.equal(CAMERA.maxDistShort, 40);
});

test('r5 默认抬高 (第六轮累计): camY 16.709 / 18.355 / 16.368; 等效极角 34.47°/61.63°/41.46°', () => {
  const d = sphere(D('desktop')),
    m = sphere(D('mobile')),
    s = sphere(D('short'));
  assert.ok(Math.abs(d.camY - 16.709) < 0.003 && Math.abs(d.effDeg - 34.47) < 0.05, JSON.stringify(d));
  assert.ok(Math.abs(m.camY - 18.355) < 0.003 && Math.abs(m.effDeg - 61.628) < 0.05, JSON.stringify(m));
  assert.ok(Math.abs(s.camY - 16.368) < 0.003 && Math.abs(s.effDeg - 41.459) < 0.05, JSON.stringify(s));
  // 第二轮后的旧值再次核对 (用 true=当前 与旧值比较, 防空回退)
  assert.ok(d.camY > 21.5 * Math.cos((44 * Math.PI) / 180) + 0.7, '桌面 camY 应高于第二轮 15.466');
  assert.ok(m.camY > 30.5 * Math.cos((56 * Math.PI) / 180) + 1.2, '竖屏 camY 应高于第二轮 17.055');
  assert.ok(s.camY > 24 * Math.cos((51 * Math.PI) / 180) + 1.2, '短屏 camY 应高于第二轮 15.104');
  for (const mode of ['desktop', 'mobile', 'short'] as const) {
    const sp = sphere(D(mode));
    assert.ok(
      sp.effDeg < (CAMERA.maxPolar * 180) / Math.PI - 4,
      `${mode} 默认等效极角 ${sp.effDeg} 应留至少 4° 向下余量 (maxPolar 66.6°)`
    );
  }
});

test('r5 六视口默认: 自家手牌全在 NDC 内, 远墙/中庭在屏 (不改 fov 可读)', () => {
  for (const [id, w, h, mode] of VIEWS) {
    const c = camFromDefault(D(mode), w, h);
    const hand = ndcRange(c, HAND),
      far = ndcRange(c, FAR_WALL),
      center = ndcRange(c, CENTER);
    assert.equal(hand.out, 0, `${id} 手牌出画 ${JSON.stringify(hand)}`);
    assert.equal(far.out, 0, `${id} 远墙出画 ${JSON.stringify(far)}`);
    assert.equal(center.out, 0, `${id} 中庭出画`);
    assert.ok(hand.y0 > -1 && hand.y1 < 1 && hand.x0 > -1 && hand.x1 < 1, `${id} 手牌在视口内 ${JSON.stringify(hand)}`);
  }
});

test('r5 极限回归: 旧 88.2° 桌面 camY −2.254 低于绒布 .4; 新 66.6° 六视口全部仍见桌+自家手牌', () => {
  const ds = D('desktop');
  const Rold = 23.7496;
  const oldCamY = ds.targetY + Rold * Math.cos(Math.PI * 0.49);
  assert.ok(oldCamY < 0.4 && Math.abs(oldCamY + 2.254) < 0.02, `旧 88.2° camY=${oldCamY}`);
  for (const [id, w, h, mode] of VIEWS) {
    const spec = D(mode);
    const sp = sphere(spec);
    const maxP = CAMERA.maxPolar;
    const c = orbitCam(spec, w, h, (maxP * 180) / Math.PI, sp.R);
    const camY = spec.targetY + sp.R * Math.cos(maxP);
    assert.ok(camY > 0.4 + 1, `${id} 66.6° camY=${camY.toFixed(2)} 必须高于桌面`);
    const all = ndcRange(c, [...HAND, ...FAR_WALL, ...CENTER]);
    assert.equal(all.out, 0, `${id} 66.6° 时手牌/远墙/中庭出画 ${JSON.stringify(all)}`);
    assert.ok(all.y0 > -0.6 && all.y1 < 0.8, `${id} 66.6° 组合框应在中上部 (非桌裙画面) ${JSON.stringify(all)}`);
    const hand = ndcRange(c, HAND);
    assert.equal(hand.out, 0, `${id} 66.6° 自家手牌不可出画`);
  }
  // 旋转/缩放没有被禁用: 仍有正常的极角范围 (min 14.4° → max 66.6°), 距离上下限按第六轮收紧到 9.5–30。
  assert.ok((CAMERA.maxPolar * 180) / Math.PI - sphere(D('desktop')).effDeg > 20);
  assert.ok((CAMERA.maxPolar * 180) / Math.PI - (CAMERA.minPolar * 180) / Math.PI > 50);
  assert.equal(CAMERA.minDist, 9.5);
  assert.equal(CAMERA.maxDist, 30);
});

test('r5 source: init.ts 仍把 maxPolarAngle 接到 CAMERA.maxPolar, 无第二套松绑', async () => {
  const fs = await import('node:fs');
  const init = fs.readFileSync(new URL('../../public/src/scene/init.ts', import.meta.url), 'utf8');
  assert.ok(/controls\.maxPolarAngle = CAMERA\.maxPolar;/.test(init));
  assert.ok(!/maxPolarAngle\s*=\s*Math\.PI/.test(init), '不应在 init 里另写死更松的极角');
});

// ============================================================
// scene/river-guides.ts — 第三轮「四方归序」河界金线 (仅图样, 不改任何碰撞/位置)
// ------------------------------------------------------------
// 绒布原来是纯绿一张：中庭(骰盘+方位字)、四家牌河、牌墙之间没有“界”，
// 用户看到的是一堆白牌漂在绿海上。这里在绒布上铺极细、低对比的黄铜色线:
//   · 内环 r=2.49  (中庭/牌河分界, 宽 .035)
//   · 外环 r=7.30  (牌河/牌墙分界, 宽 .030; 墙内沿 7.35)
//   · 四角对角线 |along|=radial (从 2.50 到 7.30, 宽 .030) → 四家扇区分界,
//     与既有“对角扇区安全分界”重合, 谁家牌河一眼可辨。
// 高度 y=feltHeight+.012 (牌底 .4 之上、方位字 .415 之下), depthWrite:false:
// 牌盖在上面时线被牌的深度遮住, 只在牌与牌之间/空处露出。共 6 个极简 mesh。
// ============================================================
import * as THREE from 'three';
import { CFG } from '../constants.ts';
import { sceneRefs } from '../state/scene-refs.ts';

const GUIDE_COLOR = 0xd9b46e;
const GUIDE_OPACITY = 0.24;

export function buildRiverGuides(): void {
  const y = CFG.table.feltHeight + 0.012;
  const group = new THREE.Group();
  group.name = 'riverGuides';
  const material = new THREE.MeshBasicMaterial({
    color: GUIDE_COLOR,
    transparent: true,
    opacity: GUIDE_OPACITY,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const ring = (inner: number, outer: number) => {
    const geo = new THREE.RingGeometry(inner, outer, 96, 1);
    geo.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(geo, material);
    m.position.y = y;
    m.renderOrder = 1;
    return m;
  };
  group.add(ring(2.4725, 2.5075)); // 中庭 / 牌河
  group.add(ring(7.285, 7.315)); // 牌河 / 牌墙
  // 四角对角缝：从 r0 到 r1 的 45°/135°/225°/315° 四条斜线
  const r0 = 2.5075;
  const r1 = 7.285;
  const len = (r1 - r0) * Math.SQRT2;
  const mid = (r0 + r1) / 2;
  for (const deg of [45, 135, 225, 315]) {
    const a = (deg * Math.PI) / 180;
    const geo = new THREE.PlaneGeometry(len, 0.03);
    geo.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(geo, material);
    m.position.set(Math.cos(a) * mid, y, Math.sin(a) * mid);
    m.rotation.y = -a;
    m.renderOrder = 1;
    group.add(m);
  }
  sceneRefs.seatPivot!.add(group);
}

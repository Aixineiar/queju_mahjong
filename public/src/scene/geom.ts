// ============================================================
// scene/geom.ts — 场景几何工具箱 (全场景共用 · Lead 维护)
// ------------------------------------------------------------
// 建模精度基石。约定: 用「截面轮廓挤出」代替长方体堆叠, 用「车削/管道」
// 代替低分段圆柱, 用合并几何把 draw call 压回可控范围。
//
// 坐标约定 (非常重要, 所有建模代码必须遵守):
//   · 挤出类 (mouldingX / mouldingY / mouldingZ) 的截面轮廓 profile 为
//     [沿截面 x, 沿截面 y] 的折线 (单位 = 世界单位, 首尾自动闭合),
//     返回值已居中于原点、沿指定轴延伸。
//       mouldingX: 沿 +X 延伸, profile.x → +Z, profile.y → +Y
//       mouldingY: 沿 +Y 延伸, profile.x → +X, profile.y → +Z
//       mouldingZ: 沿 +Z 延伸, profile.x → +X, profile.y → +Y
//     墙面建模时统一在「墙局部系」里用 mouldingX (局部 +Z 指向房间内),
//     再由 group.rotation.y = frame.ry 摆到四面墙, 一份代码四处复用。
//   · 挤出面的 UV 由 three 的 WorldUVGenerator 生成, 单位是「世界单位」:
//     u = 截面坐标, v = 沿挤出轴的长度。所以贴图 repeat 需要按实际尺寸换算
//     (例如木纹沿长度方向 repeat.y = length / 2 表示每 2 单位重复一次)。
//   · 所有函数不写 scene、不改共享材质, 只返回几何/网格。
// ------------------------------------------------------------
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

export type Profile = Array<[number, number]>;
export type Pt3 = [number, number, number];

/** 合并若干几何 (自动丢弃空/无效项); 无有效输入返回 null */
export function mergeGeos(geos: Array<THREE.BufferGeometry | null | undefined>): THREE.BufferGeometry | null {
  const valid = geos.filter(Boolean) as THREE.BufferGeometry[];
  if (!valid.length) return null;
  if (valid.length === 1) return valid[0];
  const merged = mergeGeometries(valid);
  if (merged) for (const g of valid) g.dispose();
  return merged;
}

/** 合并几何并生成单个 mesh (材质共享, 不 clone) */
export function meshFromGeos(
  geos: Array<THREE.BufferGeometry | null | undefined>,
  mat: THREE.Material
): THREE.Mesh | null {
  const g = mergeGeos(geos);
  return g ? new THREE.Mesh(g, mat) : null;
}

/**
 * 截面轮廓 → 沿 +Z 挤出的几何 (居中于 Z)。
 * profile 为 [x, y] 折线, 自动闭合; 支持凹多边形 (Shape 三角剖分)。
 */
export function extrudeProfile(profile: Profile, length: number, opts: { curveSegments?: number } = {}) {
  const shape = new THREE.Shape();
  shape.moveTo(profile[0][0], profile[0][1]);
  for (let i = 1; i < profile.length; i++) shape.lineTo(profile[i][0], profile[i][1]);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: length,
    bevelEnabled: false,
    curveSegments: opts.curveSegments ?? 6,
  });
  geo.translate(0, 0, -length / 2);
  return geo;
}

/** 沿 +X 延伸的线脚 (profile.x → +Z, profile.y → +Y) */
export function mouldingX(profile: Profile, length: number, mat: THREE.Material) {
  const geo = extrudeProfile(profile, length);
  geo.rotateY(-Math.PI / 2);
  return new THREE.Mesh(geo, mat);
}

/** 沿 +Y 延伸的线脚/立柱 (profile.x → +X, profile.y → +Z) */
export function mouldingY(profile: Profile, length: number, mat: THREE.Material) {
  const geo = extrudeProfile(profile, length);
  geo.rotateX(Math.PI / 2);
  return new THREE.Mesh(geo, mat);
}

/** 沿 +Z 延伸的线脚 (profile.x → +X, profile.y → +Y) */
export function mouldingZ(profile: Profile, length: number, mat: THREE.Material) {
  return new THREE.Mesh(extrudeProfile(profile, length), mat);
}

/**
 * 车削回转体。profile 自下而上 ([半径, 高度]), 会自动补 0 半径端点封口,
 * 保证法线朝向正确 (three 的 Lathe 面法线由轮廓切线推导, 必须 y 递增)。
 */
export function lathe(profile: Profile, segments: number, mat: THREE.Material, opts: { cap?: boolean } = {}) {
  const pts: THREE.Vector2[] = [];
  const cap = opts.cap !== false;
  const first = profile[0];
  const last = profile[profile.length - 1];
  if (cap && first[0] > 1e-5) pts.push(new THREE.Vector2(0, first[1]));
  for (const [r, y] of profile) pts.push(new THREE.Vector2(Math.max(0, r), y));
  if (cap && last[0] > 1e-5) pts.push(new THREE.Vector2(0, last[1]));
  const geo = new THREE.LatheGeometry(pts, segments);
  return new THREE.Mesh(geo, mat);
}

/** 空间曲线管道 (枝条/藤蔓/电线/提梁): 通过 CatmullRom 平滑点串 */
export function tube(
  points: Pt3[],
  radius: number,
  mat: THREE.Material,
  opts: { segments?: number; radial?: number; taper?: number } = {}
) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
  const geo = new THREE.TubeGeometry(curve, opts.segments ?? 24, radius, opts.radial ?? 8, false);
  return new THREE.Mesh(geo, mat);
}

/** 圆角矩形 Shape (中心在原点) */
export function roundedRectShape(w: number, h: number, r: number) {
  const s = new THREE.Shape();
  const hw = w / 2;
  const hh = h / 2;
  const rr = Math.min(r, hw, hh);
  s.moveTo(-hw + rr, -hh);
  s.lineTo(hw - rr, -hh);
  s.absarc(hw - rr, -hh + rr, rr, -Math.PI / 2, 0, false);
  s.lineTo(hw, hh - rr);
  s.absarc(hw - rr, hh - rr, rr, 0, Math.PI / 2, false);
  s.lineTo(-hw + rr, hh);
  s.absarc(-hw + rr, hh - rr, rr, Math.PI / 2, Math.PI, false);
  s.lineTo(-hw, -hh + rr);
  s.absarc(-hw + rr, -hh + rr, rr, Math.PI, Math.PI * 1.5, false);
  s.closePath();
  return s;
}

/**
 * 起鼓池板 (raised panel): 圆角矩形 + 斜坡倒角, 厚度沿 +Z。
 * 用于墙裙池板/柜门/屏风芯板 —— 比平板多一圈真实高光, 是"线脚感"的关键。
 */
export function raisedPanel(w: number, h: number, thickness: number, bevel: number, radius = 0.05) {
  const shape = roundedRectShape(w - bevel * 2, h - bevel * 2, radius);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness - bevel,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: 0,
    bevelSegments: 2,
    curveSegments: 4,
  });
  // 起鼓面朝 +Z: 挤出方向本身即 +Z, 把整体居中到板厚中点
  geo.translate(0, 0, -(thickness - bevel) / 2);
  return geo;
}

/**
 * 格栅 (窗棂/屏门/柜门): 在 XY 平面内生成 w×h 的格栅几何, 厚度沿 Z。
 * 竖棂 cols+1 根 + 横棂 rows+1 根, 棂条截面 barW × depth, 交叉处自然重叠。
 * 可选外框 (frameW>0) —— 外框与内棂合并为同一几何, 一次 draw call。
 */
export function latticeGeometry(
  w: number,
  h: number,
  cols: number,
  rows: number,
  barW: number,
  depth: number,
  frameW = 0
) {
  const geos: THREE.BufferGeometry[] = [];
  const push = (bw: number, bh: number, bd: number, x: number, y: number) => {
    const g = new THREE.BoxGeometry(bw, bh, bd);
    g.translate(x, y, 0);
    geos.push(g);
  };
  const innerW = w - frameW * 2;
  const innerH = h - frameW * 2;
  for (let i = 0; i <= cols; i++) {
    const x = -innerW / 2 + (i / cols) * innerW;
    push(barW, innerH, depth, x, 0);
  }
  for (let j = 0; j <= rows; j++) {
    const y = -innerH / 2 + (j / rows) * innerH;
    push(innerW, barW, depth, 0, y);
  }
  if (frameW > 0) {
    push(w, frameW, depth * 1.35, 0, h / 2 - frameW / 2);
    push(w, frameW, depth * 1.35, 0, -h / 2 + frameW / 2);
    push(frameW, h, depth * 1.35, -w / 2 + frameW / 2, 0);
    push(frameW, h, depth * 1.35, w / 2 - frameW / 2, 0);
  }
  return mergeGeos(geos)!;
}

/** 环形带 (灯箍/桌沿包边/盘口): 沿 Y 轴的圆环实体 */
export function ringBand(rInner: number, rOuter: number, h: number, segments: number) {
  const s = new THREE.Shape();
  s.absarc(0, 0, rOuter, 0, Math.PI * 2, false);
  const hole = new THREE.Path();
  hole.absarc(0, 0, rInner, 0, Math.PI * 2, true);
  s.holes.push(hole);
  const geo = new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: false, curveSegments: segments });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, h / 2, 0);
  return geo;
}

/** 圆角盒几何 (不建 mesh, 便于合并) */
export function rboxGeo(w: number, h: number, d: number, r: number, seg = 2) {
  return new RoundedBoxGeometry(w, h, d, seg, r);
}

/** 按变换矩阵数组生成 InstancedMesh (叶团/铆钉/椽头等大量重复小件) */
export function instanced(geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[]) {
  const im = new THREE.InstancedMesh(geo, mat, mats.length);
  for (let i = 0; i < mats.length; i++) im.setMatrixAt(i, mats[i]);
  im.instanceMatrix.needsUpdate = true;
  im.frustumCulled = false;
  return im;
}

/** 由位置/缩放/旋转快速构造矩阵 (instanced 用) */
export function trs(x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, ry = 0, rx = 0, rz = 0) {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ'));
  m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz));
  return m;
}

/** 递归设置投影/接收阴影标记 (只对 Mesh 生效, 跳过 Sprite/Points/Line) */
export function setShadowFlags(obj: THREE.Object3D, cast: boolean, receive: boolean) {
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.castShadow = cast;
    m.receiveShadow = receive;
  });
}

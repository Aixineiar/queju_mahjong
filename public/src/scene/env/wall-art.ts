// ============================================================
// scene/env/wall-art.ts — 墙面字画 (中央横卷) 与挂绳
// ------------------------------------------------------------
// 结构: 每面墙 = 中央横卷 (山水长卷) 1300 × 570 mm, 中心高 1580 mm。
// 全部按 ART 锚点定位 (layout.ts 是唯一数值源), 一份代码四面墙复用。
//
// 为什么没有两侧立轴: 房间按真实尺寸重排后墙只有 3780 mm, 两扇 850 mm 格栅窗
// 之间的净宽 1240 mm —— 横卷本身就占满, 塞不下"两侧立轴"(立轴要 500 mm 宽)。
// 立轴代码保留 (ART.sideScale > 0 时才生成), 换更大房间时可直接启用。
//
// 墙面局部系 (与 layout.ts / room.ts 一致):
//   group.position = (frame.x, FLOOR_Y, frame.z), group.rotation.y = frame.ry
//   → 局部 +Z = 房间内侧, 局部 +X = 沿墙, 局部 y = 相对地板高度。
//   构件先在局部系里建, 再把「墙矩阵」烘进几何 —— 这样四面墙的同类件
//   能合并成同一个 mesh, 全部字画只占 7 个 draw call。
//
// 贴图比例 (tex.ts, 千万别贴反):
//   横卷 Tex.makeInkPainting()  1024×448 (横) → 画面 1300 × 570 mm, 比例 2.28 ✓
//   立轴 Tex.makeScroll()        256×1024 (竖) → 画心 297 × 1190 mm, 比例 0.25 ✓
//   两者都按 layout.ts 的 ART.scrollW/scrollH 与 sideScale 等比换算, 不做拉伸。
// ------------------------------------------------------------
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Tex } from '../../tex.ts';
import { M } from './materials.ts';
import { ART, FLOOR_Y, WALL_FRAMES } from './layout.ts';
import type { WallFrame } from './layout.ts';

// ------------------------------------------------------------
// 局部工具
// ------------------------------------------------------------

/**
 * 统一转非索引再合并。
 * 坑: ExtrudeGeometry (geom.ts 的挤出线脚) 是非索引的, 而 Plane/Lathe/Cylinder
 * 是索引的 —— 直接 mergeGeometries 会因 index 属性不一致返回 null (已实测)。
 */
function mergeAll(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (!geos.length) return null;
  const norm: THREE.BufferGeometry[] = [];
  for (const g of geos) {
    if (g.index) {
      const n = g.toNonIndexed();
      g.dispose();
      norm.push(n);
    } else {
      norm.push(g);
    }
  }
  if (norm.length === 1) return norm[0];
  const merged = mergeGeometries(norm);
  for (const g of norm) if (g !== merged) g.dispose();
  return merged;
}

/**
 * 按材质分桶收集几何 → 每材质合并成 1 个 mesh。
 * 支持矩阵栈: pushMatrix 之后的 add 都会先烘进当前矩阵 (墙面局部系 → 世界系)。
 */
class Batch {
  private buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private m: THREE.Matrix4 | null = null;

  setMatrix(m: THREE.Matrix4 | null) {
    this.m = m;
  }
  add(mat: THREE.Material, geo: THREE.BufferGeometry) {
    if (this.m) geo.applyMatrix4(this.m);
    const arr = this.buckets.get(mat);
    if (arr) arr.push(geo);
    else this.buckets.set(mat, [geo]);
  }
  flush(env: THREE.Group) {
    for (const [mat, geos] of this.buckets) {
      const merged = mergeAll(geos);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, mat);
      // 字画是薄片贴墙构件: 投影收益极低, 且会让阴影 pass 多扫一堆三角形
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      env.add(mesh);
    }
    this.buckets.clear();
  }
}

/** 墙面局部系 → 世界矩阵 (T·R, 无缩放) */
function wallMatrix(f: WallFrame): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(f.x, FLOOR_Y, f.z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, f.ry, 0)),
    new THREE.Vector3(1, 1, 1)
  );
}

/** 沿局部 X 轴的圆杆 (轴杆/天杆/地杆), 中心在原点 */
function rodGeoX(len: number, r: number, radial = 10): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, len, radial, 1, false);
  g.rotateZ(Math.PI / 2);
  return g;
}

/**
 * 轴头 (车削纺锤形): 沿 +X 生长, 根部在 x=0。
 * profile 自下而上 (半径, 高度), 高度方向旋转到 +X。
 */
function finialGeo(r: number, len: number, seg = 12): THREE.BufferGeometry {
  const profile: Array<[number, number]> = [
    [0.0, 0.0],
    [r * 0.92, 0.0],
    [r, len * 0.16],
    [r * 1.18, len * 0.36],
    [r * 0.72, len * 0.62],
    [r * 0.4, len * 0.84],
    [r * 0.16, len],
    [0.0, len],
  ];
  const pts = profile.map(([rr, yy]) => new THREE.Vector2(Math.max(0, rr), yy));
  const g = new THREE.LatheGeometry(pts, seg);
  g.rotateZ(-Math.PI / 2); // 车削轴 +Y → +X
  return g;
}

/** 任意两点之间的细圆杆 (挂绳) */
function cordGeo(a: [number, number, number], b: [number, number, number], r: number, radial = 4) {
  const A = new THREE.Vector3(a[0], a[1], a[2]);
  const B = new THREE.Vector3(b[0], b[1], b[2]);
  const d = new THREE.Vector3().subVectors(B, A);
  const len = d.length();
  const g = new THREE.CylinderGeometry(r, r, len, radial, 1, false);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  g.applyQuaternion(q);
  g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2);
  return g;
}

// ------------------------------------------------------------
// 画心材质 (Tex 有贴图但 M 里没有对应键 → 这里建并缓存)
//   锦缎装裱直接用 M.silk (真丝 sheen 材质, 正好是绫边的质感)
// ------------------------------------------------------------
interface ArtMats {
  ink: THREE.MeshStandardMaterial;
  scroll: THREE.MeshStandardMaterial;
}
let _artMats: ArtMats | null = null;
function artMats(): ArtMats {
  if (_artMats) return _artMats;
  _artMats = {
    // 画心: 微光泽绢面 (roughness 0.82 → 不反光抢戏, 但比纯漫反射有"绢"感)
    ink: new THREE.MeshStandardMaterial({
      map: Tex.makeInkPainting(),
      roughness: 0.82,
      metalness: 0,
      envMapIntensity: 0.35,
    }),
    scroll: new THREE.MeshStandardMaterial({
      map: Tex.makeScroll(),
      roughness: 0.8,
      metalness: 0,
      envMapIntensity: 0.35,
    }),
  };
  return _artMats;
}

// ------------------------------------------------------------
// 单个构件 (全部返回局部系几何, 由 Batch 统一烘矩阵 + 合批)
// ------------------------------------------------------------

/**
 * 离墙距离分三层, 避免共面闪烁。房间放大到真实尺度后, 每层间距按毫米重标:
 * 装裱绫边离墙 19 mm, 画心 27 mm, 轴杆 35 mm, 挂绳贴墙 22 mm。
 */
const Z_MOUNT = 0.55;
const Z_CORE = 0.78;
const Z_ROD = 1.0;
const Z_CORD = 0.62;

/** 横卷: 装裱绫边 + 画面 + 上下轴杆 + 车削轴头 + 挂绳 */
function addHorizontalScroll(batch: Batch, mats: ArtMats, w: number, h: number, cy: number): void {
  // 装裱绫边: 四周各出 85 / 125 mm (真实立轴装裱比例)
  const mountW = w + 2.4;
  const mountH = h + 3.6;

  const mount = new THREE.PlaneGeometry(mountW, mountH);
  mount.translate(0, cy, Z_MOUNT);
  batch.add(M.silk, mount);

  const core = new THREE.PlaneGeometry(w, h);
  core.translate(0, cy, Z_CORE);
  batch.add(mats.ink, core);

  // 上下轴杆 (略长于装裱), 两端车削轴头
  const rodLen = mountW;
  const rodR = 0.5; // 直径 35 mm 的轴杆
  const rodY = mountH / 2 + 0.35;
  for (const sy of [1, -1]) {
    const y = cy + sy * rodY;
    const rod = rodGeoX(rodLen, rodR);
    rod.translate(0, y, Z_ROD);
    batch.add(M.rosewoodDark, rod);
    for (const sx of [1, -1]) {
      const fin = finialGeo(rodR * 1.15, 1.5, 12);
      if (sx < 0) fin.rotateY(Math.PI); // 左端翻转到 -X
      fin.translate(sx * (rodLen / 2), y, Z_ROD);
      batch.add(M.brass, fin);
    }
  }

  // 挂绳: 从上轴杆两端收拢到墙上一个挂点 (倒 V)
  const topY = cy + rodY;
  const hookY = topY + 4.2;
  for (const sx of [1, -1]) {
    batch.add(M.lanternFrame, cordGeo([sx * 12.5, topY, Z_CORD], [0, hookY, Z_CORD], 0.12));
  }
  const hook = new THREE.SphereGeometry(0.26, 6, 5);
  hook.translate(0, hookY, Z_CORD);
  batch.add(M.brass, hook);
}

/** 立轴: 装裱 + 画心 + 天杆/地杆 (粗细有别) + 玉轴头 + 挂绳 */
function addVerticalScroll(batch: Batch, mats: ArtMats, cx: number, cy: number, scale: number): void {
  const w = 8.5 * scale;
  const h = 34 * scale;
  const mountW = w + 1.6;
  const mountH = h + 1.2;

  const mount = new THREE.PlaneGeometry(mountW, mountH);
  mount.translate(cx, cy, Z_MOUNT);
  batch.add(M.silk, mount);

  const core = new THREE.PlaneGeometry(w, h);
  core.translate(cx, cy, Z_CORE);
  batch.add(mats.scroll, core);

  const rodLen = mountW + 2.0;
  const topY = cy + mountH / 2 + 0.5;
  const botY = cy - mountH / 2 - 0.5;
  // 天杆细 / 地杆粗 —— 立轴最典型的比例特征 (地杆要卷画幅)
  const rodSpecs: Array<[number, number, number]> = [
    [topY, 0.35, 1.0],
    [botY, 0.5, 1.22],
  ];
  for (const [y, r, k] of rodSpecs) {
    const rod = rodGeoX(rodLen, r, 10);
    rod.translate(cx, y, Z_ROD);
    batch.add(M.rosewoodDark, rod);
    for (const sx of [1, -1]) {
      const fin = finialGeo(r * 1.3 * k, 1.3, 10);
      if (sx < 0) fin.rotateY(Math.PI);
      fin.translate(cx + sx * (rodLen / 2), y, Z_ROD);
      batch.add(M.celadon, fin); // 青玉轴头
    }
  }

  const hookY = topY + 3.6;
  for (const sx of [1, -1]) {
    batch.add(M.lanternFrame, cordGeo([cx + sx * 4.2, topY, Z_CORD], [cx, hookY, Z_CORD], 0.11));
  }
  const hook = new THREE.SphereGeometry(0.24, 6, 5);
  hook.translate(cx, hookY, Z_CORD);
  batch.add(M.brass, hook);
}

// ------------------------------------------------------------
// 对外入口
// ------------------------------------------------------------
/**
 * 四面墙字画: 每面墙 中央横卷 + 两侧立轴。
 * 全部构件按材质合批 (7 个材质 → 7 个 mesh), 跨墙同类件也合到同一 mesh。
 */
export function buildWallArt(env: THREE.Group): void {
  const mats = artMats();
  const batch = new Batch();
  for (const f of WALL_FRAMES) {
    const art = ART.find((a) => a.frame.side === f.side);
    if (!art) continue;
    // 构件在墙面局部系建好, 由 Batch 的矩阵栈烘到世界系
    batch.setMatrix(wallMatrix(f));
    addHorizontalScroll(batch, mats, art.scrollW, art.scrollH, art.centerY);
    // 3.78 m 墙面被两扇窗 + 中央横卷占满, 两侧立轴已取消 (sideScale = 0)
    if (art.sideScale > 0) {
      for (const sx of [1, -1]) {
        addVerticalScroll(batch, mats, sx * art.sideOffset, art.centerY, art.sideScale);
      }
    }
  }
  batch.setMatrix(null);
  batch.flush(env);
}

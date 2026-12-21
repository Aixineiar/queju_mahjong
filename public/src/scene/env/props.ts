// ============================================================
// scene/env/props.ts — 家具道具
//   屏风 / 茶席 / 圆凳 / 盆景几 / 矮柜 / 香几 / 落地行灯 / 大盆栽 /
//   宫灯吊灯 / 四角宫灯 / 假接触阴影
// ------------------------------------------------------------
// 【尺度说明 · 2026-10 比例重规划】
// 本文件里的家具模型全部在**家具局部系**里手写, 1 局部单位 ≈ 290 mm
// (例: 茶席桌面 2.9 局部单位 = 840 mm 见方, 高 2.05 = 595 mm)。
// 世界系 (1 单位 = 35 mm, 见 layout.ts 头注) 摆放时统一乘 PROP_SCALE (8.3),
// 于是所有家具一次性地回到真实尺寸, 不用逐个数改写。
//   · 几何 UV 同步乘 1/PROP_SCALE (Batch.uvK), 木纹/瓷釉的世界密度才不会被拉粗 8 倍;
//   · 圆凳是唯一例外: 凳面直径要 340 mm、坐高 450 mm, 用独立的 XZ/Y 倍率;
//     它的车削件 UV 也不能走 uvK (角度参数乘缩放必然错缝), 改用 wrapLatheU /
//     latheHeightV / planarUV 按世界周长与高度重算 —— 见 §3 圆凳的注释。
//   · 植物 (plants.ts) 是独立 Group, 由调用方直接给 scale。
//
// 建模总原则 (对应契约"不要用长方体堆叠"):
//   · 台面: 挤出线脚 (冰盘沿截面 profile)。两个正交挤出体求并集 ——
//     一个负责左右两边线脚, 另一个负责前后两边, 彼此把对方的平端面埋进
//     自己实体里, 于是四面都是线脚且看不到拼缝。
//   · 束腰: 四面凹腰线脚 (waistGeos), 外表面比台面内收, 形成"冰盘沿→束腰→牙板"
//     的经典三段式。
//   · 腿: 三弯腿 (cabriole) 用锥度管道 taperedTubeGeo 走 S 形曲线 ——
//     膝部外鼓、中部内收、足端外翻。这是中式家具与"直圆柱腿"的分水岭。
//   · 牙板: Shape + quadraticCurveTo 做壸门曲线后挤出薄板, 不是矩形板。
//   · 环形枨: geom.ringBand; 铜足箍: 小 ringBand。
//   · 茶具: 全部车削 (lathe)。壶嘴/壶把用锥度管道; 品茗杯是薄壁开腔
//     (外壁上行 → 口沿 → 内壁下行 → 杯心), 法线由轮廓切线推导, 内壁朝内。
//   · 植物: 见 plants.ts (alphaTest 叶卡 + instanced 叶团 + 弯曲枝干)。
//
// 坐标系: 每件家具先在「局部系」建模 (原点在地面中心), 再用 Batch.push
//         乘上落位矩阵 (FURNITURE 锚点), 于是跨家具的同材质几何仍能合并。
//
// 性能: 全场景家具共用一个 Batch —— 按材质分桶, 同材质几何全部合并成 1 个
//       mesh, 于是几十件家具只有约 11 次 draw call。灯笼类需要单独成组注册
//       俯视淡出, 因此各自独立 Batch。总 mesh 数 ~46 (预算 120)。
//       移动端: 屏风 6→4 扇, 跳过落地行灯与香几, 叶团减半 (plants 内部处理)。
// ------------------------------------------------------------
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Tex } from '../../tex.ts';
import { IS_MOBILE } from '../../constants.ts';
import { M } from './materials.ts';
import {
  FURNITURE,
  PROP_SCALE,
  RUG,
  SCREEN_PANEL,
  SCREEN_PANELS,
  PENDANT,
  PENDANT_LIGHT_Y,
  HANGING_LANTERNS,
  HANGING_LANTERN,
  FLOOR_Y,
  CEIL_Y,
  cm,
} from './layout.ts';
import type { Profile, Pt3 } from '../geom.ts';
import { extrudeProfile, raisedPanel, ringBand, trs } from '../geom.ts';
import { blobShadow, glowSprite } from '../shared.ts';
import { registerOverheadGroup } from '../overhead.ts';
import { makeBonsaiTree, makePottedPlant, taperedTubeGeo } from './plants.ts';
import { lanternParts } from './lantern.ts';

const DESKTOP = !IS_MOBILE;

// ============================================================
// 几何批处理 (按材质分桶 → 每材质 1 个 mesh)
// ============================================================
/**
 * 统一转非索引后合并。
 * 坑: ExtrudeGeometry (挤出线脚/牙板) 是非索引的, Lathe/Cylinder/Plane 是索引的,
 * 直接 mergeGeometries 会因 index 属性不一致返回 null (已实测验证)。
 */
function mergeAll(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (!geos.length) return null;
  const norm: THREE.BufferGeometry[] = [];
  for (const g of geos) {
    if (g.index) {
      const n = g.toNonIndexed();
      g.dispose();
      norm.push(n);
    } else norm.push(g);
  }
  if (norm.length === 1) return norm[0];
  const merged = mergeGeometries(norm);
  for (const g of norm) if (g !== merged) g.dispose();
  return merged;
}

/**
 * 材质分桶收集器 + 矩阵栈。
 * push(m) 之后的 add 都会先乘上 m —— 于是"局部坐标建模 + 一次摆位"两不误,
 * 而且跨家具的同材质几何仍能合并到同一个 mesh。
 */
class Batch {
  private buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private stack: THREE.Matrix4[] = [new THREE.Matrix4()];
  cast = false;
  receive = false;
  /**
   * UV 密度补偿 (默认 1)。家具几何被 PROP_SCALE 放大后, 若不改 UV, 贴图会跟着
   * 放粗 8 倍; 这里在入桶时把 UV 乘 1/PROP_SCALE, 让木纹/瓷釉保持真实的物理密度。
   * ⚠ 只适用于「UV 与世界尺度成比例」的几何 (方块/挤出体/管道)。车削体的 u 是
   * 角度参数, 乘任何缩放系数都会在 0/1 接缝处错位 —— 那类几何请用 wrapLatheU
   * 自己算 UV, 并把 uvK 临时置 1。
   */
  uvK = 1;

  private get top() {
    return this.stack[this.stack.length - 1];
  }
  push(m: THREE.Matrix4) {
    this.stack.push(this.top.clone().multiply(m));
  }
  pop() {
    if (this.stack.length > 1) this.stack.pop();
  }
  add(mat: THREE.Material, geo: THREE.BufferGeometry) {
    if (this.stack.length > 1) geo.applyMatrix4(this.top);
    if (this.uvK !== 1) {
      const uv = geo.attributes.uv as THREE.BufferAttribute | undefined;
      if (uv) {
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * this.uvK, uv.getY(i) * this.uvK);
        uv.needsUpdate = true;
      }
    }
    const arr = this.buckets.get(mat);
    if (arr) arr.push(geo);
    else this.buckets.set(mat, [geo]);
  }
  /** 合并并挂到 target 下, 返回生成的 mesh 数 */
  flush(target: THREE.Group): number {
    let n = 0;
    for (const [mat, geos] of this.buckets) {
      const merged = mergeAll(geos);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = this.cast;
      mesh.receiveShadow = this.receive;
      target.add(mesh);
      n++;
    }
    this.buckets.clear();
    return n;
  }
}

// ============================================================
// 几何工具
// ============================================================

/** 车削几何 (不建 mesh, 便于合批)。profile 自下而上 [半径, 高度], 自动封口。 */
function latheGeo(profile: Profile, segments: number): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  const first = profile[0];
  const last = profile[profile.length - 1];
  if (first[0] > 1e-5) pts.push(new THREE.Vector2(0, first[1]));
  for (const [r, y] of profile) pts.push(new THREE.Vector2(Math.max(0, r), y));
  if (last[0] > 1e-5) pts.push(new THREE.Vector2(0, last[1]));
  return new THREE.LatheGeometry(pts, segments);
}

/** 取材质的贴图 repeat (无贴图当 1,1) */
function texRepeat(mat: THREE.Material): [number, number] {
  const t = (mat as THREE.MeshPhysicalMaterial).map;
  return t ? [t.repeat.x || 1, t.repeat.y || 1] : [1, 1];
}

/**
 * 车削件的「整圈 U」: 让 u 绕圆周正好走整数张贴图。
 *
 * LatheGeometry 的 u 是角度参数 (0..1 = 一整圈), 与半径无关。直接乘 Batch.uvK
 * (或任何"按物体缩放补偿"的系数) 会同时犯两个错:
 *   1. 一圈只铺 0.18 张图 → 接缝处 u 从 0.18 跳回 0, 木纹错位成一条硬缝
 *      (圆凳鼓身"贴图衔接"问题的根因);
 *   2. 同一张图被横向拉宽 5 倍 → 木纹糊成团块, 看不出纹理走向。
 * 这里按世界周长反算圈数并取整, 接缝两侧采到同一列像素; 木纹密度用 TILE 校准。
 *
 * @param circumference 该件在**世界**尺度下的周长
 * @param tile          一张贴图覆盖的世界尺度 (12 单位 ≈ 420 mm, 与家具木纹对齐)
 */
function wrapLatheU(geo: THREE.BufferGeometry, circumference: number, mat: THREE.Material, tile = 12): void {
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  if (!uv) return;
  const [rx] = texRepeat(mat);
  const n = Math.max(1, Math.round(circumference / tile));
  const uMax = n / rx;
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * uMax);
  uv.needsUpdate = true;
}

/** 车削件的 V 改按世界高度铺 (原生 v 是轮廓点序号, 小件会被拉出横向条纹) */
function latheHeightV(geo: THREE.BufferGeometry, yScale: number, mat: THREE.Material, tile = 12): void {
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const pos = geo.attributes.position as THREE.BufferAttribute;
  if (!uv || !pos) return;
  const [, ry] = texRepeat(mat);
  const k = yScale / (tile * ry);
  for (let i = 0; i < uv.count; i++) uv.setY(i, pos.getY(i) * k);
  uv.needsUpdate = true;
}

/** 平面 UV (顶视投影): 给近乎水平的圆盘用, 避免车削 UV 在圆心挤出同心圆环 */
function planarUV(geo: THREE.BufferGeometry, xzScale: number, mat: THREE.Material, tile = 4): void {
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const pos = geo.attributes.position as THREE.BufferAttribute;
  if (!uv || !pos) return;
  const [rx, ry] = texRepeat(mat);
  const kx = xzScale / (tile * rx);
  const kz = xzScale / (tile * ry);
  for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i) * kx, pos.getZ(i) * kz);
  uv.needsUpdate = true;
}

/** 沿 +Z 挤出的线脚 (profile.x → +X, profile.y → +Y) */
function mouldGeoZ(profile: Profile, len: number) {
  return extrudeProfile(profile, len);
}
/** 沿 +X 挤出的线脚 (profile.x → +Z, profile.y → +Y) */
function mouldGeoX(profile: Profile, len: number) {
  const g = extrudeProfile(profile, len);
  g.rotateY(-Math.PI / 2);
  return g;
}
/** 沿 +Y 挤出的线脚/立柱 (profile.x → +X, profile.y → +Z) */
function mouldGeoY(profile: Profile, len: number) {
  const g = extrudeProfile(profile, len);
  g.rotateX(Math.PI / 2);
  return g;
}

/**
 * geom.ringBand 的 y 范围是 [h/2, 1.5h] (内部多平移了 h/2, 已实测),
 * 这里统一补偿成 [0, h], 让"放在某个面上"的语义直观。
 */
function ringAt(rInner: number, rOuter: number, h: number, seg: number): THREE.BufferGeometry {
  const g = ringBand(rInner, rOuter, h, seg);
  g.translate(0, -h / 2, 0);
  return g;
}

/**
 * 倒角矩形木条截面 (宽 w, 厚 d)。
 * 注意: 挤出时 profile.x / profile.y 映射到哪两个世界轴取决于朝向 ——
 *   mouldGeoY (立柱): profile.x → X (宽), profile.y → Z (厚)
 *   mouldGeoX (横枨): profile.x → Z (厚), profile.y → Y (高)
 * 所以调用方要按「该朝向下的 (宽, 厚)」顺序传参, 不能一律传同一个数,
 * 否则立起来是扁的、横过来是厚的。
 */
function rectProfile(w: number, d: number): Profile {
  const hw = w / 2;
  const hd = d / 2;
  const c = Math.min(hw, hd) * 0.42;
  return [
    [-hw, -hd + c],
    [-hw + c, -hd],
    [hw - c, -hd],
    [hw, -hd + c],
    [hw, hd - c],
    [hw - c, hd],
    [-hw + c, hd],
    [-hw, hd - c],
  ];
}

/**
 * 冰盘沿台面截面 (半宽 half, 厚 thick): y=0 为底面, y=thick 为顶面。
 * 形体: 底沿内收 (下沿让光) → 中部外鼓 (冰盘沿的"鼓") → 顶边小倒棱。
 */
function topProfile(half: number, thick: number): Profile {
  const e = Math.min(0.1, half * 0.14);
  return [
    [-half + e * 0.55, 0],
    [half - e * 0.55, 0],
    [half - e * 0.2, thick * 0.24],
    [half, thick * 0.55],
    [half - e * 0.25, thick * 0.84],
    [half - e * 0.7, thick],
    [-half + e * 0.7, thick],
    [-half + e * 0.25, thick * 0.84],
    [-half, thick * 0.55],
    [-half + e * 0.2, thick * 0.24],
  ];
}

/**
 * 冰盘沿方形台面几何: 顶面 y=0, 向下 thick (调用方按台面高度平移)。
 * 两个正交挤出体求并集 —— 沿 Z 挤出的管左右两边, 沿 X 挤出的管前后两边。
 */
function tableTopGeo(w: number, d: number, thick: number): THREE.BufferGeometry {
  const a = mouldGeoZ(topProfile(w / 2, thick), d);
  const b = mouldGeoX(topProfile(d / 2, thick), w);
  // ⚠ 两个挤出体的**顶面都铺满整个台面** (截面从 -half 到 +half 全是厚面),
  // 直接合并 → 整块桌面是两张共面的面片, 深度值完全相等。静止时固定一方胜出
  // 看不出问题, 一转动视角两者交替胜出: 木纹在两种 UV 方向之间来回跳 ——
  // 这就是"桌面在闪 / 贴图穿模"的真正原因。
  // 把 b 整体下移 0.03 单位 (≈1 mm), 让 a 稳定成为可见顶面, 1 mm 的台阶在
  // 3.8 m 的视距下不可见。
  b.translate(0, -0.03, 0);
  const merged = mergeAll([a, b])!;
  merged.translate(0, -thick, 0);
  return merged;
}

/** 束腰截面: x = 从内表面向外, y = 高度; 中部内凹 (束腰的"收") */
function waistProfile(depth: number, h: number): Profile {
  return [
    [0, 0],
    [depth, 0],
    [depth * 0.66, h * 0.32],
    [depth * 0.66, h * 0.68],
    [depth, h],
  ];
}

/**
 * 四面束腰线脚 (4 段挤出体, 角落自然交叠)。
 * @param inset 内表面到中心轴的距离; 外表面落在 inset + depth
 * @param y0    束腰底面的局部高度
 */
function waistGeos(inset: number, depth: number, h: number, y0: number): THREE.BufferGeometry[] {
  const p = waistProfile(depth, h);
  const len = (inset + depth) * 2 - 0.02; // 略短一点让四段在角落交叠而非共面
  const out: THREE.BufferGeometry[] = [];
  for (const sz of [1, -1]) {
    const g = mouldGeoX(p, len); // profile.x → +Z
    if (sz < 0) g.rotateY(Math.PI);
    g.translate(0, y0, sz * inset);
    out.push(g);
  }
  for (const sx of [1, -1]) {
    const g = mouldGeoZ(p, len); // profile.x → +X
    if (sx < 0) g.rotateY(Math.PI);
    g.translate(sx * inset, y0, 0);
    out.push(g);
  }
  return out;
}

/**
 * 牙板 (壸门曲线): 上沿平直 (贴束腰), 下沿中央上拱。
 * Shape 的 y=0 是最低点 (两侧角), y=h 是上沿; 挤出方向沿 Z 居中。
 */
function apronGeo(w: number, h: number, depth: number): THREE.BufferGeometry {
  const hw = w / 2;
  const s = new THREE.Shape();
  s.moveTo(-hw, 0);
  s.lineTo(-hw, h);
  s.lineTo(hw, h);
  s.lineTo(hw, 0);
  s.quadraticCurveTo(hw * 0.52, h * 0.5, 0, h * 0.38);
  s.quadraticCurveTo(-hw * 0.52, h * 0.5, -hw, 0);
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: 5 });
  g.translate(0, 0, -depth / 2);
  return g;
}

/**
 * 三弯腿 (cabriole): S 形锥度管。
 * sx/sz 为腿的落位方向 (±1), topY 为腿根高度, 足端落在地面 y=0。
 * 曲线: 膝部外鼓 → 中部内收 → 足端外翻, 正是明式家具的腿型。
 *
 * 注意: 管体在末端是一个垂直于切线的圆环, 会向下探出约「末端半径」。
 * 所以末点 y 必须抬到 rEnd 之上, 否则腿会穿到地板下面 (实测会低 0.02~0.07)。
 */
function cabrioleGeo(sx: number, sz: number, topY: number, spread: number, r0: number): THREE.BufferGeometry {
  const o = spread;
  const rEnd = r0 * 0.45;
  const pts: Pt3[] = [
    [sx * (o - 0.04), topY, sz * (o - 0.04)],
    [sx * (o + 0.055), topY * 0.74, sz * (o + 0.055)],
    [sx * (o + 0.015), topY * 0.48, sz * (o + 0.015)],
    [sx * (o - 0.06), topY * 0.22, sz * (o - 0.06)],
    [sx * (o - 0.02), Math.max(rEnd * 1.1, topY * 0.07), sz * (o - 0.02)],
    [sx * (o - 0.035), rEnd * 1.1, sz * (o - 0.035)],
  ];
  return taperedTubeGeo(pts, r0, rEnd, { radial: 7, segs: 16, bulge: 0.14 });
}

/**
 * 锥度管腿的落地点修正: 把末点 y 抬到「末端半径」之上, 保证管体底面正好贴地
 * (管体末端环会向切线的垂直方向探出约 rEnd)。直接改 pts 的最后一维。
 */
function groundTube(pts: Pt3[], rEnd: number): Pt3[] {
  pts[pts.length - 1][1] = rEnd * 1.1;
  return pts;
}

// ============================================================
// 屏风裱面材质 (4 种画面循环使用; 缓存避免重复绘制 canvas)
// ============================================================
let _screenPapers: THREE.MeshStandardMaterial[] | null = null;
function screenPaper(i: number): THREE.MeshStandardMaterial {
  if (!_screenPapers) _screenPapers = [];
  const k = i % 4;
  let m = _screenPapers[k];
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      map: Tex.makeScreenPanel(k),
      roughness: 0.9,
      metalness: 0,
      envMapIntensity: 0.3,
    });
    _screenPapers[k] = m;
  }
  return m;
}

// ============================================================
// 1. 折叠屏风 (6 扇铰链连锁)
// ============================================================
/** 每扇与相邻扇的夹角 (rad) —— 交替 ±, 形成折叠屏的锯齿平面 */
const SCREEN_TILT = 0.28;

function buildScreen(batch: Batch): void {
  const spot = FURNITURE.screen;
  // layout 给的是世界尺寸 (580 × 1780 mm), 模型在局部系里建 → 除掉统一倍率
  const W = SCREEN_PANEL.w / PROP_SCALE;
  const H = SCREEN_PANEL.h / PROP_SCALE;
  const n = IS_MOBILE ? 2 : SCREEN_PANELS;
  const frameW = 0.17;
  const frameD = 0.15; // 框料厚度 (屏风前后方向)
  // 离地高度: 折叠屏风靠一排铜足站立。0.06 让铜足几乎贴地,
  // 屏风看起来是"立"在地上而不是"飘"在地上。
  const bottomY = 0.06;
  // 立柱截面 (宽, 厚) / 横枨截面 (厚, 高) —— 朝向不同, 参数顺序不同
  const stileP = rectProfile(frameW, frameD);
  const railP = rectProfile(frameD, frameW);
  // 铰链连锁: 每扇沿自身方向前进 W, 相邻扇共用铰链点 → 不留缝
  const step = W * Math.cos(SCREEN_TILT);
  let hx = -(n * step) / 2;
  let hz = 0;
  // 屏风整体落位: 用 FURNITURE.screen 锚点 (唯一数值源), 扇页在局部系里连锁展开
  batch.uvK = 1 / PROP_SCALE;
  batch.push(trs(spot.x, FLOOR_Y, spot.z, PROP_SCALE, PROP_SCALE, PROP_SCALE, spot.ry));

  for (let i = 0; i < n; i++) {
    const ry = i % 2 ? -SCREEN_TILT : SCREEN_TILT;
    const dx = Math.cos(ry) * W;
    const dz = -Math.sin(ry) * W;
    batch.push(trs(hx + dx / 2, bottomY + H / 2, hz + dz / 2, 1, 1, 1, ry));

    // ---- 木框: 两根立柱 + 上下横枨 + 一根中挺 ----
    for (const sx of [1, -1]) {
      const g = mouldGeoY(stileP, H);
      g.translate(sx * (W / 2 - frameW / 2), 0, 0);
      batch.add(M.rosewood, g);
    }
    const railLen = W - frameW * 2;
    for (const sy of [1, -1]) {
      const g = mouldGeoX(railP, railLen);
      g.translate(0, sy * (H / 2 - frameW / 2), 0);
      batch.add(M.rosewood, g);
    }
    const mid = mouldGeoX(railP, railLen);
    mid.translate(0, H * 0.17, 0);
    batch.add(M.rosewood, mid);

    // ---- 起鼓芯板 (木胎) + 裱面 (画心) ----
    const coreW = W - frameW * 2;
    const coreH = H - frameW * 2;
    batch.add(M.rosewoodDark, raisedPanel(coreW, coreH, 0.07, 0.02));
    // 起鼓板前表面在 z≈+0.045, 裱面要再往前 0.012, 否则被板埋住
    const paper = new THREE.PlaneGeometry(coreW - 0.02, coreH - 0.02);
    paper.translate(0, 0, 0.057);
    batch.add(screenPaper(i), paper);

    // ---- 铜铰链: 竖轴销, 位于与前一扇共用的棱上 ----
    if (i > 0) {
      for (const sy of [1, -1]) {
        const pin = new THREE.CylinderGeometry(0.034, 0.034, 0.26, 8);
        pin.translate(-W / 2 + 0.012, sy * H * 0.3, 0);
        batch.add(M.brass, pin);
      }
    }
    // ---- 铜足: 每扇两个, 把扇页垫离地面 ----
    for (const sx of [1, -1]) {
      const foot = new THREE.CylinderGeometry(0.045, 0.052, bottomY, 8);
      foot.translate(sx * (W / 2 - 0.3), -H / 2 - bottomY / 2, 0);
      batch.add(M.brass, foot);
    }
    batch.pop();
    hx += dx;
    hz += dz;
  }
  batch.pop(); // 退出屏风整体落位矩阵
  batch.uvK = 1;
}

// ============================================================
// 2. 茶席方几 + 茶具
// ============================================================
const TEA_TOP_Y = 2.05;
const TEA_TOP_W = 2.9;

function buildTeaTable(batch: Batch): void {
  const spot = FURNITURE.teaTable;
  batch.uvK = 1 / PROP_SCALE;
  batch.push(trs(spot.x, FLOOR_Y, spot.z, PROP_SCALE, PROP_SCALE, PROP_SCALE, spot.ry));

  const W = TEA_TOP_W;
  const thick = 0.17;
  const half = W / 2;
  // ---- 桌面: 冰盘沿 (顶面在 TEA_TOP_Y) ----
  batch.add(M.furnitureWood, tableTopGeo(W, W, thick).translate(0, TEA_TOP_Y, 0));
  const topBottom = TEA_TOP_Y - thick;

  // ---- 束腰: 四面凹腰线脚, 外表面比台面内收 0.05 ----
  const waistH = 0.15;
  const waistDepth = 0.13;
  const waistOuter = half - 0.05;
  const waistY = topBottom - waistH;
  for (const g of waistGeos(waistOuter - waistDepth, waistDepth, waistH, waistY)) {
    batch.add(M.rosewoodDark, g);
  }

  // ---- 牙板: 四面壸门曲线板 (上沿贴束腰底) ----
  const apronH = 0.3;
  const apronTop = waistY + 0.01;
  const apronW = W - 0.36;
  const apronZ = half - 0.12;
  for (const sz of [1, -1]) {
    const g = apronGeo(apronW, apronH, 0.07);
    g.translate(0, apronTop - apronH, sz * apronZ);
    batch.add(M.furnitureWood, g);
  }
  for (const sx of [1, -1]) {
    const g = apronGeo(apronW, apronH, 0.07);
    g.rotateY(Math.PI / 2);
    g.translate(sx * apronZ, apronTop - apronH, 0);
    batch.add(M.furnitureWood, g);
  }

  // ---- 三弯腿 ×4 ----
  const legTop = apronTop - apronH * 0.45;
  const legSpread = half - 0.34;
  for (const sx of [1, -1]) {
    for (const sz of [1, -1]) {
      batch.add(M.rosewoodDark, cabrioleGeo(sx, sz, legTop, legSpread, 0.15));
    }
  }

  // ---- 管脚枨 (四面底枨) ----
  const stP = rectProfile(0.1, 0.1);
  const stretcherY = 0.46;
  const stLen = (legSpread - 0.035) * 2;
  for (const sz of [1, -1]) {
    const g = mouldGeoX(stP, stLen);
    g.translate(0, stretcherY, sz * (legSpread - 0.02));
    batch.add(M.rosewoodDark, g);
  }
  for (const sx of [1, -1]) {
    const g = mouldGeoZ(stP, stLen);
    g.translate(sx * (legSpread - 0.02), stretcherY, 0);
    batch.add(M.rosewoodDark, g);
  }

  // ---- 茶盘 (起鼓盘底 + 四周盘沿) ----
  const trayX = -0.42;
  const trayZ = 0.18;
  const trayW = 1.7;
  const trayD = 1.15;
  const trayTop = TEA_TOP_Y + 0.055;
  const trayBase = raisedPanel(trayW, trayD, 0.055, 0.018);
  trayBase.rotateX(-Math.PI / 2);
  trayBase.translate(trayX, TEA_TOP_Y + 0.028, trayZ);
  batch.add(M.rosewoodDark, trayBase);
  // 盘沿截面 (对称, 免去逐边翻转): 内外两侧都收分
  const rimP: Profile = [
    [-0.03, 0],
    [0.03, 0],
    [0.026, 0.03],
    [0.02, 0.09],
    [-0.02, 0.09],
    [-0.026, 0.03],
  ];
  for (const sz of [1, -1]) {
    const g = mouldGeoX(rimP, trayW);
    g.translate(trayX, TEA_TOP_Y, trayZ + sz * (trayD / 2 - 0.03));
    batch.add(M.rosewoodDark, g);
  }
  for (const sx of [1, -1]) {
    const g = mouldGeoZ(rimP, trayD);
    g.translate(trayX + sx * (trayW / 2 - 0.03), TEA_TOP_Y, trayZ);
    batch.add(M.rosewoodDark, g);
  }

  // ---- 茶具 (全部车削/锥度管道, 青瓷) —— 底面落在茶盘面 ----
  buildTeaPot(batch, trayX - 0.34, trayTop, trayZ - 0.14);
  const cupSpots: Array<[number, number]> = [
    [trayX + 0.2, trayZ - 0.31],
    [trayX + 0.54, trayZ - 0.02],
    [trayX - 0.02, trayZ + 0.28],
    [trayX + 0.44, trayZ + 0.3],
  ];
  for (const [cx, cz] of cupSpots) buildTeaCup(batch, cx, trayTop, cz);

  // ---- 小花瓶 + 红果枝 (桌面空角) ----
  buildVase(batch, half - 0.55, TEA_TOP_Y, -(half - 0.62));

  batch.pop();
  batch.uvK = 1;
}

/** 西施壶: 车削壶身 + 车削盖/钮 + 锥度管道壶嘴与壶把 */
function buildTeaPot(batch: Batch, x: number, y: number, z: number): void {
  const seg = IS_MOBILE ? 14 : 22;
  // 壶身: 底小腹鼓肩收 (西施壶的"圆不一相")
  const body: Profile = [
    [0.0, 0.0],
    [0.075, 0.0],
    [0.09, 0.016],
    [0.152, 0.052],
    [0.188, 0.114],
    [0.182, 0.178],
    [0.148, 0.228],
    [0.11, 0.248],
    [0.096, 0.254],
  ];
  batch.add(M.celadon, latheGeo(body, seg).translate(x, y, z));
  // 盖: 微隆 + 盖钮
  const lid: Profile = [
    [0.0, 0.0],
    [0.1, 0.0],
    [0.092, 0.012],
    [0.058, 0.03],
    [0.03, 0.042],
    [0.027, 0.056],
    [0.036, 0.064],
    [0.0, 0.07],
  ];
  batch.add(M.celadon, latheGeo(lid, IS_MOBILE ? 12 : 18).translate(x, y + 0.252, z));
  // 壶嘴: 根粗梢细, 向上外扬 (锥度管道)
  batch.add(
    M.celadon,
    taperedTubeGeo(
      [
        [x + 0.14, y + 0.09, z],
        [x + 0.235, y + 0.13, z],
        [x + 0.3, y + 0.2, z],
        [x + 0.326, y + 0.258, z],
      ],
      0.032,
      0.018,
      { radial: 8, segs: 10 }
    )
  );
  // 壶把: 耳形 (肩部出 → 外弧 → 下腹收)
  batch.add(
    M.celadon,
    taperedTubeGeo(
      [
        [x - 0.152, y + 0.196, z],
        [x - 0.246, y + 0.2, z],
        [x - 0.264, y + 0.118, z],
        [x - 0.2, y + 0.06, z],
        [x - 0.142, y + 0.056, z],
      ],
      0.026,
      0.023,
      { radial: 7, segs: 12 }
    )
  );
}

/** 品茗杯: 薄壁开腔车削 (外壁上行 → 口沿 → 内壁下行 → 杯心) */
function buildTeaCup(batch: Batch, x: number, y: number, z: number): void {
  const p: Profile = [
    [0.0, 0.0],
    [0.05, 0.0],
    [0.061, 0.011],
    [0.074, 0.058],
    [0.076, 0.088],
    [0.068, 0.088],
    [0.066, 0.058],
    [0.053, 0.016],
    [0.0, 0.016],
  ];
  batch.add(M.celadon, latheGeo(p, IS_MOBILE ? 10 : 16).translate(x, y, z));
}

/** 小花瓶 (车削) + 红果枝 (锥度管道) + 朱果 */
function buildVase(batch: Batch, x: number, y: number, z: number): void {
  const p: Profile = [
    [0.0, 0.0],
    [0.056, 0.0],
    [0.072, 0.012],
    [0.116, 0.1],
    [0.108, 0.26],
    [0.062, 0.42],
    [0.058, 0.48],
    [0.072, 0.5],
    [0.062, 0.5],
    [0.05, 0.46],
    [0.0, 0.46],
  ];
  batch.add(M.porcelain, latheGeo(p, IS_MOBILE ? 12 : 18).translate(x, y, z));
  // 主枝: 从瓶口斜出, 再分一叉
  batch.add(
    M.bark,
    taperedTubeGeo(
      [
        [x, y + 0.44, z],
        [x + 0.05, y + 0.72, z - 0.04],
        [x + 0.16, y + 0.98, z - 0.1],
      ],
      0.018,
      0.009,
      { radial: 5, segs: 8 }
    )
  );
  batch.add(
    M.bark,
    taperedTubeGeo(
      [
        [x + 0.05, y + 0.72, z - 0.04],
        [x - 0.04, y + 0.9, z + 0.02],
        [x - 0.12, y + 1.04, z + 0.05],
      ],
      0.013,
      0.007,
      { radial: 5, segs: 7 }
    )
  );
  // 朱果: 枝梢小球 (果实本来就该是球体, 不是叶子)
  const berries: Array<[number, number, number, number]> = [
    [x + 0.17, y + 1.0, z - 0.1, 0.042],
    [x + 0.24, y + 0.92, z - 0.13, 0.036],
    [x - 0.13, y + 1.06, z + 0.05, 0.04],
    [x - 0.05, y + 1.02, z + 0.02, 0.032],
  ];
  for (const [bx, by, bz, r] of berries) {
    batch.add(M.bronze, new THREE.SphereGeometry(r, 8, 6).translate(bx, by, bz));
  }
}

// ============================================================
// 3. 圆凳 ×4 (鼓腿彭牙 + 环形枨 + 黄铜足箍)
// ============================================================
function buildStool(batch: Batch, x: number, z: number, ry: number): void {
  // 真实鼓凳: 凳面直径 340 mm、坐高 450 mm。
  // 模型基座 (凳面半径 0.87, 坐面顶 1.80) 是局部单位, 用一个 XZ/Y 不同的倍率
  // 把它拉到真实尺寸 —— 圆凳本来就比"1 单位 = 290 mm"的家具更高更瘦。
  const SXZ = 4.86 / 0.87; // 凳面半径 → 170 mm (直径 340)
  const SY = 12.6 / 1.802; // 坐面顶 → 450 mm 高
  // 四张圆凳都压在地毯上, 抬到毯面 (RUG.thickness) 才不会被毯体埋住脚
  batch.push(trs(x, FLOOR_Y + RUG.thickness, z, SXZ, SY, SXZ, ry));
  const seatY = 1.52;
  const seg = IS_MOBILE ? 14 : 24;

  // ---- 车削件: UV 按世界尺度重算, 不走 uvK ----
  // 见 wrapLatheU 的注释: 车削几何的 u 是角度参数, 按物体缩放补偿会让接缝错位。
  batch.uvK = 1;
  // 凳面: 车削 (边沿起线, 下沿收分)
  const seat: Profile = [
    [0.0, 0.0],
    [0.72, 0.0],
    [0.8, 0.02],
    [0.87, 0.06],
    [0.87, 0.12],
    [0.82, 0.17],
    [0.0, 0.17],
  ];
  const seatGeo = latheGeo(seat, seg).translate(0, seatY, 0);
  wrapLatheU(seatGeo, 2 * Math.PI * 0.87 * SXZ, M.furnitureWood);
  latheHeightV(seatGeo, SY, M.furnitureWood);
  batch.add(M.furnitureWood, seatGeo);
  // 软垫: 绸面微鼓 (顶视平面 UV —— 车削 UV 会把织纹挤成同心圆环)
  const cush: Profile = [
    [0.0, 0.0],
    [0.72, 0.0],
    [0.76, 0.036],
    [0.72, 0.084],
    [0.6, 0.1],
    [0.0, 0.112],
  ];
  const cushGeo = latheGeo(cush, IS_MOBILE ? 12 : 20).translate(0, seatY + 0.17, 0);
  planarUV(cushGeo, SXZ, M.silk);
  batch.add(M.silk, cushGeo);
  // 彭牙: 座面下的收分弧带 (鼓腿彭牙的"彭")
  const apron: Profile = [
    [0.0, 0.0],
    [0.78, 0.0],
    [0.74, 0.06],
    [0.66, 0.16],
    [0.6, 0.22],
    [0.0, 0.22],
  ];
  const apronGeo = latheGeo(apron, seg).translate(0, seatY - 0.24, 0);
  wrapLatheU(apronGeo, 2 * Math.PI * 0.78 * SXZ, M.rosewoodDark);
  latheHeightV(apronGeo, SY, M.rosewoodDark);
  batch.add(M.rosewoodDark, apronGeo);
  // ---- 腿 / 枨 / 铜箍: 常规 uvK 补偿 (管件 UV 不在此列) ----
  batch.uvK = 1 / SXZ;
  // 鼓腿 ×4: 外鼓内收的锥度管
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const legPts: Pt3[] = [
      [c * 0.56, seatY - 0.22, s * 0.56],
      [c * 0.7, seatY * 0.66, s * 0.7],
      [c * 0.63, seatY * 0.4, s * 0.63],
      [c * 0.56, seatY * 0.16, s * 0.56],
      [c * 0.575, 0.02, s * 0.575],
    ];
    batch.add(
      M.furnitureWood,
      taperedTubeGeo(groundTube(legPts, 0.055), 0.1, 0.055, { radial: 7, segs: 12, bulge: 0.1 })
    );
    // 黄铜足箍: 套在腿足上段 (不是贴地, 否则会探到地板下面)
    batch.add(M.brass, ringAt(0.058, 0.076, 0.07, 10).translate(c * 0.57, 0.07, s * 0.57));
  }
  // 环形枨: 连接四腿的圆环 (管脚枨)
  batch.add(M.rosewoodDark, ringAt(0.54, 0.62, 0.075, IS_MOBILE ? 14 : 24).translate(0, 0.46, 0));
  batch.pop();
  batch.uvK = 1;
}

// ============================================================
// 4. 盆景几架 + 紫砂盆 + 盆景树
// ============================================================
function buildBonsaiStand(batch: Batch, env: THREE.Group): void {
  const spot = FURNITURE.bonsai;
  const standY = 0.98;
  const half = 0.8;
  batch.uvK = 1 / PROP_SCALE;
  batch.push(trs(spot.x, FLOOR_Y, spot.z, PROP_SCALE, PROP_SCALE, PROP_SCALE, spot.ry));

  // 几面: 冰盘沿
  batch.add(M.furnitureWood, tableTopGeo(1.6, 1.6, 0.12).translate(0, standY, 0));
  // 束腰 + 牙板
  const waistH = 0.1;
  const waistDepth = 0.1;
  const waistY = standY - 0.12 - waistH;
  for (const g of waistGeos(half - 0.06 - waistDepth, waistDepth, waistH, waistY)) {
    batch.add(M.rosewoodDark, g);
  }
  const apronH = 0.2;
  const apronTop = waistY + 0.01;
  for (const sz of [1, -1]) {
    const g = apronGeo(1.16, apronH, 0.05);
    g.translate(0, apronTop - apronH, sz * (half - 0.09));
    batch.add(M.furnitureWood, g);
  }
  for (const sx of [1, -1]) {
    const g = apronGeo(1.16, apronH, 0.05);
    g.rotateY(Math.PI / 2);
    g.translate(sx * (half - 0.09), apronTop - apronH, 0);
    batch.add(M.furnitureWood, g);
  }
  // 三弯腿 ×4
  const legTop = apronTop - apronH * 0.45;
  for (const sx of [1, -1]) {
    for (const sz of [1, -1]) {
      batch.add(M.rosewoodDark, cabrioleGeo(sx, sz, legTop, half - 0.22, 0.085));
    }
  }
  // 底枨
  const stP = rectProfile(0.07, 0.07);
  const stLen = (half - 0.22) * 2;
  for (const sz of [1, -1]) {
    const g = mouldGeoX(stP, stLen);
    g.translate(0, 0.3, sz * (half - 0.24));
    batch.add(M.rosewoodDark, g);
  }
  for (const sx of [1, -1]) {
    const g = mouldGeoZ(stP, stLen);
    g.translate(sx * (half - 0.24), 0.3, 0);
    batch.add(M.rosewoodDark, g);
  }
  // 紫砂盆 (车削) + 土面
  // 2026-12-20 第二轮根因: 旧 profile 末尾 [0.37,0.3]→[0.0,0.3] 把盆口封成一张
  // celadon 圆盖, 而土面 CircleGeometry 在 y=0.27, 被盖在下面 0.03 → 俯看只
  // 见白瓷顶盖 (用户反馈"盆里是陶瓷白色")。改为真开腔: 盆沿内侧下挖到 y=.24
  // 的盆底 (内壁收到 r=.30), 土面放在 y=.29 (低于盆沿 .05)、半径 .34 略嵌进
  // 内壁, 看到的是深色 M.soil (#241a12); 盆沿/外壁仍保持青瓷釉面立体感。
  const pot: Profile = [
    [0.0, 0.0],
    [0.26, 0.0],
    [0.3, 0.03],
    [0.36, 0.16],
    [0.4, 0.26],
    [0.44, 0.3],
    [0.43, 0.34],
    [0.37, 0.34],
    [0.35, 0.31],
    [0.3, 0.24],
    [0.0, 0.24],
  ];
  batch.add(M.celadon, latheGeo(pot, IS_MOBILE ? 14 : 22).translate(0, standY, 0));
  const soil = new THREE.CircleGeometry(0.34, IS_MOBILE ? 12 : 20);
  soil.rotateX(-Math.PI / 2);
  soil.translate(0, standY + 0.29, 0);
  batch.add(M.soil, soil);
  batch.pop();
  batch.uvK = 1;

  // 树: 单独成组 (叶团是 InstancedMesh, 不参与合批)
  // 几面在 standY*PROP_SCALE 处, 树高按真实盆景 500 mm → scale = 500/35/1.35
  const tree = makeBonsaiTree({ scale: (cm(50) / 1.35) * 1.0, seed: 1018, lean: [1, 0, 0.4] });
  tree.position.set(spot.x, FLOOR_Y + (standY + 0.29) * PROP_SCALE, spot.z);
  tree.rotation.y = spot.ry;
  env.add(tree);
}

// ============================================================
// 5. 矮柜 (北墙下): 柜体 + 起鼓柜门 ×2 + 铜拉手 + 柜腿
// ============================================================
function buildCabinet(batch: Batch): void {
  const spot = FURNITURE.cabinet;
  const W = 3.3;
  const D = 1.0;
  const H = 1.95;
  batch.uvK = 1 / PROP_SCALE;
  batch.push(trs(spot.x, FLOOR_Y, spot.z, PROP_SCALE, PROP_SCALE, PROP_SCALE, spot.ry));
  const legH = 0.26;
  const bodyY = legH;
  const bodyH = H - legH;

  // 柜顶: 冰盘沿 (比柜体略出挑)
  batch.add(M.furnitureWood, tableTopGeo(W + 0.14, D + 0.12, 0.11).translate(0, H, 0));

  // 柜体: 两侧板 (起鼓) + 背板 + 底板
  for (const sx of [1, -1]) {
    const g = raisedPanel(D, bodyH - 0.02, 0.1, 0.022);
    g.rotateY(Math.PI / 2);
    g.translate(sx * (W / 2 - 0.05), bodyY + bodyH / 2, 0);
    batch.add(M.rosewood, g);
  }
  const back = raisedPanel(W - 0.1, bodyH - 0.02, 0.08, 0.02);
  back.translate(0, bodyY + bodyH / 2, -D / 2 + 0.045);
  batch.add(M.rosewoodDark, back);
  batch.add(M.rosewoodDark, new THREE.BoxGeometry(W - 0.1, 0.08, D - 0.06).translate(0, bodyY + 0.04, 0));
  // 柜内隔板 (透过门缝也不至于看穿)
  batch.add(M.rosewoodDark, new THREE.BoxGeometry(W - 0.16, 0.05, D - 0.12).translate(0, bodyY + bodyH * 0.5, 0));

  // 柜门 ×2: 起鼓 + 铜拉手
  const doorW = (W - 0.26) / 2;
  const doorH = bodyH - 0.16;
  const doorY = bodyY + bodyH / 2;
  const doorZ = D / 2 - 0.02;
  for (const sx of [1, -1]) {
    const dx = sx * (doorW / 2 + 0.025);
    batch.add(M.furnitureWood, raisedPanel(doorW, doorH, 0.09, 0.028).translate(dx, doorY, doorZ));
    // 铜拉手: 面叶 + 环 (ringBand 转成面向 +Z)
    const faceZ = doorZ + 0.052;
    batch.add(
      M.brass,
      new THREE.BoxGeometry(0.19, 0.19, 0.02).translate(dx - sx * (doorW / 2 - 0.13), doorY + 0.02, faceZ)
    );
    const pull = ringAt(0.045, 0.062, 0.018, 12);
    pull.rotateX(Math.PI / 2); // 环面转向 +Z
    pull.translate(dx - sx * (doorW / 2 - 0.13), doorY - 0.1, faceZ + 0.022);
    batch.add(M.brass, pull);
  }
  // 柜腿 ×4
  for (const sx of [1, -1]) {
    for (const sz of [1, -1]) {
      batch.add(
        M.rosewoodDark,
        taperedTubeGeo(
          groundTube(
            [
              [sx * (W / 2 - 0.2), legH, sz * (D / 2 - 0.16)],
              [sx * (W / 2 - 0.17), legH * 0.5, sz * (D / 2 - 0.13)],
              [sx * (W / 2 - 0.2), 0.02, sz * (D / 2 - 0.16)],
            ],
            0.055
          ),
          0.075,
          0.055,
          { radial: 6, segs: 6 }
        )
      );
    }
  }
  batch.pop();
  batch.uvK = 1;
}

// ============================================================
// 6. 香几 + 青铜香炉 (西墙下)
// ============================================================
function buildIncense(batch: Batch): void {
  const spot = FURNITURE.incense;
  const topY = 2.3;
  const seg = IS_MOBILE ? 14 : 24;
  batch.uvK = 1 / PROP_SCALE;
  batch.push(trs(spot.x, FLOOR_Y, spot.z, PROP_SCALE, PROP_SCALE, PROP_SCALE, spot.ry));
  // 几面: 圆形车削 (起线)
  const top: Profile = [
    [0.0, 0.0],
    [0.5, 0.0],
    [0.56, 0.03],
    [0.56, 0.075],
    [0.5, 0.1],
    [0.0, 0.1],
  ];
  batch.add(M.furnitureWood, latheGeo(top, seg).translate(0, topY - 0.1, 0));
  // 束腰 + 彭牙 (圆)
  const waist: Profile = [
    [0.0, 0.0],
    [0.5, 0.0],
    [0.47, 0.05],
    [0.42, 0.14],
    [0.44, 0.2],
    [0.0, 0.2],
  ];
  batch.add(M.rosewoodDark, latheGeo(waist, seg).translate(0, topY - 0.28, 0));
  // 三足: 弯腿 (120° 分布)
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + Math.PI / 6;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    batch.add(
      M.rosewoodDark,
      taperedTubeGeo(
        groundTube(
          [
            [c * 0.34, topY - 0.26, sn * 0.34],
            [c * 0.5, topY * 0.6, sn * 0.5],
            [c * 0.44, topY * 0.28, sn * 0.44],
            [c * 0.4, 0.02, sn * 0.4],
          ],
          0.042
        ),
        0.078,
        0.042,
        { radial: 7, segs: 12, bulge: 0.12 }
      )
    );
    batch.add(M.brass, ringAt(0.042, 0.058, 0.06, 10).translate(c * 0.4, 0.07, sn * 0.4));
  }
  // 香炉 (青铜车削): 腹 + 三小足 + 双耳 + 盖
  const baseY = topY + 0.02;
  const censer: Profile = [
    [0.0, 0.0],
    [0.14, 0.0],
    [0.18, 0.04],
    [0.22, 0.12],
    [0.2, 0.2],
    [0.16, 0.24],
    [0.17, 0.26],
    [0.15, 0.26],
    [0.14, 0.22],
    [0.0, 0.22],
  ];
  batch.add(M.bronze, latheGeo(censer, IS_MOBILE ? 12 : 20).translate(0, baseY + 0.04, 0));
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    batch.add(
      M.bronze,
      new THREE.CylinderGeometry(0.018, 0.014, 0.06, 6).translate(Math.cos(a) * 0.13, baseY + 0.03, Math.sin(a) * 0.13)
    );
  }
  // 双耳
  for (const sx of [1, -1]) {
    batch.add(
      M.bronze,
      taperedTubeGeo(
        [
          [sx * 0.2, baseY + 0.22, 0],
          [sx * 0.285, baseY + 0.29, 0],
          [sx * 0.24, baseY + 0.34, 0],
        ],
        0.022,
        0.016,
        { radial: 6, segs: 6 }
      )
    );
  }
  // 炉盖 (层次靠车削表达)
  const lid: Profile = [
    [0.0, 0.0],
    [0.17, 0.0],
    [0.15, 0.03],
    [0.1, 0.07],
    [0.05, 0.1],
    [0.0, 0.105],
  ];
  batch.add(M.bronze, latheGeo(lid, IS_MOBILE ? 12 : 18).translate(0, baseY + 0.3, 0));
  batch.pop();
  batch.uvK = 1;
}

// ============================================================
// 7. 落地行灯 ×2 (东南 / 西南远角)
// ============================================================
function buildFloorLamp(batch: Batch, x: number, z: number): void {
  const ry = Math.atan2(-x, -z); // 面向房间中心
  const seg = IS_MOBILE ? 12 : 20;
  batch.uvK = 1 / PROP_SCALE;
  batch.push(trs(x, FLOOR_Y, z, PROP_SCALE, PROP_SCALE, PROP_SCALE, ry));
  // 底座: 车削 (外撇 + 收分)
  const base: Profile = [
    [0.0, 0.0],
    [0.32, 0.0],
    [0.37, 0.05],
    [0.33, 0.12],
    [0.13, 0.2],
    [0.09, 0.26],
    [0.0, 0.26],
  ];
  batch.add(M.rosewoodDark, latheGeo(base, seg));
  // 灯杆: 车削带节 (竹节式收分)
  const poleH = 2.5;
  const pole: Profile = [
    [0.072, 0.0],
    [0.052, 0.14],
    [0.058, 0.22],
    [0.046, 0.3],
    [0.05, poleH * 0.56],
    [0.06, poleH * 0.59],
    [0.046, poleH * 0.63],
    [0.042, poleH],
    [0.0, poleH],
  ];
  batch.add(M.rosewoodDark, latheGeo(pole, IS_MOBILE ? 10 : 16).translate(0, 0.24, 0));
  // 灯罩: 纸面薄壁筒 (外壁上行 → 顶沿 → 内壁下行), 自发光
  const shadeY = 0.24 + poleH - 0.12;
  const shadeH = 1.0;
  const shade: Profile = [
    [0.3, 0.0],
    [0.36, 0.1],
    [0.4, 0.4],
    [0.36, 0.82],
    [0.3, shadeH],
    [0.27, shadeH],
    [0.33, 0.82],
    [0.37, 0.4],
    [0.33, 0.1],
    [0.27, 0.0],
  ];
  batch.add(M.paper, latheGeo(shade, seg).translate(0, shadeY, 0));
  // 上下木箍 (收住纸罩端头)
  batch.add(M.rosewoodDark, ringAt(0.28, 0.33, 0.07, seg).translate(0, shadeY - 0.02, 0));
  batch.add(M.rosewoodDark, ringAt(0.28, 0.33, 0.07, seg).translate(0, shadeY + shadeH - 0.05, 0));
  // 顶盖 (伞形) + 宝顶
  const cap: Profile = [
    [0.0, 0.0],
    [0.36, 0.0],
    [0.28, 0.1],
    [0.12, 0.17],
    [0.06, 0.21],
    [0.0, 0.22],
  ];
  batch.add(M.rosewoodDark, latheGeo(cap, IS_MOBILE ? 10 : 16).translate(0, shadeY + shadeH, 0));
  batch.pop();
  batch.uvK = 1;
}

// ============================================================
// 8. 宫灯吊灯 (PENDANT) —— 16 段旋转对称灯体, 视觉体注册俯视硬隐藏
// ============================================================
function buildPendant(env: THREE.Group): void {
  const group = new THREE.Group(); // 整个视觉体 (俯视时整体隐藏)
  const batch = new Batch();
  batch.cast = false; // 吊灯视觉体不投影: 聚光灯就在灯体内部, 投影只会把灯自身投到桌面
  batch.receive = false;
  const hookY = CEIL_Y + PENDANT.cordEmbed;
  const cordLen = hookY - PENDANT.topY;
  const parts = lanternParts({
    R: PENDANT.radius,
    H: PENDANT.bodyH,
    cordLen,
    segments: IS_MOBILE ? 12 : 16,
    ribs: 12,
  });
  for (const g of parts.skin) batch.add(M.lanternSkin, g.translate(0, hookY, 0));
  for (const g of parts.frame) batch.add(M.lanternFrame, g.translate(0, hookY, 0));
  batch.flush(group);

  // 灯心泛光: 尺寸随灯体放大 (灯具中心 240 mm 半径 → 光晕 ~760 mm)
  const glow = glowSprite(PENDANT.radius * 3.2, '#ff9a4a', 0.22);
  glow.position.set(0, PENDANT_LIGHT_Y + 0.6, 0);
  group.add(glow);
  env.add(group);

  // 注册俯视硬隐藏 (overhead.ts 只切 visible, 材质保持 opaque)
  registerOverheadGroup(group);
  // 注: 吊灯的点光源由 lights.ts 统一管理 (锚点 PENDANT_LIGHT_Y), 这里只出视觉体
}

// ============================================================
// 9. 四角宫灯 ×4 (HANGING_LANTERNS) —— 吊在顶棚梁下, 与吊灯共用 lanternParts
// ------------------------------------------------------------
// 旧版是"贴墙挂灯笼"。房间放大到 3.78 m 后墙面被 2 扇窗 + 中央字画占满,
// 再往墙上挂灯就必然压字画/压窗; 中式厅堂本来也常用「四角吊宫灯」的做法,
// 于是改成从顶棚吊下来的四盏小宫灯 —— 位置由 layout 的 HANGING_LANTERNS 决定。
function buildCornerLanterns(env: THREE.Group): void {
  const group = new THREE.Group();
  group.name = 'corner-lanterns';
  const batch = new Batch();
  batch.cast = false;
  batch.receive = false;
  const s = HANGING_LANTERN.scale;
  const R = 0.42 * s;
  const H = 0.86 * s;
  const hookY = CEIL_Y + 0.6; // 吊点插进顶棚
  for (const spot of HANGING_LANTERNS) {
    // 灯体中心 = 吊点 - 吊绳 - 半灯高 → 反解吊绳长度
    const cordLen = hookY - (spot.y + H / 2);
    const parts = lanternParts({ R, H, cordLen, segments: IS_MOBILE ? 12 : 16, ribs: 12 });
    for (const g of parts.skin) batch.add(M.lanternSkin, g.translate(spot.x, hookY, spot.z));
    for (const g of parts.frame) batch.add(M.lanternFrame, g.translate(spot.x, hookY, spot.z));

    // 泛光贴片 (小光晕, 位置 = 灯心)
    const glow = glowSprite(R * 3.2, '#ff8a4a', 0.3);
    glow.position.set(spot.x, spot.y, spot.z);
    group.add(glow);
  }
  batch.flush(group);
  env.add(group);
  registerOverheadGroup(group);
}

// ============================================================
// 10. 大盆栽 ×2
// ============================================================
function buildPlants(env: THREE.Group): void {
  const seeds = [3301, 5507];
  FURNITURE.plants.forEach((p, i) => {
    const plant = makePottedPlant({
      // 真实落地盆栽: 高 1.1 m 左右 (模型 1 单位 = 2.6 高 → scale 12)
      scale: 12,
      seed: seeds[i % seeds.length],
      kind: i === 1 ? 'pine' : 'broad',
    });
    plant.position.set(p.x, FLOOR_Y, p.z);
    plant.rotation.y = i * 1.9;
    env.add(plant);
  });
}

// ============================================================
// 11. 假接触阴影 (每个落地家具一片)
// ============================================================
function buildBlobShadows(env: THREE.Group): void {
  // 地毯顶面在 FLOOR_Y + 0.515, 圆凳压在毯上 → 阴影要抬到毯面之上;
  // 其余家具落在地板上, 只留 2 mm。
  const yFloor = FLOOR_Y + 0.06;
  const yRug = RUG.y + RUG.thickness + 0.02;
  const add = (size: number, x: number, z: number, op: number, ry = 0, y = yFloor) => {
    env.add(blobShadow(size, x, y, z, op, ry));
  };
  add(58, FURNITURE.screen.x, FURNITURE.screen.z, 0.4, FURNITURE.screen.ry);
  add(34, FURNITURE.teaTable.x, FURNITURE.teaTable.z, 0.45, FURNITURE.teaTable.ry);
  add(22, FURNITURE.bonsai.x, FURNITURE.bonsai.z, 0.42, FURNITURE.bonsai.ry);
  for (const st of FURNITURE.stools) add(11, st.x, st.z, 0.4, 0, yRug);
  add(32, FURNITURE.cabinet.x, FURNITURE.cabinet.z, 0.44);
  for (const p of FURNITURE.plants) add(34, p.x, p.z, 0.38);
  if (DESKTOP) {
    add(18, FURNITURE.incense.x, FURNITURE.incense.z, 0.38);
    for (const l of FURNITURE.floorLamps) add(13, l.x, l.z, 0.4);
  }
}

// ============================================================
// 对外入口
// ============================================================
/**
 * 构建全部家具道具, 挂到 env 下 (env 由 environment.ts 加入 scene)。
 * mesh 预算: 家具合批 ~11 + 屏风裱面 4 + 植物 6 + 盆景树 3 + 灯笼组 5 + 阴影 13 ≈ 42。
 */
export function buildProps(env: THREE.Group): void {
  const batch = new Batch();
  batch.cast = DESKTOP;
  batch.receive = DESKTOP;

  buildScreen(batch);
  buildTeaTable(batch);
  for (const st of FURNITURE.stools) {
    buildStool(batch, st.x, st.z, Math.atan2(-st.x, -st.z));
  }
  buildBonsaiStand(batch, env); // 盆景树是独立 Group (含 InstancedMesh), 直接挂 env
  buildCabinet(batch);
  if (DESKTOP) {
    buildIncense(batch);
    for (const l of FURNITURE.floorLamps) buildFloorLamp(batch, l.x, l.z);
  }
  batch.flush(env);

  buildPlants(env);
  buildPendant(env);
  buildCornerLanterns(env);
  buildBlobShadows(env);
}

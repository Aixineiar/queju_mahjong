// ============================================================
// scene/env/plants.ts — 程序化植物工具箱 (盆景 / 大盆栽 / 竹帘)
// ------------------------------------------------------------
// 建模原则 (对应契约第 6 节性能红线与"不要用球体堆叠"):
//   1. 枝干一律用「锥度管道」taperedTubeGeo —— 沿 CatmullRom 曲线生成变径管,
//      天然弯曲且从根到梢连续收细, 比直圆柱/多段圆柱更像活物。
//      同一株植物的全部枝干几何合并成 1 个 mesh (M.bark), 1 次 draw call。
//   2. 叶团一律用 alphaTest 叶片卡片 + InstancedMesh, **不用球体**:
//      卡片随机朝向/缩放/翻转, 边缘自带透光缺口, 叶团才有体积与层次。
//      单株植物 = 1 个 trunk mesh + 1~2 个 leaf InstancedMesh。
//   3. 随机数用固定种子 mulberry32 —— 每次重建场景形态完全一致, 截图可回归对比。
//   4. 移动端 (IS_MOBILE): 分枝层级不变但叶卡数量减半, 省 fill rate 与顶点。
//
// 坐标: 所有植物的「根部」在局部原点 (0,0,0), 向上为 +Y。
//       props.ts 负责把盆/土/几架摆好, 再把植物放到土面上。
// ------------------------------------------------------------
import * as THREE from 'three';
import { M } from './materials.ts';
import { instanced, meshFromGeos, trs } from '../geom.ts';
import type { Pt3 } from '../geom.ts';
import { IS_MOBILE } from '../../constants.ts';

// ------------------------------------------------------------
// 基础工具
// ------------------------------------------------------------

/** 固定种子伪随机 (mulberry32): 场景重建形态稳定, 截图可回归 */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 单位化 (长度为 0 时返回 +Y, 避免 NaN 污染整条曲线) */
function norm3(v: Pt3): Pt3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (l < 1e-6) return [0, 1, 0];
  return [v[0] / l, v[1] / l, v[2] / l];
}

/**
 * 锥度管道几何: 沿 CatmullRom 曲线生成「起端半径 r0 → 末端半径 r1」的管体。
 *
 * 为什么不用 geom.tube: TubeGeometry 只能定半径, 枝干从根到梢必须连续收细,
 * 否则多段拼接口径突变、出现台阶。这里用 Frenet 标架自己铺环:
 *   环点 = P(t) + r(t)·(N·cosθ + B·sinθ), r(t) = lerp(r0, r1, t) · (1 + bulge·sin(πt))
 * bulge 让中段略鼓, 模拟枝干节间膨大 (竹/松的枝节感)。
 *
 * 绕序: three 的 Frenet 标架满足 N×B = T, 由 dS/da × T 的推导可知
 * (a, a+1, b) 的绕序得到朝外法线 (已验证), 因此下面索引顺序不要改。
 */
export function taperedTubeGeo(
  points: Pt3[],
  r0: number,
  r1: number,
  opts: { radial?: number; segs?: number; bulge?: number; caps?: boolean } = {}
): THREE.BufferGeometry {
  const radial = Math.max(3, opts.radial ?? 6);
  const segs = Math.max(2, opts.segs ?? (points.length - 1) * 3);
  const bulge = opts.bulge ?? 0;
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
  const frames = curve.computeFrenetFrames(segs, false);
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const P = new THREE.Vector3();
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    curve.getPointAt(t, P);
    const N = frames.normals[i];
    const B = frames.binormals[i];
    const r = (r0 + (r1 - r0) * t) * (1 + bulge * Math.sin(t * Math.PI));
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const cs = Math.cos(a);
      const sn = Math.sin(a);
      pos.push(P.x + (N.x * cs + B.x * sn) * r, P.y + (N.y * cs + B.y * sn) * r, P.z + (N.z * cs + B.z * sn) * r);
      uv.push(j / radial, t);
    }
  }
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j;
      const b = a + radial + 1;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

// ------------------------------------------------------------
// 分枝生长 (递归)
// ------------------------------------------------------------
interface BranchSeg {
  pts: Pt3[];
  r0: number;
  r1: number;
}
interface GrowCtx {
  segs: BranchSeg[];
  /** 末梢位置 (叶团挂点) */
  tips: Pt3[];
  rnd: () => number;
}

/**
 * 递归生长一条枝: 沿方向 d 走 steps 段, 每段加随机偏摆 + 轻微向上,
 * 到头后按 kids 个方向再分叉, 直到 depth 用尽 (depth=0 时记录末梢挂叶)。
 */
function growBranch(ctx: GrowCtx, from: Pt3, dir: Pt3, len: number, rad: number, depth: number) {
  const rnd = ctx.rnd;
  const steps = 3;
  const pts: Pt3[] = [[from[0], from[1], from[2]]];
  let p: Pt3 = [from[0], from[1], from[2]];
  let d = norm3(dir);
  for (let i = 0; i < steps; i++) {
    // 偏摆: 水平方向抖动大, 垂直方向只保留轻微向上 (枝干向光生长)
    d = norm3([d[0] + (rnd() - 0.5) * 0.55, d[1] + (rnd() - 0.5) * 0.3 + 0.06, d[2] + (rnd() - 0.5) * 0.55]);
    const s = len / steps;
    p = [p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s];
    pts.push(p);
  }
  ctx.segs.push({ pts, r0: rad, r1: rad * 0.58 });
  if (depth <= 0) {
    ctx.tips.push(p);
    return;
  }
  const kids = rnd() < 0.4 ? 3 : 2;
  for (let k = 0; k < kids; k++) {
    const a = rnd() * Math.PI * 2;
    const spread = 0.5 + rnd() * 0.5;
    const nd = norm3([d[0] * 0.7 + Math.cos(a) * spread, d[1] * 0.5 + 0.3, d[2] * 0.7 + Math.sin(a) * spread]);
    growBranch(ctx, p, nd, len * 0.62, rad * 0.6, depth - 1);
  }
}

/**
 * 在叶团中心撒 count 张叶片卡片 (压扁的椭球分布)。
 * 卡片是 1×1 平面, 由 InstancedMesh 的矩阵做缩放/朝向, 因此整团只需 1 次 draw call。
 */
function pushLeafCards(
  out: THREE.Matrix4[],
  c: Pt3,
  radius: number,
  count: number,
  size: number,
  rnd: () => number,
  flatten = 0.62
) {
  for (let i = 0; i < count; i++) {
    const a = rnd() * Math.PI * 2;
    const rr = Math.sqrt(rnd()) * radius;
    const x = c[0] + Math.cos(a) * rr;
    const z = c[2] + Math.sin(a) * rr;
    const y = c[1] + (rnd() - 0.5) * radius * flatten;
    const s = size * (0.72 + rnd() * 0.56);
    out.push(trs(x, y, z, s, s, s, rnd() * Math.PI * 2, (rnd() - 0.5) * 1.3, (rnd() - 0.5) * 1.1));
  }
}

/** 叶卡材质 + 几何 (全场景共用一份 PlaneGeometry, 由 InstancedMesh 复用) */
let _leafCard: THREE.PlaneGeometry | null = null;
function leafCardGeo() {
  if (!_leafCard) _leafCard = new THREE.PlaneGeometry(1, 1);
  return _leafCard;
}

// ------------------------------------------------------------
// 盆景 (曲干 + 递归分枝 + 层叠叶团)
// ------------------------------------------------------------
export interface BonsaiOpts {
  /** 整体缩放 */
  scale?: number;
  /** 随机种子: 不同盆景给不同种子即得不同形态 */
  seed?: number;
  /** 叶卡密度系数 (1 = 标准; 移动端内部再自动减半) */
  density?: number;
  /** 主干探出方向 (XZ 平面单位向量), 决定盆景"探枝"朝哪边 */
  lean?: Pt3;
}

/**
 * 松柏类盆景: 手写 S 形曲干 + 递归分枝 + 末梢层叠叶团。
 * 根部在局部原点, 总高约 1.35, 冠幅约 1.0。
 */
export function makeBonsaiTree(o: BonsaiOpts = {}): THREE.Group {
  const scale = o.scale ?? 1;
  const rnd = rng(o.seed ?? 20261018);
  const lean = norm3(o.lean ?? [1, 0, 0.35]);
  const density = (o.density ?? 1) * (IS_MOBILE ? 0.5 : 1);
  const g = new THREE.Group();

  // ---- 主干: 手写曲干 (曲干式的灵魂, 不用程序生成, 保证形体可控) ----
  const lx = lean[0];
  const lz = lean[2];
  const trunkPts: Pt3[] = [
    [0, 0, 0],
    [lx * 0.14, 0.2, lz * 0.14],
    [-lx * 0.05, 0.4, -lz * 0.05],
    [lx * 0.2, 0.6, lz * 0.2],
    [lx * 0.1, 0.78, lz * 0.1],
    [lx * 0.3, 0.94, lz * 0.3],
  ];
  const trunkGeo = taperedTubeGeo(trunkPts, 0.085, 0.036, { radial: 7, segs: 22, bulge: 0.06 });

  // ---- 分枝: 从主干中上部抽出 3 条主枝, 各自再递归 2 级 ----
  const ctx: GrowCtx = { segs: [], tips: [], rnd };
  const branchRoots: Array<{ at: Pt3; dir: Pt3; len: number; rad: number }> = [
    { at: [lx * 0.05, 0.5, lz * 0.05], dir: [-lx, 0.35, -lz], len: 0.42, rad: 0.042 },
    { at: [lx * 0.2, 0.66, lz * 0.2], dir: [lz, 0.42, -lx], len: 0.46, rad: 0.045 },
    { at: [lx * 0.28, 0.9, lz * 0.28], dir: [lx * 0.8 + lz * 0.6, 0.5, lz * 0.8 - lx * 0.6], len: 0.38, rad: 0.034 },
  ];
  for (const b of branchRoots) growBranch(ctx, b.at, b.dir, b.len, b.rad, 2);

  const branchGeos = ctx.segs.map((s) => taperedTubeGeo(s.pts, s.r0, s.r1, { radial: 5, segs: 9, bulge: 0.08 }));
  const barkMesh = meshFromGeos([trunkGeo, ...branchGeos], M.bark);
  if (barkMesh) g.add(barkMesh);

  // ---- 叶团: 每个末梢一团 + 主干顶一团 (层次: 深色垫底 + 亮色覆盖) ----
  const darkCards: THREE.Matrix4[] = [];
  const lightCards: THREE.Matrix4[] = [];
  const padR = 0.2;
  for (const tip of ctx.tips) {
    pushLeafCards(darkCards, tip, padR * 1.15, Math.max(2, Math.round(3 * density)), 0.44, rnd);
    pushLeafCards(lightCards, [tip[0], tip[1] + 0.06, tip[2]], padR, Math.max(2, Math.round(4 * density)), 0.4, rnd);
  }
  const crownTop: Pt3 = [lx * 0.32, 1.0, lz * 0.32];
  pushLeafCards(darkCards, crownTop, 0.3, Math.max(3, Math.round(5 * density)), 0.5, rnd);
  pushLeafCards(
    lightCards,
    [crownTop[0], crownTop[1] + 0.08, crownTop[2]],
    0.26,
    Math.max(3, Math.round(6 * density)),
    0.46,
    rnd
  );

  const dark = instanced(leafCardGeo(), M.leafDark, darkCards);
  const light = instanced(leafCardGeo(), M.leaf, lightCards);
  dark.castShadow = !IS_MOBILE;
  light.castShadow = !IS_MOBILE;
  g.add(dark, light);

  if (barkMesh) barkMesh.castShadow = !IS_MOBILE;
  g.scale.setScalar(scale);
  return g;
}

// ------------------------------------------------------------
// 大盆栽 (陶盆 + 主干 + 阔叶/松针)
// ------------------------------------------------------------
export interface PottedOpts {
  scale?: number;
  seed?: number;
  density?: number;
  /** broad = 阔叶 (榕/柿), pine = 松针 (叶更暗更细) */
  kind?: 'broad' | 'pine';
  /** 是否自带盆 (默认 true; 由 props 自己摆盆时传 false) */
  pot?: boolean;
}

/**
 * 大盆栽: 车削陶盆 + 土面 + 主干 + 3 级递归分枝 + 叶团。
 * 根部在局部原点, 总高约 2.6 (含盆)。
 */
export function makePottedPlant(o: PottedOpts = {}): THREE.Group {
  const scale = o.scale ?? 1;
  const rnd = rng(o.seed ?? 77123);
  const density = (o.density ?? 1) * (IS_MOBILE ? 0.5 : 1);
  const kind = o.kind ?? 'broad';
  const g = new THREE.Group();
  const potH = 0.62;

  // ---- 陶盆 (车削: 收底 + 外鼓 + 折沿) ----
  // 2026-12-20 第二轮: 旧 profile 停在内壁 [0.45, potH−0.08] 处, 而 latheGeo 会在
  // 末尾 r>0 时自动补一个 (0,last.y) 轴心点 —— 等于又在 y=.54 封了一张 celadon
  // 平盖, 把 y=.52 的土面 CircleGeometry 盖在下面 (俯看只见白瓷盆心, 与盆景同根
  // 因)。这里显式把内壁下挖到 y=potH−.16=.46 的盆底并补 [0, .46] 轴心点, 土面
  // y=.52 (.46<.52<.62 盆沿) 半径 .46 略嵌内壁 (该高内壁半径 .4425)。
  if (o.pot !== false) {
    const potProfile: Array<[number, number]> = [
      [0.0, 0.0],
      [0.3, 0.0],
      [0.33, 0.05],
      [0.42, 0.26],
      [0.46, potH - 0.09],
      [0.52, potH - 0.06],
      [0.53, potH],
      [0.47, potH],
      [0.45, potH - 0.08],
      [0.42, potH - 0.16],
      [0.0, potH - 0.16],
    ];
    const potMesh = new THREE.Mesh(latheGeo(potProfile, IS_MOBILE ? 14 : 22), M.celadon);
    potMesh.castShadow = !IS_MOBILE;
    potMesh.receiveShadow = !IS_MOBILE;
    g.add(potMesh);
    // 土面 (略低于盆沿, 避免与盆口共面)
    const soil = new THREE.Mesh(new THREE.CircleGeometry(0.46, IS_MOBILE ? 12 : 20), M.soil);
    soil.rotation.x = -Math.PI / 2;
    soil.position.y = potH - 0.1;
    g.add(soil);
  }
  const baseY = o.pot === false ? 0 : potH - 0.12;

  // ---- 主干: 微弯向上 (重心略偏, 避免呆板的正直立) ----
  const trunkPts: Pt3[] = [
    [0, baseY, 0],
    [0.06, baseY + 0.42, 0.03],
    [-0.02, baseY + 0.84, 0.07],
    [0.09, baseY + 1.24, 0.02],
    [0.04, baseY + 1.5, 0.06],
  ];
  const trunkGeo = taperedTubeGeo(trunkPts, 0.075, 0.032, { radial: 7, segs: 20, bulge: 0.05 });

  // ---- 分枝: 从主干 3 处抽枝, 递归 3 级 ----
  const ctx: GrowCtx = { segs: [], tips: [], rnd };
  const roots: Array<{ y: number; dir: Pt3; len: number; rad: number }> = [
    { y: 0.55, dir: [1, 0.5, 0.3], len: 0.62, rad: 0.04 },
    { y: 0.95, dir: [-0.7, 0.55, 0.7], len: 0.58, rad: 0.038 },
    { y: 1.28, dir: [0.4, 0.7, -0.8], len: 0.5, rad: 0.032 },
  ];
  for (const r of roots) {
    growBranch(ctx, [0.02, baseY + r.y, 0.04], r.dir, r.len, r.rad, 3);
  }
  const branchGeos = ctx.segs.map((s) => taperedTubeGeo(s.pts, s.r0, s.r1, { radial: 5, segs: 8, bulge: 0.07 }));
  const barkMesh = meshFromGeos([trunkGeo, ...branchGeos], M.bark);
  if (barkMesh) {
    barkMesh.castShadow = !IS_MOBILE;
    g.add(barkMesh);
  }

  // ---- 叶团 ----
  const cards: THREE.Matrix4[] = [];
  const accent: THREE.Matrix4[] = [];
  const padR = kind === 'pine' ? 0.24 : 0.3;
  const cardSize = kind === 'pine' ? 0.5 : 0.62;
  const perTip = Math.max(2, Math.round((kind === 'pine' ? 4 : 5) * density));
  for (const tip of ctx.tips) {
    pushLeafCards(cards, tip, padR, perTip, cardSize, rnd, 0.7);
    if (kind === 'broad')
      pushLeafCards(accent, tip, padR * 0.8, Math.max(1, Math.round(2 * density)), cardSize * 0.8, rnd);
  }
  // 冠顶
  pushLeafCards(cards, [0.04, baseY + 1.62, 0.06], 0.36, Math.max(3, Math.round(6 * density)), cardSize, rnd);
  const leafMat = kind === 'pine' ? M.leafDark : M.leaf;
  const leaves = instanced(leafCardGeo(), leafMat, cards);
  leaves.castShadow = !IS_MOBILE;
  g.add(leaves);
  if (accent.length) {
    const accentMesh = instanced(leafCardGeo(), kind === 'pine' ? M.leaf : M.leafDark, accent);
    g.add(accentMesh);
  }

  g.scale.setScalar(scale);
  return g;
}

/** 车削几何 (不建 mesh, 便于调用方按材质合批) */
function latheGeo(profile: Array<[number, number]>, segments: number): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  const first = profile[0];
  const last = profile[profile.length - 1];
  if (first[0] > 1e-5) pts.push(new THREE.Vector2(0, first[1]));
  for (const [r, y] of profile) pts.push(new THREE.Vector2(Math.max(0, r), y));
  if (last[0] > 1e-5) pts.push(new THREE.Vector2(0, last[1]));
  return new THREE.LatheGeometry(pts, segments);
}

// ------------------------------------------------------------
// 竹帘 (墙面/隔断用, 可选道具)
// ------------------------------------------------------------
export interface BambooScreenOpts {
  w?: number;
  h?: number;
  /** 竹条数量 (桌面端默认 24, 移动端减半) */
  slats?: number;
}

/**
 * 竹帘: 一排等距细竹条 (instanced) + 上下两根横杆 + 吊绳。
 * 挂在墙面或作隔断, 局部原点在帘子中心。
 */
export function makeBambooScreen(o: BambooScreenOpts = {}): THREE.Group {
  const w = o.w ?? 3.4;
  const h = o.h ?? 2.2;
  const slats = o.slats ?? (IS_MOBILE ? 12 : 24);
  const g = new THREE.Group();
  // 竹条: 细长圆柱, 用 instanced 一次画完
  const slatGeo = new THREE.CylinderGeometry(0.038, 0.038, h, 5, 1, true);
  const mats: THREE.Matrix4[] = [];
  for (let i = 0; i < slats; i++) {
    const x = -w / 2 + (i / (slats - 1)) * w;
    mats.push(trs(x, 0, (i % 2) * 0.012, 1, 1, 1, 0, 0, (i % 2 ? 1 : -1) * 0.004));
  }
  g.add(instanced(slatGeo, M.bamboo, mats));
  // 上下横杆 (略粗, 收住竹条端头)
  const rodGeo = new THREE.CylinderGeometry(0.06, 0.06, w + 0.18, 8);
  for (const y of [h / 2 - 0.05, -h / 2 + 0.05]) {
    const rod = new THREE.Mesh(rodGeo, M.bamboo);
    rod.rotation.z = Math.PI / 2;
    rod.position.y = y;
    g.add(rod);
  }
  // 吊绳 (从顶杆两端斜拉到挂点)
  const cordGeo = new THREE.CylinderGeometry(0.014, 0.014, 0.55, 4);
  for (const sx of [-1, 1]) {
    const cord = new THREE.Mesh(cordGeo, M.lanternFrame);
    cord.position.set(sx * (w / 2 - 0.12), h / 2 + 0.24, 0);
    cord.rotation.z = -sx * 0.32;
    g.add(cord);
  }
  return g;
}

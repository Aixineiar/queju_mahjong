// ============================================================
// scene/table.ts — 牌桌几何 (线脚重构版 · 从 scene.ts 拆出)
// ------------------------------------------------------------
// 建模原则: 用「截面轮廓扫掠」代替长方体堆叠, 用「车削」做桌腿, 用「管道」做
// 罗锅枨/牙板起线/卷草, 用「实例化」做铆钉 —— 目标是"真实家具"而不是"盒子堆叠"。
//
// 尺寸锚点 (只读, 与 CFG 一致; 改动会破坏 board / 动画 / 拾取):
//   桌面外沿 23 (半 11.5) / 中央洞 3.4 / 绒布厚 0.4 / 木框高 0.8 / 压边 0.5
//   牌墙 7.6 / 手牌 9.1 / 副露 9.95 —— 可用平面完全保持无遮挡。
//   **外轮廓严格不超出 ±11.5**: 木框冰盘沿峰 11.47, 黄铜包角最外 11.482。
//   木框内立面仍是 11.00 (= halfOuter - rimWidth, 与旧版一致), 绒布/压边
//   宽度与旧版逐毫米对齐, 副露牌 (最远 10.45) 与压边金线 (10.5~11.0) 不受影响。
//
// 木作 UV 约定: 扫掠体的 UV 用世界单位 (u = 沿桌沿长度, v = 沿截面弧长),
// 木纹 repeat = 1/4.6 即每 4.6 世界单位一段木纹 —— 与旧版 box 的 repeat 5/23
// 完全同尺度, 也和 materials.ts 里家具的贴图密度一致。车削件 (LatheGeometry)
// 的 UV 是归一化的, 单独一套 repeat。
//
// 材质全部来自 env/materials.ts: 共享材质用 M.*, 需要独立 repeat 的木作用
// woodMaterial() 工厂 (由 materials.ts 统一登记释放)。
// 合批: 全桌 13 个 mesh (旧版约 40), 见 buildTableMesh 末尾的合并段。
// ------------------------------------------------------------
import * as THREE from 'three';
import { sceneRefs } from '../state/scene-refs.ts';
import { CFG } from '../constants.ts';
import { M, woodMaterial } from './env/materials.ts';
import { TABLE_LEG_Y, TABLE_LEG_SHOULDER_Y } from './env/layout.ts';
import {
  instanced,
  lathe,
  mergeGeos,
  mouldingX,
  mouldingY,
  mouldingZ,
  setShadowFlags,
  trs,
  tube,
  type Profile,
} from './geom.ts';

// 桌面布局锚点 (全部派生自 CFG, 与旧版数值一致)
export function tableLayout() {
  const { outerSize, holeSize, feltHeight, woodHeight, rimWidth } = CFG.table;
  const { trayBottomY, glassY } = CFG.dice;
  const halfOuter = outerSize / 2,
    halfHole = holeSize / 2;
  const feltWidth = (outerSize - holeSize - 2 * rimWidth) / 2;
  const feltY = feltHeight / 2,
    frameY = woodHeight / 2,
    frameThickness = rimWidth;
  const trayDepth = 0.6;
  const trayBottomCenterY = trayBottomY - trayDepth / 2;
  const wallH = glassY - trayBottomY,
    wallCenterY = trayBottomY + wallH / 2,
    wallThick = 0.15;
  return {
    outerSize,
    holeSize,
    feltHeight,
    woodHeight,
    rimWidth,
    trayBottomY,
    glassY,
    halfOuter,
    halfHole,
    feltWidth,
    feltY,
    frameY,
    frameThickness,
    trayDepth,
    trayBottomCenterY,
    wallH,
    wallCenterY,
    wallThick,
  };
}

// ============================================================
// 几何小工具
// ============================================================

/** 截面镜像 (x → -x)。ExtrudeGeometry 内部会归一化绕向, 直接镜像即可。 */
function mirror(profile: Profile): Profile {
  return profile.map(([x, y]) => [-x, y] as [number, number]);
}

/**
 * 边 (a→b) 的外法线。约定: 截面折线自下而上/逆时针时, 材料在折线左侧,
 * 外法线 = normalize(dy, -dx)。
 */
function edgeNormal(a: [number, number], b: [number, number]): [number, number] {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const l = Math.hypot(dx, dy) || 1;
  return [dy / l, -dx / l];
}

/**
 * 开放折线的法向偏移 (斜接): 每个顶点沿角平分线偏移 d, 按 1/cos(θ/2) 补偿
 * 斜接长度。d > 0 向外 (远离材料), d < 0 向内。用于生成与线脚严格共形的
 * 黄铜包角片截面 —— 因此包角与木框贴合, 不会出现"倒角悬空"。
 */
function offsetPath(path: Profile, d: number): Profile {
  const n = path.length;
  const out: Profile = [];
  for (let i = 0; i < n; i++) {
    const cur = path[i];
    // 端点用单边法线, 内部顶点用角平分线
    const nIn = i > 0 ? edgeNormal(path[i - 1], cur) : null;
    const nOut = i < n - 1 ? edgeNormal(cur, path[i + 1]) : null;
    const a = nIn ?? nOut!;
    const b = nOut ?? nIn!;
    let mx = a[0] + b[0],
      my = a[1] + b[1];
    const ml = Math.hypot(mx, my) || 1;
    mx /= ml;
    my /= ml;
    // cos(θ/2): 平分线与边法线的点积; 夹紧避免尖角处 miter 爆炸
    const cosHalf = Math.max(0.45, mx * a[0] + my * a[1]);
    const k = d / cosHalf;
    out.push([cur[0] + mx * k, cur[1] + my * k]);
  }
  return out;
}

/** 几何归一化为非索引: mergeGeometries 要求所有输入的索引状态一致 */
function nonIndexed(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geo.index) return geo;
  const out = geo.toNonIndexed();
  geo.dispose();
  return out;
}

/**
 * 合并一组 mesh 的几何为单 mesh (同材质合批)。输入 mesh 本身不进场景。
 *
 * 关键: 必须先把每个 mesh 的 position/rotation/scale **烘进几何** 再合并。
 * mergeGeometries 只拼接顶点缓冲, 不看 Object3D 变换 —— 旧实现直接取
 * m.geometry 丢掉变换, 于是所有靠 mesh.position 摆放的构件 (4 条绒布、
 * 压边条、牙板、罗锅枨、骰盘壁) 全部塌到原点叠成一坨, 表现为桌面中心
 * 出现一块巨大的白色/绿色平板。这里统一用 updateMatrix + applyMatrix4 修正。
 */
function merged(meshes: Array<THREE.Mesh | null>, mat: THREE.Material): THREE.Mesh | null {
  const geos: THREE.BufferGeometry[] = [];
  for (const m of meshes) {
    if (!m) continue;
    const g = nonIndexed(m.geometry);
    // 只在确实有变换时才烘矩阵, 省掉无谓的 4x4 乘法
    m.updateMatrix();
    if (!m.matrix.equals(_IDENTITY)) g.applyMatrix4(m.matrix);
    geos.push(g);
  }
  const geo = mergeGeos(geos);
  return geo ? new THREE.Mesh(geo, mat) : null;
}

/** 单位矩阵常量 (合并时判断是否需要烘变换) */
const _IDENTITY = new THREE.Matrix4();

/** 倒角方形截面 (x → +X, y → +Z), 用于 mouldingY 的方形构件 (肩托/盘底) */
function squareSection(half: number, chamfer: number): Profile {
  const h = half,
    c = chamfer;
  return [
    [-h + c, -h],
    [h - c, -h],
    [h, -h + c],
    [h, h - c],
    [h - c, h],
    [-h + c, h],
    [-h, h - c],
    [-h, -h + c],
  ];
}

/**
 * 逐三角形按顶点法线校正绕向。
 * 本文件的扫掠体都显式给定了法线 (平滑/硬角由法线拆点控制), 所以绕向只需保证
 * 「正面朝向法线方向」—— 逐三角形比对几何法线与顶点法线, 反向就交换后两个索引。
 * 比整体有向体积判定更稳: 斜接包角是开口曲面 (起端是斜接平面, 与相邻段拼合
 * 才闭合), 有向体积对它无意义。
 */
function alignWinding(geo: THREE.BufferGeometry) {
  const idx = geo.getIndex();
  if (!idx) return;
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  const n = geo.getAttribute('normal') as THREE.BufferAttribute;
  // 索引 buffer 是 Uint16Array/Uint32Array: 用 unknown 中转再当可写数字数组用
  const a = idx.array as unknown as number[];
  const va = new THREE.Vector3(),
    vb = new THREE.Vector3(),
    vc = new THREE.Vector3(),
    e1 = new THREE.Vector3(),
    e2 = new THREE.Vector3(),
    gn = new THREE.Vector3(),
    vn = new THREE.Vector3(),
    tmp = new THREE.Vector3();
  for (let i = 0; i < a.length; i += 3) {
    va.fromBufferAttribute(p, a[i]);
    vb.fromBufferAttribute(p, a[i + 1]);
    vc.fromBufferAttribute(p, a[i + 2]);
    e1.subVectors(vb, va);
    e2.subVectors(vc, va);
    gn.crossVectors(e1, e2);
    vn.set(0, 0, 0);
    vn.add(tmp.fromBufferAttribute(n, a[i]));
    vn.add(tmp.fromBufferAttribute(n, a[i + 1]));
    vn.add(tmp.fromBufferAttribute(n, a[i + 2]));
    if (gn.dot(vn) < 0) {
      const t = a[i + 1];
      a[i + 1] = a[i + 2];
      a[i + 2] = t;
    }
  }
  idx.needsUpdate = true;
}

// ============================================================
// 环形线脚: 截面沿矩形路径扫掠 + 四角 45° 斜接 (mitre)
// ============================================================
// 为什么不用 4 条 mouldingX 拼: 直角拼接会在四角留下缺口, 或者两条挤出件在角部
// 重叠导致共面 z-fighting。真正的画框/桌框是 45° 斜接的 —— 这里直接按斜接构造:
// 截面顶点 (ρ, y) 在角 (±1, ±1) 处映射为 (±ρ, y, ±ρ), 相邻两条边共享这组位置
// → 水密、无缝、无共面。
//
// 法线: 截面折线在「软角」处共享顶点做平滑过渡, 在「硬角」(>40°) 处拆成两条
// 法线, 保证冰盘沿的圆润与压条棱角的锐利同时成立。

interface ProfRing {
  /** 截面顶点位置 (ρ = 距桌心的径向距离, y = 高度) */
  pos: Array<[number, number]>;
  /** 对应顶点法线 (nρ, ny) */
  nrm: Array<[number, number]>;
  /** 沿截面折线的累计弧长 (UV 的 v) */
  arc: number[];
  /** linkAfter[r] = 第 r 行与第 r+1 行 (末行绕回第 0 行) 之间是否连面 */
  linkAfter: boolean[];
}

const HARD_ANGLE = Math.cos((40 * Math.PI) / 180);

function profileRing(profile: Profile): ProfRing {
  const n = profile.length;
  const edgeN: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) edgeN.push(edgeNormal(profile[i], profile[(i + 1) % n]));
  const pos: Array<[number, number]> = [];
  const nrm: Array<[number, number]> = [];
  const arc: number[] = [];
  const linkAfter: boolean[] = [];
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const p = profile[i];
    const nIn = edgeN[(i - 1 + n) % n];
    const nOut = edgeN[i];
    const dot = nIn[0] * nOut[0] + nIn[1] * nOut[1];
    if (dot >= HARD_ANGLE) {
      // 软角: 一条平均法线, 与前后行共享顶点 (平滑过渡)
      let mx = nIn[0] + nOut[0],
        my = nIn[1] + nOut[1];
      const ml = Math.hypot(mx, my) || 1;
      mx /= ml;
      my /= ml;
      pos.push([p[0], p[1]]);
      nrm.push([mx, my]);
      arc.push(acc);
      linkAfter.push(true);
    } else {
      // 硬角: 同一位置拆两条法线。前一行连上一段 (与前一顶点共享),
      // 后一行连下一段; 两行之间不连面 → 棱线保持锐利。
      pos.push([p[0], p[1]]);
      nrm.push([nIn[0], nIn[1]]);
      arc.push(acc);
      linkAfter.push(false);
      pos.push([p[0], p[1]]);
      nrm.push([nOut[0], nOut[1]]);
      arc.push(acc);
      linkAfter.push(true);
    }
    acc += Math.hypot(profile[(i + 1) % n][0] - p[0], profile[(i + 1) % n][1] - p[1]);
  }
  return { pos, nrm, arc, linkAfter };
}

/** 四个平面角 (NE → SE → SW → NW), 相邻两角构成一条桌沿 */
const CORNERS: Array<[number, number]> = [
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
];

/** 闭合环形线脚 (水密): 截面沿方形路径扫掠, 四角 45° 斜接 */
function mitredRing(profile: Profile): THREE.BufferGeometry {
  const ring = profileRing(profile);
  const rows = ring.pos.length;
  const Rm = profile.reduce((s, p) => s + p[0], 0) / profile.length; // 名义半边长
  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];

  for (let k = 0; k < 4; k++) {
    const A = CORNERS[k],
      B = CORNERS[(k + 1) % 4];
    // 该桌沿的平面外法线 = 两端角的平均方向
    const ex = (A[0] + B[0]) / 2,
      ez = (A[1] + B[1]) / 2;
    const u0 = k * 2 * Rm,
      u1 = (k + 1) * 2 * Rm;
    const base = pos.length / 3;
    for (let r = 0; r < rows; r++) {
      const [rho, y] = ring.pos[r];
      const [nr, ny] = ring.nrm[r];
      const v = ring.arc[r];
      pos.push(A[0] * rho, y, A[1] * rho);
      nrm.push(ex * nr, ny, ez * nr);
      uv.push(u0, v);
      pos.push(B[0] * rho, y, B[1] * rho);
      nrm.push(ex * nr, ny, ez * nr);
      uv.push(u1, v);
    }
    for (let r = 0; r < rows; r++) {
      if (!ring.linkAfter[r]) continue;
      const r2 = (r + 1) % rows;
      const a0 = base + r * 2,
        b0 = a0 + 1;
      const a1 = base + r2 * 2,
        b1 = a1 + 1;
      idx.push(a0, b0, b1, a0, b1, a1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  alignWinding(geo);
  return geo;
}

/**
 * 从一个斜接角沿桌沿扫掠截面 (黄铜包角片用): 起端是斜接环 (与相邻段拼合),
 * 末端平口用三角剖分封盖。两条相邻桌沿各扫一段 → 拼成 L 形包角。
 * `dir` = 该桌沿自角点向外延伸的平面单位方向。
 */
function mitredSweep(
  profile: Profile,
  corner: [number, number],
  dir: [number, number],
  length: number
): THREE.BufferGeometry {
  const ring = profileRing(profile);
  const rows = ring.pos.length;
  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  // 该桌沿的平面外法线: 与 dir 垂直, 取指向远离桌心的一侧
  let nx = -dir[1],
    nz = dir[0];
  if (nx * corner[0] + nz * corner[1] < 0) {
    nx = -nx;
    nz = -nz;
  }
  for (let r = 0; r < rows; r++) {
    const [rho, y] = ring.pos[r];
    const [nr, ny] = ring.nrm[r];
    const v = ring.arc[r];
    const cx = corner[0] * rho,
      cz = corner[1] * rho;
    pos.push(cx, y, cz);
    nrm.push(nx * nr, ny, nz * nr);
    uv.push(0, v);
    pos.push(cx + dir[0] * length, y, cz + dir[1] * length);
    nrm.push(nx * nr, ny, nz * nr);
    uv.push(length, v);
  }
  for (let r = 0; r < rows; r++) {
    if (!ring.linkAfter[r]) continue;
    const r2 = (r + 1) % rows;
    const a0 = r * 2,
      b0 = a0 + 1;
    const a1 = r2 * 2,
      b1 = a1 + 1;
    idx.push(a0, b0, b1, a0, b1, a1);
  }
  // 平口端盖: 用去重后的截面轮廓三角剖分 (硬角拆点在 ring.pos 里有重合点)
  const contour: THREE.Vector2[] = [];
  const rowToCap: number[] = [];
  for (let r = 0; r < rows; r++) {
    const [rho, y] = ring.pos[r];
    const prev = contour[contour.length - 1];
    if (prev && Math.abs(prev.x - rho) < 1e-6 && Math.abs(prev.y - y) < 1e-6) {
      rowToCap[r] = contour.length - 1;
    } else {
      rowToCap[r] = contour.length;
      contour.push(new THREE.Vector2(rho, y));
    }
  }
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  const capBase = pos.length / 3;
  for (const c of contour) {
    pos.push(corner[0] * c.x + dir[0] * length, c.y, corner[1] * c.x + dir[1] * length);
    nrm.push(dir[0], 0, dir[1]);
    uv.push(c.x, c.y);
  }
  for (const t of tris) idx.push(capBase + t[0], capBase + t[1], capBase + t[2]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  alignWinding(geo);
  return geo;
}

// ============================================================
// 桌框截面: 五层线脚 (外凸-内凹-外凸的真实节奏)
// ============================================================
// 坐标: ρ = 距桌心的径向距离, y = 高度 (桌框底面 0 → 顶面 0.86)。
// 自下而上: ① 基层立板 → ② 内凹束腰 → ③ 托腮 (外凸圆线) →
//           ④ 内凹束腰二 → ⑤ 冰盘沿 (最外凸的圆角封边) + 顶部平台。
// 内侧另做一道「内凹压边」, 在绒布上方留一道阴影线 (绒布与木框的交界)。
// 外轮廓的竖直面都是扫掠体的侧壁, 木纹沿桌沿走 —— 这是扫掠建模比 box 堆叠
// 更像实木的地方。
const FRAME_TOP = 0.86;
const FRAME_BOTTOM = 0;

/** 木框外轮廓 (自底向上) */
function frameOuter(R: number): Profile {
  return [
    [R - 0.19, FRAME_BOTTOM], // 0 底面外端
    [R - 0.14, 0.025], // 1 底倒角
    [R - 0.11, 0.075], // 2
    [R - 0.13, 0.14], // 3 ① 基层立板
    [R - 0.23, 0.175], // 4 ② 束腰起
    [R - 0.32, 0.21], // 5
    [R - 0.34, 0.245], // 6 束腰最深
    [R - 0.31, 0.28], // 7
    [R - 0.2, 0.315], // 8 ③ 托腮起
    [R - 0.09, 0.35], // 9
    [R - 0.03, 0.385], // 10 托腮峰
    [R - 0.06, 0.42], // 11
    [R - 0.16, 0.455], // 12 ← 黄铜包角下沿
    [R - 0.26, 0.49], // 13 ④ 束腰二起
    [R - 0.3, 0.53], // 14 束腰二最深
    [R - 0.25, 0.575], // 15
    [R - 0.14, 0.615], // 16 ⑤ 冰盘沿起
    [R - 0.04, 0.655], // 17
    [R, 0.7], // 18 冰盘沿峰 (最外)
    [R - 0.01, 0.745], // 19
    [R - 0.05, 0.785], // 20
    [R - 0.12, 0.822], // 21
    [R - 0.19, 0.848], // 22
    [R - 0.25, FRAME_TOP], // 23 顶部平台外端
  ];
}

/** 木框内轮廓 (自顶向下): 内立面 + 内凹压边 (绒布上方的阴影线) */
function frameInner(ri: number): Profile {
  return [
    [ri, FRAME_TOP], // 顶部平台内端
    [ri, 0.62], // 内立面上段
    [ri - 0.045, 0.585], // 内凹压边起
    [ri - 0.05, 0.5], // 压边最深
    [ri - 0.045, 0.45], // 压边收
    [ri, 0.425], // 回到内立面
  ];
}

/** 完整木框截面 (逆时针闭合) */
function frameSection(R: number, ri: number): Profile {
  return [[ri, FRAME_BOTTOM], ...frameOuter(R), ...frameInner(ri)];
}

/**
 * 黄铜包角片截面: 木框外轮廓「上段」的法向薄壳 ——
 * 外表面外扩 0.012 (贴合木框且不共面), 内表面缩进 0.026 (埋进木料)。
 * 两端切口因此正好落在木框表面: 从外面看是一圈真实的金属包边端头,
 * 不会悬空、不会透缝。
 */
function cornerCapSection(R: number): Profile {
  const path = frameOuter(R).slice(8); // 托腮起 → 顶部平台外端
  const outer = offsetPath(path, 0.012);
  const inner = offsetPath(path, -0.026);
  return [...outer, ...inner.reverse()];
}

// ============================================================
// 桌腿 (车削): 腿身 → 腿肩托 → 铜箍 → 足垫
// ------------------------------------------------------------
// 2026-10 比例重规划: 地板从"桌面下方 4.2 单位"(≈15 cm) 落到真实桌高 720 mm,
// 桌腿必须跟着变长。做法是**分段映射 y**: 足部珠段 (原 -3.6~-2.34) 整体平移到
// 地板附近, 肩部以上 (≥ -1.2) 保持原样, 中间腿身线性拉长 —— 这样腿型的
// "下珠—中珠—肩下箍"节奏不变, 只是腿身变高, 不会把装饰珠抻成一根竹竿。
// ============================================================
/** 旧几何的足部珠段顶端 (此点以下整段平移) */
const LEG_OLD_BULB_TOP = -2.34;
/**
 * 新几何里足部珠段顶端的位置。足垫底面旧坐标 -3.84, 平移后必须正好落在
 * **地毯面** (毯厚 17.5 mm + 2 mm) 上 → 偏移量 = FLOOR_Y + 0.5 + 3.84。
 * 牌桌本来就站在地毯上, 若落到地板面, 四个桌脚会整个埋进毯体。
 */
const LEG_NEW_BULB_TOP = TABLE_LEG_Y + 2.0;

/** 腿/足垫/铜箍的旧 y → 新 y */
function legY(y: number): number {
  if (y >= TABLE_LEG_SHOULDER_Y) return y; // 肩部以上保持原样
  if (y <= LEG_OLD_BULB_TOP) return y + (LEG_NEW_BULB_TOP - LEG_OLD_BULB_TOP); // 足部整段平移
  // 腿身: 旧 [-2.34, -1.2] → 新 [LEG_NEW_BULB_TOP, -1.2] 线性拉伸
  const t = (y - LEG_OLD_BULB_TOP) / (TABLE_LEG_SHOULDER_Y - LEG_OLD_BULB_TOP);
  return LEG_NEW_BULB_TOP + t * (TABLE_LEG_SHOULDER_Y - LEG_NEW_BULB_TOP);
}

/**
 * 腿身截面放大: 真实麻将桌腿直径 ≈ 60 mm (旧几何 0.4 单位 = 14 mm),
 * 按 1.75 倍加粗, 同时腿长拉伸后不会显得细如竹签。
 */
const LEG_R = 1.75;

/** 车削腿身: 自下而上 (y 递增, Lathe 法线才朝外), 每段多点保证圆润过渡 */
function legProfile(): Profile {
  return [
    [0.185, -3.5], // 腿脚 (埋进铜箍)
    [0.192, -3.36],
    [0.21, -3.18],
    [0.228, -3.08], // 下珠
    [0.208, -2.98],
    [0.2, -2.86],
    [0.207, -2.72],
    [0.228, -2.58],
    [0.258, -2.46],
    [0.278, -2.34], // 中珠
    [0.258, -2.22],
    [0.248, -2.08],
    [0.252, -1.92],
    [0.268, -1.76],
    [0.302, -1.62],
    [0.342, -1.52],
    [0.402, -1.42],
    [0.422, -1.34], // 肩下箍 (露在肩托外)
    [0.36, -1.2], // 收进肩托
    [0.34, -0.9],
    [0.335, -0.55],
    [0.345, -0.25],
    [0.38, -0.06],
    [0.4, 0], // 腿顶 (顶住桌框底面)
  ].map(([r, y]) => [r * LEG_R, legY(y)] as [number, number]);
}

/** 足部铜箍 (上下双珠线脚) */
function ferruleProfile(): Profile {
  return [
    [0.2, -3.34],
    [0.232, -3.38],
    [0.222, -3.44],
    [0.216, -3.5],
    [0.228, -3.55],
    [0.212, -3.6],
    [0.196, -3.62],
  ].map(([r, y]) => [r * LEG_R, legY(y)] as [number, number]);
}

/** 木足垫 (底部倒角) */
function footPadProfile(): Profile {
  return [
    [0.222, -3.84], // 底面 (落在地板上)
    [0.252, -3.8], // 倒角
    [0.258, -3.74],
    [0.246, -3.64],
    [0.208, -3.58],
    [0.19, -3.54],
  ].map(([r, y]) => [r * LEG_R, legY(y)] as [number, number]);
}

// ============================================================
// 牙板 (壸门曲线下沿) + 角撑 (卷草轮廓)
// 真实麻将桌的牙板高 100~130 mm (旧几何 1.06 单位 = 37 mm 太浅)
// ============================================================
const APRON_TOP = 0.02;
const APRON_LOW_END = -3.3;
const APRON_LOW_MID = -2.55;

/** 牙板下沿曲线 (u = |x| / 半长): 端点切线水平, 与腿根平滑接合; 中央最平缓 */
function apronRise(u: number): number {
  return APRON_LOW_END + (APRON_LOW_MID - APRON_LOW_END) * Math.pow(1 - u * u, 1.5);
}

/** 牙板轮廓: 上沿平直贴桌框, 下沿为壸门曲线 */
function apronSection(halfLen: number): Profile {
  const N = 40;
  const pts: Profile = [
    [halfLen, APRON_TOP],
    [-halfLen, APRON_TOP],
    [-halfLen, APRON_LOW_END],
  ];
  for (let i = 1; i < N; i++) {
    const x = -halfLen + (i / N) * 2 * halfLen;
    pts.push([x, apronRise(Math.abs(x) / halfLen)]);
  }
  pts.push([halfLen, APRON_LOW_END]);
  return pts;
}

/**
 * 角撑 (牙嘴) 轮廓: 位于桌角对角竖直平面内, x = 沿对角线的径向距离。
 * 上沿埋进牙板, 外立面与牙板外皮齐平, 下沿内凹收成卷草颈 (卷草头另用管道)。
 * y 随牙板加高 (到 -1.55 ≈ 54 mm) 一起下探到 -3.0 (105 mm)。
 */
function cornerBraceSection(): Profile {
  return [
    [14.95, -0.55], // 顶内 (埋进牙板)
    [15.74, -0.55], // 顶外
    [15.78, -1.9], // 外立面 (与牙板外皮齐平)
    [15.72, -2.5],
    [15.6, -2.95], // 下尖
    [15.42, -3.05], // 内凹下沿
    [15.28, -2.9],
    [15.16, -2.7],
    [15.07, -2.4],
    [15.0, -2.0], // 卷草颈
    [14.96, -1.5],
  ];
}

// ============================================================
// 骰盘 (盘壁挤出线脚 + 内壁斜面 + 黄铜唇口)
// ============================================================
/** 盘壁截面: 外立面贴桌洞内壁, 内壁自上而下收窄 (上宽下窄) */
function trayWallSection(yBottom: number, yTop: number): Profile {
  return [
    [1.74, yBottom],
    [1.74, 0.28], // 外立面
    [1.7, 0.385], // 外上倒角
    [1.63, yTop], // 顶面
    [1.57, yTop - 0.008], // 内唇
    [1.555, 0.35],
    [1.52, 0.02], // 内壁斜面
    [1.47, -0.36],
    [1.44, -0.64],
    [1.47, yBottom],
  ];
}

/** 黄铜围边截面 (带唇口: 内沿压住密封丝/绒布边, 外侧压在绒布上; 玻璃盖已移除, 见下) */
function trayRimSection(): Profile {
  return [
    [1.555, 0.395], // 内唇下沿 (沿用的旧玻璃顶高度 0.375; 现为黄铜唇口内沿)
    [1.6, 0.42],
    [1.68, 0.44], // 顶面
    [1.84, 0.443],
    [1.9, 0.43], // 外缘
    [1.9, 0.34],
    [1.72, 0.31], // 底面 (压在绒布上)
    [1.58, 0.33],
  ];
}

// ============================================================
// 渲染几何构建 (材质由 buildTable 统一创建后传入)
// ============================================================
interface TableMats {
  railWood: THREE.Material;
  panelWood: THREE.Material;
  legWood: THREE.Material;
  brass: THREE.Material;
  /** 单张绒布 (桌面 + 骰盘内衬同色) */
  felt: THREE.Material;
  /** 骰盘内衬 (同色 + 微弱自发光, 抵消盘壁阴影) */
  trayFelt: THREE.Material;
}

function buildTableMesh(L: ReturnType<typeof tableLayout>, mats: TableMats) {
  const { holeSize, halfOuter, halfHole, feltHeight, glassY, trayBottomY } = L;
  const g = new THREE.Group();
  const R = halfOuter - 0.03; // 木框冰盘沿峰 11.47 (外轮廓上限 11.5)
  const ri = halfOuter - L.rimWidth; // 内立面 11.00 (= 旧版框内沿, 绒布/压边宽度不变)

  // ---------- ① 桌框: 五层线脚环形扫掠 (四角 45° 斜接, 单 mesh) ----------
  const frame = new THREE.Mesh(mitredRing(frameSection(R, ri)), mats.railWood);

  // ---------- ② 黄铜 L 形包角片: 与线脚共形的双段贴合片 + 铆钉 ----------
  const capProf = cornerCapSection(R);
  const capLen = 0.62;
  const capParts: Array<THREE.Mesh | null> = [];
  const rivetMats: THREE.Matrix4[] = [];
  for (const c of CORNERS) {
    // 该角相邻的两条桌沿方向 (自角点向外)
    const dirs: Array<[number, number]> = [
      [0, -c[1]],
      [-c[0], 0],
    ];
    for (const d of dirs) {
      capParts.push(new THREE.Mesh(mitredSweep(capProf, c, d, capLen), mats.brass));
      // 铆钉: 每条桌沿 3 颗, 落在包角片顶面 (y = 0.872) 的带宽中心
      for (const t of [0.16, 0.34, 0.52]) {
        rivetMats.push(trs(c[0] * 11.13 + d[0] * t, FRAME_TOP + 0.014, c[1] * 11.13 + d[1] * t));
      }
    }
  }
  const brassCap = merged(capParts, mats.brass);

  // ---------- ③ 台面绒布: 单张 22×22 (中挖 3.4×3.4 骰盘孔) ----------
  // 旧版是 4 块 Box 拼接 (Z 向 #ffffff + X 向 #d4dad0, UV 密度也不同) 且带 4 条
  // 接缝压条 —— 颜色差 + 拼接面就是用户看到的"桌面暗带"。现在只有一张带孔板、
  // 一个材质, 无接缝。UV 按世界坐标归一化到 0..1, 与材质 repeat 7 对齐。
  const feltHalf = halfOuter - L.rimWidth; // 11.0, 与桌框内立面齐平
  const feltShape = new THREE.Shape();
  feltShape.moveTo(-feltHalf, -feltHalf);
  feltShape.lineTo(feltHalf, -feltHalf);
  feltShape.lineTo(feltHalf, feltHalf);
  feltShape.lineTo(-feltHalf, feltHalf);
  feltShape.closePath();
  const feltHole = new THREE.Path();
  feltHole.moveTo(-halfHole, -halfHole);
  feltHole.lineTo(-halfHole, halfHole);
  feltHole.lineTo(halfHole, halfHole);
  feltHole.lineTo(halfHole, -halfHole);
  feltHole.closePath();
  feltShape.holes.push(feltHole);
  const feltGeo = new THREE.ExtrudeGeometry(feltShape, {
    depth: feltHeight,
    bevelEnabled: false,
    curveSegments: 1,
  });
  feltGeo.rotateX(-Math.PI / 2); // shape.y → -z, 挤出 +z → +y (绒面顶面在 y=feltHeight)
  // UV: ExtrudeGeometry 顶面原生 UV 是世界单位, 直接乘 repeat 会让绒面纹理放大 22 倍;
  // 统一归一化到 0..1, 与旧版 Box 的 UV 语义一致。
  {
    const pos = feltGeo.attributes.position as THREE.BufferAttribute;
    const uv = feltGeo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      uv.setXY(i, pos.getX(i) / (feltHalf * 2) + 0.5, pos.getZ(i) / (feltHalf * 2) + 0.5);
    }
    uv.needsUpdate = true;
  }
  const feltMesh = new THREE.Mesh(feltGeo, mats.felt);

  // ---------- ④ 细黄铜口沿: 绒布外缘一圈嵌线 (原回纹压边带的极简替代) ----------
  const trimParts: THREE.Mesh[] = [];
  const trimY = feltHeight + 0.004;
  const trimHalf = feltHalf - 0.3;
  const trimW = 0.14;
  const trimLen = trimHalf * 2;
  for (const sz of [1, -1]) {
    trimParts.push(
      new THREE.Mesh(new THREE.BoxGeometry(trimLen, 0.01, trimW), mats.brass)
        .translateY(trimY)
        .translateZ(sz * trimHalf)
    );
  }
  for (const sx of [1, -1]) {
    trimParts.push(
      new THREE.Mesh(new THREE.BoxGeometry(trimW, 0.01, trimLen), mats.brass)
        .translateY(trimY)
        .translateX(sx * trimHalf)
    );
  }

  // ---------- ⑤ 骰盘: 盘壁挤出线脚 + 内壁斜面 + 同色绒底 + 黄铜唇口 ----------
  const trayParts: Array<THREE.Mesh | null> = [];
  const wallProf = trayWallSection(-0.8, 0.4);
  for (const s of [1, -1]) {
    const p = s > 0 ? wallProf : mirror(wallProf);
    trayParts.push(mouldingX(p, 3.48, mats.trayFelt)); // 南北盘壁
    trayParts.push(mouldingZ(p, 3.1, mats.trayFelt)); // 东西盘壁 (端头埋进南北盘壁)
  }
  // 盘底: 倒角方板 (与盘壁同材质, 合并进同一 mesh)
  const trayBottom = mouldingY(squareSection(1.72, 0.1), 0.6, mats.trayFelt);
  trayBottom.geometry.translate(0, L.trayBottomCenterY, 0);
  trayParts.push(trayBottom);

  const traySurfaceGeo = new THREE.PlaneGeometry(holeSize - 0.04, holeSize - 0.04);
  // 骰盘内衬与桌面同一绿色绒布: UV 按世界尺度归一, 绒面密度与桌面一致
  {
    const pos = traySurfaceGeo.attributes.position as THREE.BufferAttribute;
    const uv = traySurfaceGeo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      uv.setXY(i, pos.getX(i) / (halfOuter * 2) + 0.5, pos.getY(i) / (halfOuter * 2) + 0.5);
    }
    uv.needsUpdate = true;
  }
  const traySurface = new THREE.Mesh(traySurfaceGeo, mats.trayFelt);
  traySurface.rotation.x = -Math.PI / 2;
  traySurface.position.set(0, trayBottomY + 0.002, 0);

  // 骰盘内衬: 四壁也铺同一张绿色绒布 (原本深木内壁在俯视时占了大半面积,
  // 看上去仍像"深色骰盘")。内衬是一个内倾的方台侧面, 与盘底绒面同材质。
  const liningYb = trayBottomY + 0.004;
  const liningYt = 0.33;
  const liningRb = 1.455;
  const liningRt = 1.545;
  const liningPos: number[] = [];
  const liningUv: number[] = [];
  const addLiningQuad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number]
  ) => {
    // 绕向按"从盘内看向盘壁"排列 (法线朝盘内), 避免正面剔除后内衬不可见
    for (const p of [a, c, b, a, d, c]) {
      liningPos.push(p[0], p[1], p[2]);
      liningUv.push(p[0] / (halfOuter * 2) + 0.5, p[2] / (halfOuter * 2) + 0.5);
    }
  };
  addLiningQuad(
    [-liningRb, liningYb, liningRb],
    [liningRb, liningYb, liningRb],
    [liningRt, liningYt, liningRt],
    [-liningRt, liningYt, liningRt]
  );
  addLiningQuad(
    [liningRb, liningYb, -liningRb],
    [-liningRb, liningYb, -liningRb],
    [-liningRt, liningYt, -liningRt],
    [liningRt, liningYt, -liningRt]
  );
  addLiningQuad(
    [liningRb, liningYb, -liningRb],
    [liningRb, liningYb, liningRb],
    [liningRt, liningYt, liningRt],
    [liningRt, liningYt, -liningRt]
  );
  addLiningQuad(
    [-liningRb, liningYb, liningRb],
    [-liningRb, liningYb, -liningRb],
    [-liningRt, liningYt, -liningRt],
    [-liningRt, liningYt, liningRt]
  );
  const liningGeo = new THREE.BufferGeometry();
  liningGeo.setAttribute('position', new THREE.Float32BufferAttribute(liningPos, 3));
  liningGeo.setAttribute('uv', new THREE.Float32BufferAttribute(liningUv, 2));
  liningGeo.computeVertexNormals();
  const trayLining = new THREE.Mesh(liningGeo, mats.trayFelt);

  const rimProf = trayRimSection();
  const rimParts: Array<THREE.Mesh | null> = [];
  for (const s of [1, -1]) {
    const p = s > 0 ? rimProf : mirror(rimProf);
    rimParts.push(mouldingX(p, 3.8, mats.brass)); // 南北围边
    rimParts.push(mouldingZ(p, 3.46, mats.brass)); // 东西围边 (端头埋进南北围边)
  }
  // 玻璃密封边: 一圈极细黄铜丝压在玻璃边缘 (唇口内沿)
  const seal = new THREE.Mesh(new THREE.TorusGeometry(1.552, 0.011, 6, 48), mats.brass);
  seal.rotation.x = Math.PI / 2;
  seal.position.set(0, glassY + 0.03, 0);
  rimParts.push(seal);

  // 骰盘玻璃盖: 不再渲染 (玻璃平面在斜视时形成一大片灰色反光罩, 把绿色内衬
  // 压成深灰, 与"骰盘内衬同色"的诉求冲突); 只保留黄铜唇口与玻璃密封丝。

  // ---------- ⑥ 桌腿: 车削腿身 + 腿肩托 + 铜箍 + 足垫 ----------
  const legOff = halfOuter - 0.7; // 10.8: 腿与牙板外皮对齐
  const legParts: THREE.Mesh[] = [];
  const padParts: THREE.Mesh[] = [];
  const shoulderParts: THREE.Mesh[] = [];
  const legLathe = legProfile();
  for (let i = 0; i < 4; i++) {
    const sx = i & 1 ? 1 : -1,
      sz = i & 2 ? 1 : -1;
    const leg = lathe(legLathe, 24, mats.legWood);
    leg.geometry.translate(sx * legOff, 0, sz * legOff);
    legParts.push(leg);

    const pad = lathe(footPadProfile(), 24, mats.legWood);
    pad.geometry.translate(sx * legOff, 0, sz * legOff);
    padParts.push(pad);

    const ferrule = lathe(ferruleProfile(), 24, mats.brass);
    ferrule.geometry.translate(sx * legOff, 0, sz * legOff);
    rimParts.push(ferrule);

    // 腿肩托: 倒角方墩 (挤出), 把圆腿顶过渡到方形牙板; 外皮与牙板外皮齐平
    const shoulder = mouldingY(squareSection(0.37, 0.09), 0.3, mats.railWood);
    shoulder.geometry.translate(sx * legOff, -0.99, sz * legOff);
    shoulderParts.push(shoulder);
  }

  // ---------- ⑦ 牙板 (曲线下沿) + 下沿起线 + 角撑 (卷草) ----------
  const apronParts: Array<THREE.Mesh | null> = [];
  // 南北牙板: 长边通长
  for (const sz of [1, -1]) {
    const ap = mouldingZ(apronSection(11.2), 0.55, mats.panelWood);
    ap.geometry.translate(0, 0, sz * 11.02);
    apronParts.push(ap);
    // 下沿起线: 沿壸门曲线走的细圆管, 给牙板下沿一道高光
    const pts: Array<[number, number, number]> = [];
    for (let k = 0; k <= 24; k++) {
      const x = -11.2 + (k / 24) * 22.4;
      pts.push([x, apronRise(Math.abs(x) / 11.2) + 0.1, sz * 11.18]);
    }
    apronParts.push(tube(pts, 0.1, mats.panelWood, { segments: 40, radial: 6 }));
  }
  // 东西牙板: 端头埋进南北牙板
  for (const sx of [1, -1]) {
    const ap = mouldingZ(apronSection(10.95), 0.53, mats.panelWood);
    ap.geometry.rotateY(Math.PI / 2);
    ap.geometry.translate(sx * 11.015, 0, 0);
    apronParts.push(ap);
    const pts: Array<[number, number, number]> = [];
    for (let k = 0; k <= 24; k++) {
      const z = -10.95 + (k / 24) * 21.9;
      pts.push([sx * 11.17, apronRise(Math.abs(z) / 10.95) + 0.1, z]);
    }
    apronParts.push(tube(pts, 0.1, mats.panelWood, { segments: 40, radial: 6 }));
  }
  // 角撑: 对角竖直平面内的平板 (卷草轮廓) + 卷草头管道, 盖住两牙板端面
  const braceProf = cornerBraceSection();
  for (const sx of [1, -1]) {
    for (const sz of [1, -1]) {
      const theta = Math.atan2(-sz, sx); // 局部 +X → 对角方向 (sx,sz)/√2
      const br = mouldingZ(braceProf, 0.3, mats.panelWood);
      br.geometry.rotateY(theta);
      apronParts.push(br);
      // 卷草头: 沿小螺线走的管道, 从角撑内端卷出 (真正的卷草轮廓)
      const spiral: Array<[number, number, number]> = [];
      for (let k = 0; k <= 12; k++) {
        const t = k / 12;
        const ang = -Math.PI * 0.55 + t * Math.PI * 1.75;
        const rad = 0.36 * (1 - t * 0.72);
        const u = 15.02 + Math.cos(ang) * rad;
        const y = -2.4 + Math.sin(ang) * rad;
        spiral.push([(u * sx) / Math.SQRT2, y, (u * sz) / Math.SQRT2]);
      }
      apronParts.push(tube(spiral, 0.075, mats.panelWood, { segments: 18, radial: 6 }));
    }
  }

  // ---------- ⑧ 罗锅枨: 拱形管道横撑 (四面) ----------
  // 高度: 距地 300 mm (TABLE_LEG_Y + 8.6)。旧值 -2.5 是"小人国桌腿"时代的腰箍,
  // 腿拉长后必须下移, 否则会贴在桌沿下方 90 mm 处, 看起来像第二层桌牙板。
  const stretcherParts: Array<THREE.Mesh | null> = [];
  const stretchY = TABLE_LEG_Y + 8.6,
    riseY = 0.9;
  for (const sz of [1, -1]) {
    const pts: Array<[number, number, number]> = [];
    for (let k = 0; k <= 6; k++) {
      const t = k / 6;
      pts.push([-legOff + t * 2 * legOff, stretchY + riseY * Math.sin(Math.PI * t), sz * legOff]);
    }
    stretcherParts.push(tube(pts, 0.42, mats.railWood, { segments: 32, radial: 8 }));
  }
  for (const sx of [1, -1]) {
    const pts: Array<[number, number, number]> = [];
    for (let k = 0; k <= 6; k++) {
      const t = k / 6;
      pts.push([sx * legOff, stretchY + riseY * Math.sin(Math.PI * t), -legOff + t * 2 * legOff]);
    }
    stretcherParts.push(tube(pts, 0.42, mats.railWood, { segments: 32, radial: 8 }));
  }

  // ---------- 合并 & 入场景 ----------
  //  1 桌框 / 2 肩托+罗锅枨 / 3 桌腿+足垫 / 4 牙板+角撑 / 5 黄铜(包角+围边+铜箍+口沿)
  //  6 铆钉(instanced) / 7 骰盘(绿色内衬) / 8 单张绒布 / 9 骰盘绒底 / 10 骰盘内壁衬
  const woodRail = merged([...shoulderParts, ...stretcherParts], mats.railWood);
  const legs = merged([...legParts, ...padParts], mats.legWood);
  const apron = merged(apronParts, mats.panelWood);
  const brass = merged([brassCap, ...rimParts, ...trimParts], mats.brass);
  // 骰盘盘壁/盘底也用绿色内衬材质: 盘壁外皮被绒布与黄铜唇口遮住, 只有内壁可见;
  // 这样从任何角度看盘内都是与桌面一致的绿色, 不再出现深木色"暗盘"。
  const tray = merged(trayParts, mats.trayFelt);
  const rivets = instanced(new THREE.SphereGeometry(0.028, 8, 6), mats.brass, rivetMats);
  for (const m of [frame, woodRail, legs, apron, brass, tray, rivets]) if (m) g.add(m);
  g.add(feltMesh);
  g.add(traySurface);
  g.add(trayLining);

  // ---------- 阴影标记 (桌面端由 light-fx 开启 shadowMap) ----------
  // 木作/黄铜/桌腿投射阴影; 骰盘盘壁不投影 (否则会在盘内投出半盘深色阴影),
  // 绒布只接收 (布料不该投硬阴影)
  for (const m of [frame, woodRail, legs, apron, brass, rivets]) if (m) setShadowFlags(m, true, false);
  if (tray) setShadowFlags(tray, false, true);
  setShadowFlags(feltMesh, false, true);
  setShadowFlags(traySurface, false, true);
  setShadowFlags(trayLining, false, true);

  sceneRefs.seatPivot!.add(g);
}

// 创建材质并构建桌面 mesh
export function buildTable() {
  const layout = tableLayout();
  // ---- 木作 (扫掠/挤出件: 世界单位 UV, u = 沿构件长度, 木纹每 4.6 单位一段) ----
  const woodBase = {
    repeat: [1 / 4.6, 1 / 4.6] as [number, number],
    color: '#c99a68',
    roughness: 0.44,
    clearcoat: 0.6,
    clearcoatRoughness: 0.3,
    normalScale: 0.7,
  };
  const railWood = woodMaterial('walnut', woodBase);
  // 牙板/角撑: 可见大面是挤出体的端盖 (UV = 截面 x/y), 木纹自然沿牙板长度方向
  const panelWood = woodMaterial('walnut', { ...woodBase, repeat: [1 / 3.2, 1 / 3.2] });
  // 桌腿 (车削 UV 归一化): 木纹沿腿长, 与桌框同一木料同一色调
  const legWood = woodMaterial('walnut', {
    repeat: [1.7, 1.7],
    rotate: Math.PI / 2,
    color: '#c99a68',
    roughness: 0.44,
    clearcoat: 0.6,
    clearcoatRoughness: 0.3,
    normalScale: 0.7,
  });
  // 骰盘: 盘壁/盘底都使用 env/materials.ts 的 trayFelt (与台面同色, 微自发光),
  // 不再单独建深色胡桃木材质。
  buildTableMesh(layout, {
    railWood,
    panelWood,
    legWood,
    brass: M.brass,
    felt: M.felt,
    trayFelt: M.trayFelt,
  });
}

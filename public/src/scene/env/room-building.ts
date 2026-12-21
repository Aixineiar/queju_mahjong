// ============================================================
// scene/env/room-building.ts — 房间建筑: 地板 / 地毯 / 四面墙 / 墙裙 / 格栅窗 / 角柱 / 顶棚梁架
// ------------------------------------------------------------
// 建模原则 (与 docs/SCENE-CONTRACT.md 一致):
//   · 不堆长方体: 踢脚线 / 腰线 / 顶角线 / 梁身 / 柱身 / 窗套 / 窗台板 全部是
//     geom.mouldingX|Y|Z 的「截面轮廓挤出」, 截面按中式线脚的「外凸—内凹—再外凸」
//     节奏排布 (冰盘沿 / 束腰 / 托腮), 而不是矩形截面;
//   · 墙裙不做浅色板心 (用户要求): 枨条之间直接是墙面, 与上半墙同一棕色;
//   · 格栅窗有真实进深 (窗洞 = 墙厚 160 mm): 窗洞内衬 + 窗套 + 窗台板 + 套方格栅 +
//     窗纸自发光 + 外侧背板挡漏光;
//   · 顶棚 = 4×4 井口天花 + 4 根挤出主梁 + 单道檐口; 整组注册俯视硬隐藏;
//   · 角柱 = mouldingY 挤出带凹槽的柱身 (三段收分 + 箍) + 柱础 + 柱头 (270 mm 见方);
//   · 四面墙共用同一份 buildWall 代码, 每面墙一个 Group:
//     group.position = (f.x, FLOOR_Y, f.z), group.rotation.y = f.ry
//     → 局部 +Z 指向房间内, 局部 +X 沿墙, 局部 y = 相对地板高度 (见 layout.ts);
//   · 同材质小件走 PartBatch 合并 (一个材质 = 一个 mesh), 房间总 mesh 数 ≈ 30;
//     移动端 (IS_MOBILE) 降级: 地板拼板放大 (2.2×/1.6×) / 窗格栅 6×9→3×5 /
//     跳过套方窗棂 / 墙裙竖枨分格减半 / 跳过井口格条 (实测分支见 room.ts)。
//
// 【2026-10 比例重规划】房间按真实尺寸重排: 3780 × 3780 × 2940 mm
// (ROOM_HALF 54 / WALL_H 84), 墙裙 900 / 踢脚 100 / 窗 850×1300 / 窗台 900 /
// 梁 150×250 / 井口 945。线脚截面不再是小人国数值, 见下方 scaleProfile 的注。
//
// 坐标: 世界原点 = 牌桌中心, 地板 y = FLOOR_Y, 顶棚 y = CEIL_Y = FLOOR_Y + WALL_H。
// 所有尺寸取自 layout.ts (唯一数值源), 本文件不引入任何新的魔法锚点。
// ------------------------------------------------------------
import * as THREE from 'three';
import { IS_MOBILE } from '../../constants.ts';
import { M, woodMaterial } from './materials.ts';
import {
  CEILING,
  CEIL_Y,
  CHAIR_RAIL_H,
  cm,
  CROWN_H,
  FLOOR,
  FLOOR_Y,
  ROOM_HALF,
  RUG,
  SKIRTING_H,
  WAINSCOT_H,
  WALL_FRAMES,
  WALL_H,
  WINDOWS,
  type WallFrame,
  type WindowSpot,
} from './layout.ts';
import { latticeGeometry, meshFromGeos, mouldingX, mouldingY, mouldingZ, rboxGeo, type Profile } from '../geom.ts';
import { registerOverheadGroup } from '../overhead.ts';

// ------------------------------------------------------------
// 通用工具: UV 世界尺度换算 / 几何合批
// ------------------------------------------------------------
type UV = [number, number];

/**
 * 挤出体的原生 UV 是世界单位 (u = 截面坐标, v = 沿挤出轴长度), 而 materials.ts 里
 * 的 repeat 是按「一块贴图铺满典型小件」调的 —— 直接套用会让 80 单位长的踢脚线上
 * 重复几百次木纹。这里反算缩放: 给定「一块贴图覆盖多少世界单位」(tile), 乘上材质
 * 自己的 repeat, 让不同构件的木纹密度严格一致。
 */
function uvScale(mat: THREE.Material, tileU: number, tileV = tileU): UV {
  const tex = (mat as THREE.MeshStandardMaterial).map;
  const rx = tex && tex.repeat.x > 0 ? tex.repeat.x : 1;
  const ry = tex && tex.repeat.y > 0 ? tex.repeat.y : 1;
  return [1 / (tileU * rx), 1 / (tileV * ry)];
}

/** 用位置坐标重写 UV: u = pos[axU] * su + ou, v = pos[axV] * sv + ov */
function remapUV(
  geo: THREE.BufferGeometry,
  axU: 0 | 1 | 2,
  axV: 0 | 1 | 2,
  su: number,
  sv: number,
  ou = 0,
  ov = 0
): THREE.BufferGeometry {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  let uv = geo.attributes.uv as THREE.BufferAttribute | undefined;
  if (!uv || uv.count !== pos.count) {
    uv = new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2);
    geo.setAttribute('uv', uv);
  }
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getComponent(i, axU) * su + ou, pos.getComponent(i, axV) * sv + ov);
  }
  uv.needsUpdate = true;
  return geo;
}

/** 带 UV 重映射的方块几何 (合并前的中间件, 不是最终渲染体) */
function bx(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  uv: UV,
  axU: 0 | 1 | 2 = 0,
  axV: 0 | 1 | 2 = 1
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return remapUV(g, axU, axV, uv[0], uv[1]);
}

/**
 * 同材质合批器: 收集几何 → 每个材质合并成 1 个 mesh。
 * 这是「房间总 mesh ≤ 45」的核心手段: 80 块池板 / 84 根枨条 / 48 段柱身
 * 最终都各只占 1 个 draw call。
 */
class PartBatch {
  private readonly groups = new Map<THREE.Material, THREE.BufferGeometry[]>();

  add(geo: THREE.BufferGeometry | null | undefined, mat: THREE.Material): void {
    if (!geo) return;
    let g = geo;
    // mergeGeometries 要求所有几何同为索引/非索引: 统一转非索引 (挤出体本来就是)
    if (g.index) {
      g = g.toNonIndexed();
      geo.dispose();
    }
    if (g.groups.length) g.clearGroups();
    const list = this.groups.get(mat);
    if (list) list.push(g);
    else this.groups.set(mat, [g]);
  }

  /** 按材质合并并挂到 parent, 返回生成的 mesh 数 */
  build(parent: THREE.Object3D, cast = false, receive = true): number {
    let n = 0;
    for (const [mat, geos] of this.groups) {
      const mesh = meshFromGeos(geos, mat);
      if (!mesh) continue;
      mesh.castShadow = cast;
      mesh.receiveShadow = receive;
      parent.add(mesh);
      n++;
    }
    this.groups.clear();
    return n;
  }
}

// ------------------------------------------------------------
// 截面轮廓 (中式线脚: 外凸 — 内凹 — 再外凸)
// ------------------------------------------------------------
/**
 * 截面等比缩放。2026-10 比例重规划后房间从 1960 mm 放大到 3780 mm, 旧版线脚
 * 截面是按小人国尺寸手写的 (出墙 1.5 mm、线脚高 1.75 mm), 必须按真实做法重标:
 *   · 竖向线脚 (踢脚/腰线/顶角线) 的高度直接由 layout 的 *_H 锚点反算;
 *   · 出墙深度统一放大 1.5 倍 → 2~3 cm 的真实线脚出挑。
 */
function scaleProfile(p: Profile, sx: number, sy: number): Profile {
  return p.map(([x, y]) => [x * sx, y * sy] as [number, number]);
}

/** 踢脚线 (0 ~ SKIRTING_H = 100 mm): 底座 → 内凹束腰 → 外凸圆珠 → 收边 */
const P_SKIRTING: Profile = scaleProfile(
  [
    [-0.04, 0],
    [0.3, 0],
    [0.34, 0.05],
    [0.34, 0.24],
    [0.27, 0.3],
    [0.27, 0.37],
    [0.39, 0.43],
    [0.42, 0.5],
    [0.36, 0.57],
    [0.26, SKIRTING_H],
    [-0.04, SKIRTING_H],
  ],
  1.5,
  SKIRTING_H / 0.5
);

/** 腰线 (墙裙上沿压条, 高 CHAIR_RAIL_H = 45 mm) */
const P_CHAIR: Profile = scaleProfile(
  [
    [-0.03, 0],
    [0.16, 0],
    [0.22, 0.04],
    [0.22, 0.08],
    [0.14, 0.115],
    [0.14, 0.15],
    [0.27, 0.195],
    [0.28, 0.23],
    [0.21, CHAIR_RAIL_H],
    [-0.03, CHAIR_RAIL_H],
  ],
  1.5,
  CHAIR_RAIL_H / 0.2
);

/** 顶角线 / 檐口 (150 mm): 单道浅线脚 */
const P_CROWN: Profile = scaleProfile(
  [
    [-0.04, 0],
    [0.14, 0],
    [0.18, 0.06],
    [0.15, 0.16],
    [0.24, 0.28],
    [0.3, 0.44],
    [0.26, CROWN_H],
    [-0.04, CROWN_H],
  ],
  1.6,
  CROWN_H / 0.6
);

/** 窗套 / 门套 (architrave): 贴墙宽 48 mm, 出墙 22 mm —— 剖面 (出墙, 贴墙宽) */
const P_CASING: Profile = scaleProfile(
  [
    [-0.04, 0],
    [0.09, 0],
    [0.13, 0.05],
    [0.155, 0.11],
    [0.155, 0.18],
    [0.1, 0.24],
    [0.1, 0.29],
    [0.05, 0.34],
    [-0.04, 0.34],
  ],
  4,
  4
);

/** 墙裙竖枨 (mouldingY 用): 剖面 (沿墙宽, 出墙深), 前面两条倒棱 —— 38 × 19 mm */
const P_STILE: Profile = scaleProfile(
  [
    [-0.13, -0.04],
    [0.13, -0.04],
    [0.13, 0.12],
    [0.1, 0.17],
    [-0.1, 0.17],
    [-0.13, 0.12],
  ],
  4.2,
  3.2
);

/** 井口格条 (浅井口骨架, 宽 100 / 深 80 mm): 小方料, 两侧起珠边 */
const P_COFFER: Profile = scaleProfile(
  [
    [-0.09, 0],
    [0.09, 0],
    [0.11, -0.04],
    [0.11, -0.13],
    [0.08, -0.17],
    [0.08, -0.2],
    [0.04, -0.21],
    [-0.04, -0.21],
    [-0.08, -0.2],
    [-0.08, -0.17],
    [-0.11, -0.13],
    [-0.11, -0.04],
  ],
  13,
  11
);

/** 梁身剖面 (顶面贴顶棚, y 向下为负): 上压边 → 束腰 → 托腮 → 梁底圆混 */
function beamProfile(w: number, h: number): Profile {
  const hw = w / 2;
  const right: Profile = [
    [hw, 0],
    [hw, -h * 0.12],
    [hw * 1.15, -h * 0.19],
    [hw * 1.15, -h * 0.31],
    [hw * 0.96, -h * 0.37],
    [hw * 0.88, -h * 0.45],
    [hw * 0.88, -h * 0.7],
    [hw * 1.1, -h * 0.78],
    [hw * 0.96, -h * 0.88],
    [hw * 0.64, -h * 0.96],
    [0, -h],
  ];
  const left = right
    .slice(1, -1)
    .reverse()
    .map(([x, y]) => [-x, y] as [number, number]);
  return [[-hw, 0], ...right, ...left];
}

/** 墙裙横枨剖面: 顶面 (y=0) 向下 h, 前面起珠线 */
function railProfile(h: number, depth: number, bead: number): Profile {
  return [
    [-0.04, 0],
    [depth, 0],
    [depth, -bead],
    [depth * 0.8, -bead * 1.7],
    [depth * 0.8, -h * 0.55],
    [depth, -h * 0.7],
    [depth, -h + bead * 0.6],
    [depth * 0.78, -h],
    [-0.04, -h],
  ];
}

/** 方柱剖面: 四面削角 + 中央浅凹槽 (海棠/起线), 参数为半宽 */
function columnProfile(half: number, chamfer: number, flute: number): Profile {
  const h = half;
  const c = Math.min(chamfer, h * 0.4);
  const g = flute;
  return [
    [h, h - c],
    [h, g],
    [h - g, 0],
    [h, -g],
    [h, -(h - c)],
    [h - c, -h],
    [g, -h],
    [0, -h + g],
    [-g, -h],
    [-(h - c), -h],
    [-h, -(h - c)],
    [-h, -g],
    [-h + g, 0],
    [-h, g],
    [-h, h - c],
    [-h + c, h],
    [-g, h],
    [0, h - g],
    [g, h],
    [h - c, h],
  ];
}

/** 剖面换轴 (x↔y) —— 水平线脚的剖面转成竖向线脚的剖面 */
function swapProfile(p: Profile): Profile {
  return p.map(([x, y]) => [y, x] as [number, number]);
}

/** 剖面沿 x 镜像 (左右窗套对称) */
function mirrorProfileX(p: Profile): Profile {
  return p.map(([x, y]) => [-x, y] as [number, number]);
}

// ------------------------------------------------------------
// 地板: 真实拼板 (实体板 + 板缝凹槽 + 缝隙深色底), 不是一张平面
// ------------------------------------------------------------
function buildFloor(batch: PartBatch): void {
  const span = ROOM_HALF * 2;
  // 一块贴图覆盖 420 × 120 mm: 与 120 mm 的拼板宽度对齐, 木纹不会被板缝切断两次
  const uv = uvScale(M.floor, 12, FLOOR.plankWidth);

  // 缝隙底色: 板与板之间留 0.08 的凹槽 (2.8 mm), 透出下面这层深色底
  const base = new THREE.PlaneGeometry(span, span);
  base.rotateX(-Math.PI / 2);
  base.translate(0, FLOOR_Y - 0.5, 0);
  batch.add(base, M.rosewoodDark);

  // 移动端: 板宽/板长放大, 拼板块数降到 ~1/4
  const pw = FLOOR.plankWidth * (IS_MOBILE ? 2.2 : 1);
  const pl = FLOOR.plankLength * (IS_MOBILE ? 1.6 : 1);
  const gap = 0.08;
  const rows = Math.ceil(span / pw);
  const cols = Math.ceil(span / pl) + 2;
  for (let r = 0; r < rows; r++) {
    const zc = -ROOM_HALF + (r + 0.5) * pw;
    const stagger = (r * 2.73) % pl; // 每行错缝, 避免通缝
    for (let c = -1; c < cols; c++) {
      const x0 = -ROOM_HALF + c * pl + stagger;
      const a = Math.max(x0, -ROOM_HALF);
      const b = Math.min(x0 + pl, ROOM_HALF);
      if (b - a < 1.2) continue;
      const g = new THREE.BoxGeometry(b - a - gap, 0.45, pw - gap);
      g.translate((a + b) / 2, FLOOR_Y - 0.225, zc);
      remapUV(g, 0, 2, uv[0], uv[1]);
      batch.add(g, M.floor);
    }
  }
}

// ------------------------------------------------------------
// 地毯: 有厚度的圆角毯体 + 起绒包边 + 四边流苏
// ------------------------------------------------------------
function buildRug(batch: PartBatch): void {
  const w = RUG.w;
  const h = RUG.h;
  const t = 0.5; // 毯体厚 17.5 mm (0.5 单位 × 35 mm)
  const topY = RUG.y + t;

  // 毯体 (薄圆角盒, 不是平面 → 有真实的边缘厚度与倒角高光)
  const body = rboxGeo(w, t, h, 0.2, 2);
  body.translate(RUG.x, RUG.y + t / 2, RUG.z);
  batch.add(body, M.rug);

  // 起绒包边: 四周一圈半圆滚边, UV 直接映射进毯面贴图坐标系 (花纹连续)
  const roll: Profile = scaleProfile(
    [
      [-0.1, 0],
      [0.1, 0],
      [0.13, 0.035],
      [0.13, 0.095],
      [0.08, 0.145],
      [-0.08, 0.145],
      [-0.13, 0.095],
      [-0.13, 0.035],
    ],
    3.6,
    3.6
  );
  const su = 1 / w;
  const sv = 1 / h;
  const ou = -(RUG.x - w / 2) / w;
  const ov = -(RUG.z - h / 2) / h;
  const edges: Array<[number, number, number, number]> = [
    // [长度, 旋转, 中心 x, 中心 z]
    [w - 0.94, 0, RUG.x, RUG.z - h / 2 + 0.47],
    [w - 0.94, 0, RUG.x, RUG.z + h / 2 - 0.47],
    [h - 0.94, 1, RUG.x - w / 2 + 0.47, RUG.z],
    [h - 0.94, 1, RUG.x + w / 2 - 0.47, RUG.z],
  ];
  for (const [len, rot, ex, ez] of edges) {
    const g = rot ? mouldingZ(roll, len, M.rug).geometry : mouldingX(roll, len, M.rug).geometry;
    g.translate(ex, topY, ez);
    remapUV(g, 0, 2, su, sv, ou, ov);
    batch.add(g, M.rug);
  }

  // 流苏: 四条贴地的 alphaTest 穗边 (向外平铺)
  const fringe = RUG.fringe;
  const fy = FLOOR_Y + 0.06;
  const tu = 1 / 3.6; // 穗子间距 (~130 mm 一组)
  const strips: Array<[number, number, number, number]> = [
    [RUG.w, RUG.x, RUG.z - h / 2 - fringe / 2, 0],
    [RUG.w, RUG.x, RUG.z + h / 2 + fringe / 2, 0],
    [h, RUG.x - w / 2 - fringe / 2, RUG.z, 1],
    [h, RUG.x + w / 2 + fringe / 2, RUG.z, 1],
  ];
  for (const [len, fx, fz, rot] of strips) {
    const g = new THREE.PlaneGeometry(len, fringe);
    g.rotateX(-Math.PI / 2);
    if (rot) g.rotateY(Math.PI / 2);
    g.translate(fx, fy, fz);
    // u 沿穗边长度, v 沿穗子伸出方向
    if (rot) remapUV(g, 2, 0, tu, 1 / fringe);
    else remapUV(g, 0, 2, tu, 1 / fringe);
    batch.add(g, M.fringe);
  }
}

// ------------------------------------------------------------
// 格栅窗: 真实进深 (窗洞内衬 + 窗套 + 套方格栅 + 窗纸 + 窗台板)
// ------------------------------------------------------------
function buildWindow(w: WindowSpot, batch: PartBatch): void {
  const cx = w.localX;
  const y0 = w.sillY;
  const y1 = w.sillY + w.h;
  const cy = (y0 + y1) / 2;
  const hw = w.w / 2;
  const dep = w.depth; // 墙厚 16 cm
  const uvRose = uvScale(M.rosewood, 2.6, 1.3);
  const uvDark = uvScale(M.rosewoodDark, 2.2, 1.2);
  // 窗料 (套/棂/台板) 的真实尺寸: 旧几何是"小人国"比例, 这里统一按毫米重写
  const K = 4.3; // 旧窗料截面 → 真实窗料截面的倍率 (1 单位 = 3.5 mm)

  // ---- 窗洞内衬 (窗套内壁): 左右 + 顶, 让窗洞有真实进深而不是贴片 ----
  const jamb = 0.8 * K * 0.55; // ≈ 19 mm 内衬板厚
  for (const sx of [-1, 1]) {
    batch.add(bx(jamb, w.h, dep, cx + sx * (hw - jamb / 2), cy, -dep / 2 + 0.02, uvDark, 1, 2), M.rosewoodDark);
  }
  batch.add(bx(w.w, jamb, dep, cx, y1 - jamb / 2, -dep / 2 + 0.02, uvDark, 0, 2), M.rosewoodDark);

  // ---- 窗套 (architrave): 头 + 两侧竖套, 出墙 22 mm, 贴墙宽 48 mm ----
  const headLen = w.w + 0.68 * K;
  const head = mouldingX(P_CASING, headLen, M.rosewood).geometry;
  head.translate(cx, y1, 0);
  remapUV(head, 0, 1, uvRose[0], uvRose[1]);
  batch.add(head, M.rosewood);

  const jambLen = w.h + 0.34 * K;
  const jambY = y0 + jambLen / 2;
  const jambR = mouldingY(swapProfile(P_CASING), jambLen, M.rosewood).geometry;
  jambR.translate(cx + hw, jambY, 0);
  remapUV(jambR, 1, 0, uvRose[0], uvRose[1]);
  batch.add(jambR, M.rosewood);
  const jambL = mouldingY(mirrorProfileX(swapProfile(P_CASING)), jambLen, M.rosewood).geometry;
  jambL.translate(cx - hw, jambY, 0);
  remapUV(jambL, 1, 0, uvRose[0], uvRose[1]);
  batch.add(jambL, M.rosewood);

  // ---- 窗台板: 带圆混前唇的挤出板 (厚 24 mm, 挑出 45 mm), 从墙内一直挑出到室内 ----
  const sillProf: Profile = [
    [-dep + 0.02, 0],
    [0.9, 0],
    [1.15, -0.16],
    [1.15, -0.42],
    [0.75, -0.6],
    [-dep + 0.02, -0.6],
  ];
  const sill = mouldingX(sillProf, w.w + 0.52 * K, M.rosewood).geometry;
  sill.translate(cx, y0, 0);
  remapUV(sill, 0, 1, uvRose[0], uvRose[1]);
  batch.add(sill, M.rosewood);

  // ---- 格栅 (棂条): 方格 + 两道套方 (步步锦), 棂条 11 × 16 mm, 格心 ≈ 130 mm ----
  const lw = w.w - 0.3 * K;
  const lh = w.h - 0.3 * K;
  const cols = IS_MOBILE ? 3 : 6;
  const rows = IS_MOBILE ? 5 : 9;
  const lat = latticeGeometry(lw, lh, cols, rows, 0.075 * K, 0.11 * K, 0.17 * K);
  lat.translate(cx, cy, -0.3 * K);
  remapUV(lat, 0, 1, uvRose[0], uvRose[1]);
  batch.add(lat, M.rosewood);
  if (!IS_MOBILE) {
    // 套方: 两层内嵌方框, 把"纯方格"变成中式步步锦
    const rings: Array<[number, number]> = [
      [lw - 0.62 * K, lh - 0.58 * K],
      [lw - 1.16 * K, lh - 1.06 * K],
    ];
    for (const [rw, rh] of rings) {
      const t = 0.062 * K;
      const bd = 0.12 * K;
      batch.add(bx(rw, t, bd, cx, cy + rh / 2 - t / 2, -0.3 * K, uvRose), M.rosewood);
      batch.add(bx(rw, t, bd, cx, cy - rh / 2 + t / 2, -0.3 * K, uvRose), M.rosewood);
      batch.add(bx(t, rh, bd, cx - rw / 2 + t / 2, cy, -0.3 * K, uvRose), M.rosewood);
      batch.add(bx(t, rh, bd, cx + rw / 2 - t / 2, cy, -0.3 * K, uvRose), M.rosewood);
    }
  }

  // ---- 窗纸 (自发光) + 外侧背板 (挡背面漏光) ----
  const paper = new THREE.PlaneGeometry(w.w - 1.4, w.h - 1.4);
  paper.translate(cx, cy, -dep * 0.56);
  remapUV(paper, 0, 1, 1 / (w.w - 1.4), 1 / (w.h - 1.4), 0.5, 0.5);
  batch.add(paper, M.paper);

  const outer = new THREE.PlaneGeometry(w.w - 0.9, w.h - 0.9);
  outer.translate(cx, cy, -dep + 0.14);
  remapUV(outer, 0, 1, 1 / (w.w - 0.9), 1 / (w.h - 0.9), 0.5, 0.5);
  batch.add(outer, M.paperOuter);
}

// ------------------------------------------------------------
// 单面墙: 灰泥墙 (带窗洞) + 踢脚线 + 墙裙 (枨条 / 起鼓池板) + 腰线 + 窗
// 局部系: +X 沿墙, +Z 指向房间内, y 相对地板
// ------------------------------------------------------------
function buildWall(f: WallFrame, parent: THREE.Group): number {
  const g = new THREE.Group();
  g.name = `wall-${f.name}`;
  g.position.set(f.x, FLOOR_Y, f.z);
  g.rotation.y = f.ry;
  parent.add(g);

  const batch = new PartBatch();
  const span = f.span;
  const wins = WINDOWS.filter((w) => w.frame === f);
  const uvRose = uvScale(M.rosewood, 3.0, 1.4);

  // ---- 1) 灰泥墙面: Shape 挖窗洞 (单面, 法线朝房间内) ----
  const shape = new THREE.Shape();
  shape.moveTo(-span / 2, 0);
  shape.lineTo(span / 2, 0);
  shape.lineTo(span / 2, WALL_H);
  shape.lineTo(-span / 2, WALL_H);
  shape.closePath();
  for (const w of wins) {
    const hole = new THREE.Path();
    const x0 = w.localX - w.w / 2;
    const x1 = w.localX + w.w / 2;
    hole.moveTo(x0, w.sillY);
    hole.lineTo(x1, w.sillY);
    hole.lineTo(x1, w.sillY + w.h);
    hole.lineTo(x0, w.sillY + w.h);
    hole.closePath();
    shape.holes.push(hole);
  }
  const wallGeo = new THREE.ShapeGeometry(shape);
  remapUV(wallGeo, 0, 1, ...uvScale(M.plaster, 7));
  batch.add(wallGeo, M.plaster);

  // ---- 2) 踢脚线 (挤出线脚, 不是方块) ----
  const skirt = mouldingX(P_SKIRTING, span, M.rosewood).geometry;
  remapUV(skirt, 0, 1, uvRose[0], uvRose[1]);
  batch.add(skirt, M.rosewood);

  // ---- 3) 墙裙: 下枨 / 上枨 / 竖枨 (起鼓池板已移除, 不做板心) ----
  const railBotY = SKIRTING_H + 1.4; // 踢脚上方 50 mm
  const railTopY = WAINSCOT_H - CHAIR_RAIL_H - 1.5; // 腰线下方 52 mm
  const bottomRail = mouldingX(railProfile(1.3, 0.85, 0.2), span, M.rosewood).geometry;
  bottomRail.translate(0, railBotY, 0);
  remapUV(bottomRail, 0, 1, uvRose[0], uvRose[1]);
  batch.add(bottomRail, M.rosewood);

  const topRail = mouldingX(railProfile(1.5, 0.85, 0.2), span, M.rosewood).geometry;
  topRail.translate(0, WAINSCOT_H - CHAIR_RAIL_H, 0);
  remapUV(topRail, 0, 1, uvRose[0], uvRose[1]);
  batch.add(topRail, M.rosewood);

  // 竖枨分格 (无池板): 每格 ≈ 700 mm (46.7 单位×35≈? 取 span/19); 移动端分格减半
  const bays = Math.max(2, Math.round(span / (IS_MOBILE ? 38 : 19)));
  const bw = span / bays;
  const stileLen = railTopY - railBotY;
  for (let i = 0; i <= bays; i++) {
    const x = -span / 2 + i * bw;
    const stile = mouldingY(P_STILE, stileLen, M.rosewood).geometry;
    stile.translate(x, (railBotY + railTopY) / 2, 0);
    remapUV(stile, 1, 0, uvRose[0], uvRose[1]);
    batch.add(stile, M.rosewood);
  }
  // 池板: **不做白色板心** —— 枨条之间直接露出墙面 (与上半墙同一种棕色)。
  // 用户明确要求去掉那些白色块: 它们在一片深棕木作里是整面墙上最亮的几块,
  // 任何视角变化都最扎眼。墙裙只保留深色枨条的分格, 板心就是墙。

  // ---- 4) 腰线 (墙裙上沿压条) ----
  const chair = mouldingX(P_CHAIR, span, M.rosewood).geometry;
  chair.translate(0, WAINSCOT_H - CHAIR_RAIL_H, 0);
  remapUV(chair, 0, 1, uvRose[0], uvRose[1]);
  batch.add(chair, M.rosewood);

  // ---- 5) 格栅窗 ×2 ----
  for (const w of wins) buildWindow(w, batch);

  return batch.build(g, false, true);
}

// ------------------------------------------------------------
// 角柱: 柱础 + 三段收分柱身 (带凹槽) + 箍 + 柱头
// ------------------------------------------------------------
function buildColumns(parent: THREE.Group): number {
  const batch = new PartBatch();
  const uv = uvScale(M.rosewood, 3.0, 1.4);
  const inset = 3.6; // 柱心距墙 (≈126 mm): 柱础外皮刚好不穿出墙面, 柱身探进房间 6 单位

  // 各段: [底部相对高度, 段高, 半宽] —— 按真实木柱做法 (260 mm 见方) 重写,
  // 旧表是 WALL_H/22 等比缩放的小人国柱式 (柱身半宽 0.6 单位 = 21 mm)。
  const segs: Array<[number, number, number]> = [
    [0.0, cm(18), 3.9], // 柱础方座 (270 mm 见方)
    [cm(18), cm(8), 3.5], // 柱础上枭 (两级收进)
    [cm(26), cm(8), 3.2],
    [cm(34), cm(58), 3.0], // 柱身下段 (210 mm 见方)
    [cm(92), cm(4), 3.15], // 箍
    [cm(96), cm(58), 2.88], // 柱身中段
    [cm(154), cm(4), 3.0], // 箍
    [cm(158), cm(52), 2.72], // 柱身上段 (收分)
    [cm(210), cm(10), 3.1], // 柱头下枭
    [cm(220), cm(10), 3.45], // 柱头
    [cm(230), cm(12), 3.8], // 斗
    [cm(242), WALL_H - cm(242), 3.2], // 柱顶
  ];

  for (const sx of [1, -1]) {
    for (const sz of [1, -1]) {
      const cx = sx * (ROOM_HALF - inset);
      const cz = sz * (ROOM_HALF - inset);
      for (const [y0, h, half] of segs) {
        const prof = columnProfile(half, half * 0.26, 0.26);
        const geo = mouldingY(prof, h, M.rosewood).geometry;
        // ⚠ 柱子的 y0 是「相对地板」的高度, 而 room 组在世界原点 —— 这里必须补
        // FLOOR_Y。漏掉的话整根柱子会浮起来 706 mm (20.17 单位): 柱脚悬在桌面上方、
        // 柱头穿出顶棚, 从座位看就是"角落里挂着四根悬空的柱子"。
        geo.translate(cx, FLOOR_Y + y0 + h / 2, cz);
        remapUV(geo, 1, 0, uv[0], uv[1]);
        batch.add(geo, M.rosewood);
      }
    }
  }
  return batch.build(parent, true, true);
}

// ------------------------------------------------------------
// 顶棚: 井口天花 (桌面 4×4 井口 = 5+5 道格条; 移动端跳过格条) + 4 根主梁 + 单道檐口
// —— 整组注册俯视淡出
// ------------------------------------------------------------
function buildCeiling(env: THREE.Group, beamWood: THREE.Material, cofferWood: THREE.Material): number {
  const group = new THREE.Group();
  group.name = 'ceiling';
  env.add(group);
  const batch = new PartBatch();
  const span = ROOM_HALF * 2;
  // 贴图密度是世界尺度: 一块灰泥贴图覆盖 4 单位 (140 mm), 与房间放大无关,
  // 所以这里的 tile 尺寸保持不变 (建筑放大后自动多铺重复, 不会变糊)。
  const uvCeil = uvScale(M.ceiling, 4.0);
  const uvCoffer = uvScale(cofferWood, 4.0);
  const uvBeam = uvScale(beamWood, 3.2, 1.5);
  let meshes = 0;

  // ---- 1) 天花底板 (法线朝下; 俯视时被背面剔除, 不会挡牌桌) ----
  const panel = new THREE.PlaneGeometry(span, span);
  panel.rotateX(Math.PI / 2);
  panel.translate(0, CEIL_Y, 0);
  remapUV(panel, 0, 2, uvCeil[0], uvCeil[1]);
  batch.add(panel, M.ceiling);

  // ---- 2) 井口格条: 4×4 井口 (5+5 道), 格 945 mm ----
  if (!IS_MOBILE) {
    const n = Math.max(1, Math.round(span / CEILING.cofferW));
    const step = span / n;
    const clamp = span / 2 - 1.6; // 靠墙处内收 (半格条宽), 避免与墙平面共面闪烁
    for (let i = 0; i <= n; i++) {
      const t = Math.max(-clamp, Math.min(clamp, -span / 2 + i * step));
      const ribZ = mouldingZ(P_COFFER, span, cofferWood).geometry;
      ribZ.translate(t, CEIL_Y, 0);
      remapUV(ribZ, 0, 2, uvCoffer[0], uvCoffer[1]);
      batch.add(ribZ, cofferWood);
      const ribX = mouldingX(P_COFFER, span, cofferWood).geometry;
      ribX.translate(0, CEIL_Y, t);
      remapUV(ribX, 2, 0, uvCoffer[0], uvCoffer[1]);
      batch.add(ribX, cofferWood);
    }
  }

  // ---- 3) 主梁: 4 道 (z = ±1417 / ±472 mm), 挤出截面, 沿 X 跨满房间 ----
  const bp = beamProfile(CEILING.beamW, CEILING.beamH);
  for (const z of CEILING.beamZs) {
    const beam = mouldingX(bp, span + 4, beamWood).geometry;
    beam.translate(0, CEIL_Y, z);
    remapUV(beam, 0, 1, uvBeam[0], uvBeam[1]);
    batch.add(beam, beamWood);
  }

  // ---- 4) 檐口: 四面墙顶的单道顶角线 (不做双层线脚) ----
  for (const f of WALL_FRAMES) {
    const crown = mouldingX(P_CROWN, f.span, beamWood).geometry;
    crown.translate(0, WALL_H - CROWN_H, 0);
    remapUV(crown, 0, 1, uvBeam[0], uvBeam[1]);
    crown.applyMatrix4(wallMatrix(f));
    batch.add(crown, beamWood);
  }
  meshes += batch.build(group, false, true);

  // 俯视淡出: 梁 / 井口 / 檐口 一起硬隐藏 (overhead.ts 只切 visible, 不改透明度)
  registerOverheadGroup(group);
  return meshes;
}

/** 墙面局部系 → 世界矩阵 (与 layout.ts 的 wallToWorld 完全等价, 供烘焙几何用) */
function wallMatrix(f: WallFrame): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationY(f.ry).setPosition(f.x, FLOOR_Y, f.z);
}

// ------------------------------------------------------------
// 入口
// ------------------------------------------------------------
/**
 * 构建房间建筑 (地板 / 地毯 / 四面墙 + 墙裙 + 格栅窗 / 角柱 / 顶棚梁架),
 * 全部静态几何按材质合批后挂到 env 下。
 */
export function buildRoom(env: THREE.Group): void {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const room = new THREE.Group();
  room.name = 'room';
  env.add(room);

  // 房间专用的木料变体 (materials.ts 的工厂, 场景重建时由 disposeMaterials 统一释放):
  // 顶棚梁架与墙裙池板必须与墙面/窗棂的木料分开实例 —— overhead.ts 会把注册材质的
  // transparent 置 true 并改 opacity, 若与墙面共用会连墙一起淡掉。
  //
  // tint 必须接近白色: rosewood 贴图本身已经是深红褐 (mean ≈ 75,32,24),
  // 再乘 #a87850 这类中深 tint 会把池板压到 lum≈11 —— 墙面下半截看起来是黑的,
  // 墙裙的起鼓池板/枨条全部看不见。这里改用暖白 tint, 让贴图自己表达木色。
  const beamWood = woodMaterial('rosewood', {
    repeat: [2.6, 1.1],
    color: '#f0e0cc',
    roughness: 0.5,
    clearcoat: 0.4,
    clearcoatRoughness: 0.42,
  });
  // 井口格条: 比天花底板略深一档的浅木, 只留"一道暗缝"的对比;
  // 与梁 (深红褐) 拉开层次, 避免满屏等高线。
  const cofferWood = woodMaterial('rosewood', {
    repeat: [3.2, 3.2],
    color: '#f6e6cc',
    roughness: 0.72,
    clearcoat: 0.18,
    clearcoatRoughness: 0.55,
  });

  // 地板 + 地毯 (世界系)
  const flat = new PartBatch();
  buildFloor(flat);
  buildRug(flat);
  flat.build(room, false, true);

  // 四面墙 (每面一个 Group, 局部系复用同一份代码)
  let wallMeshes = 0;
  for (const f of WALL_FRAMES) wallMeshes += buildWall(f, room);

  // 角柱
  const columnMeshes = buildColumns(room);

  // 顶棚梁架 (注册俯视淡出)
  const ceilMeshes = buildCeiling(env, beamWood, cofferWood);

  const total = 2 + wallMeshes + columnMeshes + ceilMeshes;
  if (typeof console !== 'undefined' && (globalThis as { __DEV__?: boolean }).__DEV__) {
    const dt = typeof performance !== 'undefined' ? (performance.now() - t0).toFixed(1) : '?';
    console.log(`[room] ${total} mesh (墙 ${wallMeshes} / 柱 ${columnMeshes} / 顶 ${ceilMeshes}) ${dt}ms`);
  }
}

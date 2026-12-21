// ============================================================
// scene/env/layout.ts — 场景环境布局锚点 (唯一数值源 · Lead 维护)
// ------------------------------------------------------------
// 房间尺寸 / 墙面坐标系 / 门窗字画挂位 / 家具落位 / 布光锚点全部收敛在这里。
// 任何环境建模模块 (room.ts / props.ts / lights.ts / fx.ts) 都不许再内联魔法数字,
// 需要新锚点就在本文件加字段, 并在注释里写清"为什么是这个值"。
//
// ============================================================
// 【尺度锚点 · 2026-10 比例重规划】读这一节再动任何尺寸
// ============================================================
// 全场景只有**一个**物理真相: 麻将牌。
//   CFG.tile = 0.8 × 1.1 × 0.5 单位 = 28 × 38.5 × 17.5 mm (标准 38 号牌)
//   → 1 世界单位 = 35 mm
// 于是所有环境尺寸都可以用真实尺寸反推 (mm()/cm() 两个换算函数就在下面):
//   · 牌桌 23 单位 = 805 mm ✓ (自动麻将机桌沿)
//   · 桌面绒面高 0.4 + 720 mm 桌高 → 地板 FLOOR_Y = -20.17
//   · 房间 3780 × 3780 × 2940 mm → ROOM_HALF 54 / WALL_H 84
//   · 墙裙 900 / 踢脚 100 / 腰线 45 / 顶角线 150 mm
//   · 格栅窗 850 × 1300, 窗台 900 mm; 字画 1300 × 570, 中心 1580 mm
//   · 宫灯 直径 480 / 体高 460 mm, 灯底 1960 mm
// **上一版的问题**: 房间被压到 56×56×18 单位 (1960 × 630 mm) 去"迁就"牌桌, 结果
// 屋里每一件东西 (窗 245×161 mm / 字画 218×95 mm / 圆凳 44 mm 高) 都成了微缩模型,
// 而麻将牌 (28 mm) 和牌桌 (805 mm) 是真实尺寸 —— 这就是"比例严重失衡"的根因。
// 正确做法不是缩房间, 而是**按牌牌反推的真实尺度重排整个房间**: 房间变大 2 倍、
// 变高 4.7 倍, 家具全部按真实尺寸重建。
// ------------------------------------------------------------
import * as THREE from 'three';

/** 1 世界单位 = 35 mm (由麻将牌正面宽 0.8 单位 = 28 mm 反推, 见文件头) */
export const UNIT_MM = 35;
/** 毫米 → 世界单位 */
export const mm = (v: number) => v / UNIT_MM;
/** 厘米 → 世界单位 */
export const cm = (v: number) => (v * 10) / UNIT_MM;

/** 地板高度 (世界 y): 绒面 0.4 - 桌高 720 mm */
export const FLOOR_Y = 0.4 - cm(72);
/** 房间半边长: 3780 mm 见方 (必须比相机 maxDistance 最大值 40 大出 ≥6 单位余量; 桌面 30 / 竖屏 38 / 短屏 40) */
export const ROOM_HALF = cm(189);
/** 墙高 (净高): 地板 → 顶棚 2940 mm */
export const WALL_H = cm(294);
/** 顶棚世界 y */
export const CEIL_Y = FLOOR_Y + WALL_H;
/** 墙裙总高 (含踢脚) 900 mm */
export const WAINSCOT_H = cm(90);
/** 踢脚线高 100 mm */
export const SKIRTING_H = cm(10);
/** 腰线 (墙裙上沿压条) 高 45 mm */
export const CHAIR_RAIL_H = cm(4.5);
/** 顶角线 (檐口) 高 150 mm */
export const CROWN_H = cm(15);

/**
 * 牌桌下部结构: 桌框底面在 y=0, 桌腿一直落到地板 (FLOOR_Y)。
 * table.ts 用它把车削腿身从"3.6 单位的小短腿"拉伸成 580 mm 的真实桌腿。
 */
export const TABLE_LEG_Y = FLOOR_Y;
/** 桌腿肩部起点 (旧几何 -1.2): 此点以上保持原样, 以下才会被拉长 */
export const TABLE_LEG_SHOULDER_Y = -1.2;

/** 墙面朝向枚举: 0 北(z-) 1 南(z+) 2 西(x-) 3 东(x+) */
export type WallSide = 0 | 1 | 2 | 3;

export interface WallFrame {
  side: WallSide;
  /** 墙面中心世界坐标 (y 由 floorY 决定, 这里只给 x/z) */
  x: number;
  z: number;
  /** Group 绕 Y 旋转: 使局部 +Z 指向房间内侧 */
  ry: number;
  /** 沿墙总长 */
  span: number;
  /** 中文方位名 (调试用) */
  name: string;
}

/**
 * 四面墙的局部系定义。ry 的推导: 绕 Y 旋转 θ 把局部 +Z 映射到 (sinθ, 0, cosθ)。
 *   北墙 (z = -half, 内法线 +Z) → θ = 0
 *   南墙 (z = +half, 内法线 -Z) → θ = π
 *   西墙 (x = -half, 内法线 +X) → θ = π/2
 *   东墙 (x = +half, 内法线 -X) → θ = -π/2
 */
export const WALL_FRAMES: WallFrame[] = [
  { side: 0, x: 0, z: -ROOM_HALF, ry: 0, span: ROOM_HALF * 2, name: '北' },
  { side: 1, x: 0, z: ROOM_HALF, ry: Math.PI, span: ROOM_HALF * 2, name: '南' },
  { side: 2, x: -ROOM_HALF, z: 0, ry: Math.PI / 2, span: ROOM_HALF * 2, name: '西' },
  { side: 3, x: ROOM_HALF, z: 0, ry: -Math.PI / 2, span: ROOM_HALF * 2, name: '东' },
];

/** 由墙面局部坐标 (沿墙 x, 高度 y, 进深 z) 求世界坐标 */
export function wallToWorld(f: WallFrame, localX: number, localY: number, localZ: number): THREE.Vector3 {
  const cos = Math.cos(f.ry);
  const sin = Math.sin(f.ry);
  // Ry(θ) · (x, y, z) = (x·cosθ + z·sinθ, y, -x·sinθ + z·cosθ)
  return new THREE.Vector3(f.x + localX * cos + localZ * sin, FLOOR_Y + localY, f.z - localX * sin + localZ * cos);
}

// ------------------------------------------------------------
// 相机 / 雾 / 布光 (init.ts / environment.ts / lights.ts 共用)
// ------------------------------------------------------------
/**
 * 注意 setCam(dist, polar, azi) 的 dist 是「距原点」不是距 target:
 *   pos = (dist·sinPolar·cosAzi, dist·cosPolar, dist·sinPolar·sinAzi), target=(0,targetY,0)
 * 所以旧版字面 dist 20 / polar 50° 实际是相机 (0,12.856,15.321) / 距目标 22.05 /
 * 等效极角 44.02° (初版注释按 50° 写高估了)。
 *
 * 2026-12-20 第二轮: 用户反馈「摄像头有点低了」→ 三档统一抬高 (更接近俯看全桌，
 * 手牌/牌墙/四家座位仍在屏内; 不碰 min/max 距离与极角约束):
 *   · 桌面   dist 20→21.5, polar 50→44, targetY -3   : 相机 y 12.86→15.47 (+20.3%)，
 *            等效极角 44.02°→39.0°；1440×900 手牌底 NDC -0.821→-0.829 基本不变，
 *            桌面横向 NDC 1.388→1.170 (整桌更完整)。
 *   · 竖屏   dist 27.5→30.5, polar 64→56, targetY 5.2: 相机 y 12.06→17.06，等效 74.5°→64.9°,
 *            手牌底 -0.532→-0.518，手牌横宽 NDC .939→.786。
 *   · 矮横屏 dist 22→24, polar 55→51, targetY -3.5 : 相机 y 12.62→15.10，等效 48.2°→45.1°,
 *            手牌底 -.404→-.401。
 * 数值由 three 透视投影穷举得到 (test/fix-scene-round2.test.ts 固化为断言)。
 *
 * 2026-12-21 第五轮: 用户「摄像头太低了，高移一点」→
 *   a) 默认三档再小幅抬高 (fov/dist/targetY 不动; 5 个视口实测手牌仍在屏内):
 *      桌面 polarDeg 44→41 (camY 15.466→16.226, 等效 38.97°→36.27°);
 *      竖屏 polarDegMobile 56→53 (camY 17.055→18.355, 等效 64.88°→61.63°);
 *      短屏 polarDegShort 51→47 (camY 15.104→16.368, 等效 45.07°→41.46°).
 *   b) 根因是 OrbitControls 可拖到 maxPolar=0.49π=88.2°, 此时桌面视角几乎水平
 *      (camY = targetY + R·cos88.2° = −2.254, 低于桌面 y=.4), 只剩桌裙/北家手牌。
 *      故 maxPolar 收紧为 0.37π=66.6°: 实测极限下仍能看见全桌/四家牌墙/自家手牌,
 *      再低 (70°+) 桌裙已近半屏、不可用。minPolar 14.4°、min/max 距离保持不动。
 *
 * 2026-12-21 第六轮 (本轮): 用户「视角太低、有点远, 调到舒服的位置」→ 在第五轮口径上微调 + 封死极端:
 *   · 桌面默认 dist 21.5 保持 (默认视距已让牌桌铺满画面; 上一版实验值 43 会把镜头拉到半空/天花板,
 *     已恢复), polarDeg 41→39: camY 16.226→16.709 (+3%), 等效极角 36.27°→34.47°,
 *     2040×1020 手牌 903–968px (底边留 51px) / 1440×900 797–854 / 1280×640 567–608, NDC 全在屏内;
 *   · 远墙顶 NDC 0.918 (仍露出顶栏下方), 桌面四角 felt NDC ±0.89 (2040×1020);
 *   · maxPolar 保持第五轮的 0.37π=66.6° (竖屏默认等效极角 61.63° 必须留在限位内, 不能再收紧):
 *     拖到最低 camY=6.49 (高于桌面 y=.4), 六视口极限手牌/远墙/中庭全部在 NDC 内;
 *     旧版 0.49π=88.2° 的低机位路径仍被封死;
 *   · maxDist 44→30 (桌面档): 滚轮/双指最多拉到 30 (上一版 48 会远到看全屋、牌桌变小);
 *     30 时全桌仍在屏 (felt NDC ±0.57) — 避免用户误把镜头滚太远;
 *   · 底部令台锚点同步 `--action-band-bottom: calc(13.13vh + 8px) → calc(11.45vh + 8px)`
 *     (手牌顶 88.55vh → 令台底距手牌上沿 ≈8px, 三桌面视口实测 7.98–8.0px);
 *   · 竖屏 30.5/53/5.2/38 与短屏 24/47/-3.5/40 不动; minPolar 14.4° / minDist 9.5 不动。
 * 数值与六视口极限投影见 tmp/r6-camera/ 实测与 test/r5-camera.test.ts (已按本轮更新)。
 */
export const CAMERA = {
  /** 默认机位距离 (第六轮保持 21.5, 牌桌已铺满画面; 实验值 43 已撤回) */
  dist: 21.5,
  /** 最近 / 最远距离 (桌面最远 30: 再拉远牌桌就显小、失去「近一点」; 仍在墙内) */
  minDist: 9.5,
  maxDist: 30,
  /** 极角上下限: 最高 14.4° (不变), 最低 0.37π=66.6° (第五轮收紧, 竖屏默认 61.63° 仍在限内) */
  minPolar: Math.PI * 0.08,
  maxPolar: Math.PI * 0.37,
  /** 默认极角 (deg): 第五轮 44→41, 第六轮 41→39 (等效 34.47°, 相机 y 16.71) */
  polarDeg: 39,
  /** 透视 FOV (竖屏手机用更大的垂直 FOV 才能容纳 14 张手牌) */
  fov: 45,
  fovMobile: 74,
  /** 轨道中心高度 (视线中心在桌面下方 3.4 单位, 让手牌落在画面下沿之上) */
  targetY: -3.0,
  distMobile: 30.5,
  polarDegMobile: 53,
  maxDistMobile: 38,
  targetYMobile: 5.2,
  fovShort: 60,
  distShort: 24,
  polarDegShort: 47,
  maxDistShort: 40,
  targetYShort: -3.5,
} as const;

/** 雾: 房间对角 ≈ 152 单位, 从 74 开始压暗, 到 200 完全吃掉 — 只给远角一层层次 */
export const FOG = {
  color: '#241a12',
  near: cm(260),
  far: cm(700),
} as const;

/**
 * 布光锚点与强度。房间放大到 3.8 m 后, 点光/聚光的强度必须按 1/d² 重新标定:
 * 吊灯点光到桌面 43 单位 (旧 7.3), 同样照度需要 ~35 倍强度。
 * 方向光 (key / winWarm) 与距离无关, 强度保持不动。
 */
export const LIGHTS = {
  key: [-40, 50, 37] as const,
  winWarm: [30, 27, 60] as const,
  fill: [-14, 26, -22] as const,
  rim: [31, 13, 14] as const,
  /** fill/rim 的缓移幅度 (main.ts 每帧写 position, 基准值必须与本锚点一致)
   *
   *  2026-10 第三轮: 归零。房间放大到 3.78 m 后, 点光在 20+ 单位外扫过 1 m,
   *  会在白牌面/漆面上拖出一条移动的高光边 —— 实测就是"牌墙一直在闪"。
   *  氛围光宁可死一点也不要有闪烁感; 真要"烛火感", 交给 fx 的光池呼吸 (±2%)。 */
  swayFill: 0,
  swayRim: 0,
  /** 阴影正交框半宽: 覆盖整间房 (房间对角 152, 斜投影需要 ±70 才不裁掉远角) */
  shadowOrtho: 70,
  intensity: {
    key: 0.26,
    winWarm: 0.22,
    spot: 560,
    fill: 90,
    rim: 90,
    pendant: 300,
    cornerLantern: 120,
    // 房间从 1.96 m 放大到 3.78 m 后, 主光照不到墙裙下半截 (光强 1/d² 掉得快),
    // 环境光必须抬一档, 否则墙裙看起来是"黑洞"; 明暗层次仍由主光与 IBL 负责。
    amb: 0.62,
    hemi: 0.3,
    environment: 0.55,
  },
} as const;

// ------------------------------------------------------------
// 地板 / 地毯
// ------------------------------------------------------------
export const FLOOR = {
  /** 拼板沿 X 方向铺 (长边), 单板宽 120 mm */
  plankWidth: cm(12),
  /** 单板长 1200 mm */
  plankLength: cm(120),
  /** 整体贴图重复次数 (木地板 UV 平铺密度) */
  repeat: 7,
} as const;

export const RUG = {
  /** 地毯尺寸 (X × Z): 牌桌 805 见方, 四周留出 ~1 m 走动区 → 2800 × 2600 mm */
  w: cm(280),
  h: cm(260),
  /** 地毯中心 (与牌桌同心) */
  x: 0,
  z: 0,
  /** 地毯边缘流苏长度 50 mm */
  fringe: cm(5),
  /** 毯体厚 17.5 mm (0.5 单位 × 35 mm; 毯面上所有落地小件的接触阴影都要抬高到毯面) */
  thickness: 0.5,
  /** 地毯离地高度 (避免与地板 z-fight) */
  y: FLOOR_Y + 0.015,
} as const;

// ------------------------------------------------------------
// 格栅窗: 每面墙 2 扇, 对称 ±1296 mm, 850×1300, 窗台 900 mm
//   墙 3780 宽: 窗台沿 |x| = 24.1~48.4, 中央字画在 ±18.6, 互不遮挡。
// ------------------------------------------------------------
export interface WindowSpot {
  frame: WallFrame;
  /** 沿墙局部 x 偏移 */
  localX: number;
  /** 窗洞宽/高 */
  w: number;
  h: number;
  /** 窗台相对 floorY 的高度 (窗洞下沿) */
  sillY: number;
  /** 窗洞进深 (墙厚) */
  depth: number;
}

/** 窗中心高度 (相对 floorY): 850×1300 窗 + 900 窗台 → 中心 1550 */
const WINDOW_CENTER_Y = cm(155);
const WINDOW_W = cm(85);
const WINDOW_H = cm(130);
const WINDOW_DEPTH = cm(16);

export const WINDOWS: WindowSpot[] = WALL_FRAMES.flatMap((frame) =>
  [-cm(127), cm(127)].map((localX) => ({
    frame,
    localX,
    w: WINDOW_W,
    h: WINDOW_H,
    sillY: WINDOW_CENTER_Y - WINDOW_H / 2,
    depth: WINDOW_DEPTH,
  }))
);

// ------------------------------------------------------------
// 墙面字画: 每面墙 中央横卷 (两侧立轴在 3.78 m 墙上放不下, 已取消)
// ------------------------------------------------------------
export interface ArtSpot {
  frame: WallFrame;
  /** 横卷中心相对 floorY 的高度 (1580 mm) */
  centerY: number;
  /** 横卷画面宽高 (1300 × 570 mm) */
  scrollW: number;
  scrollH: number;
  /** 两侧立轴沿墙偏移 (0 = 不放立轴) */
  sideOffset: number;
  /** 立轴缩放 (相对标准 850 宽 × 3400 高); 0 = 不放 */
  sideScale: number;
}

export const ART: ArtSpot[] = WALL_FRAMES.map((frame) => ({
  frame,
  centerY: cm(158),
  scrollW: cm(130),
  scrollH: cm(57),
  sideOffset: 0,
  sideScale: 0,
}));

// ------------------------------------------------------------
// 顶棚梁架 / 天花
// ------------------------------------------------------------
export const CEILING = {
  /** 主梁沿 Z 方向排布: 4 道 (z = ±40.5 / ±13.5), 间距 945 mm */
  beamZs: [-cm(141.75), -cm(47.25), cm(47.25), cm(141.75)],
  /** 主梁截面宽 × 高 (150 × 250 mm) */
  beamW: cm(15),
  beamH: cm(25),
  /** 主梁底面距顶棚 (梁高本身) */
  beamDrop: cm(25),
  /** 井口天花: 每格 945 mm → 4×4 井口 */
  cofferW: cm(94.5),
  cofferD: cm(94.5),
  /** 井口格内凹深度 (浅格, 降低"密集感") */
  cofferDepth: cm(8),
} as const;

// ------------------------------------------------------------
// 吊灯 (宫灯): 桌面正上方, 灯底 1960 mm
// ------------------------------------------------------------
export const PENDANT = {
  /** 灯笼顶部世界 y */
  topY: FLOOR_Y + cm(196) + cm(46),
  /** 灯体高度 460 mm */
  bodyH: cm(46),
  /** 灯体半径 240 mm (直径 480) */
  radius: cm(24),
  /** 吊杆上端插进顶棚的深度 (避免端面与顶棚共面) */
  cordEmbed: cm(6),
} as const;

/** 吊灯实际光源位置 (灯体底面再下 600 mm 会掉到桌面, 这里落在灯心略下) */
export const PENDANT_LIGHT_Y = PENDANT.topY - PENDANT.bodyH - cm(10);

// ------------------------------------------------------------
// 四角宫灯 ×4 (吊在顶棚主梁交叉点下方 —— 不再贴墙, 3.78 m 墙面被窗与字画占满)
//   灯心高 2560 mm (梁底 2570), 直径 220 mm: 吊绳整段藏进梁里, 灯笼紧贴梁下,
//   从任何座位看都是"梁下挂着一盏灯", 而不是四根悬空的黑柱子。
// ------------------------------------------------------------
export interface CornerLanternSpot {
  x: number;
  z: number;
  /** 灯笼中心世界 y */
  y: number;
  /** 灯笼视觉体总高 (含流苏) */
  size: number;
  /** 是否带点光源 (移动端会省掉) */
  light: boolean;
}

const LANTERN_POS = cm(141.75); // 与 CEILING.beamZ 的第一道主梁重合

export const HANGING_LANTERNS: CornerLanternSpot[] = [
  { x: -LANTERN_POS, z: -LANTERN_POS, y: FLOOR_Y + cm(256), size: cm(46), light: true },
  { x: LANTERN_POS, z: -LANTERN_POS, y: FLOOR_Y + cm(256), size: cm(46), light: true },
  { x: -LANTERN_POS, z: LANTERN_POS, y: FLOOR_Y + cm(256), size: cm(46), light: false },
  { x: LANTERN_POS, z: LANTERN_POS, y: FLOOR_Y + cm(256), size: cm(46), light: false },
];

/**
 * 灯笼的比例换算 (props.ts 做视觉体, lights.ts 放点光源):
 *   基准灯笼 (R=0.42, H=0.86) 含流苏总高 ≈ 1.75, scale=size/1.75。
 */
export const HANGING_LANTERN = {
  scale: cm(46) / 1.75,
  /** 点光源相对灯笼中心的下移量 */
  lightDrop: 0.2,
  /** 吊绳半径 */
  cordR: 0.045,
} as const;

// ------------------------------------------------------------
// 家具落位 (世界坐标, y = FLOOR_Y)
//   原则: 北半间放主体 (矮柜 / 大盆栽 / 盆景几 / 茶席), 从南位看过去有层次;
//   西墙放折叠屏风, 东墙放香几; 四家圆凳环 r = 595 mm (掖在桌沿下)。
// ------------------------------------------------------------
export interface Spot {
  x: number;
  z: number;
  /** 朝向 (绕 Y), 让家具正面朝房间中心 */
  ry: number;
}

/** 面朝房间中心的朝向 */
export function facingCenter(x: number, z: number) {
  return Math.atan2(-x, -z);
}

/** 圆凳环半径: 桌沿 11.5 + 595 mm, 凳面自然掖进桌沿下方 */
export const STOOL_RING = cm(59.5);

/** 家具局部尺寸 → 世界单位的统一倍率 (家具模型按 1 单位 = 29 cm 手写, 见 props.ts 头注) */
export const PROP_SCALE = 8.3;

export const FURNITURE = {
  /** 折叠屏风: 西墙两窗之间 (z 净宽 1680 mm, 正好放下 1740 mm 的三扇屏风) */
  screen: { x: -cm(172), z: 0, ry: Math.PI / 2 } as Spot,
  /** 茶席方几 + 茶具: 东北 */
  teaTable: { x: cm(112), z: -cm(120), ry: -Math.PI / 5 } as Spot,
  /** 盆景几架: 西北 */
  bonsai: { x: -cm(120), z: -cm(120), ry: Math.PI / 7 } as Spot,
  /** 圆凳 ×4 (四家方位, 环 r) */
  stools: [
    { x: 0, z: STOOL_RING },
    { x: -STOOL_RING, z: 0 },
    { x: 0, z: -STOOL_RING },
    { x: STOOL_RING, z: 0 },
  ] as Array<{ x: number; z: number }>,
  /** 落地行灯 ×2 (东西两侧) */
  floorLamps: [
    { x: cm(150), z: cm(60) },
    { x: -cm(150), z: cm(60) },
  ] as Array<{ x: number; z: number }>,
  /** 矮柜 (北墙下, 字画正下方) */
  cabinet: { x: cm(20), z: -cm(166), ry: 0 } as Spot,
  /** 香几 + 香炉 (东墙下) */
  incense: { x: cm(168), z: cm(10), ry: -Math.PI / 2 } as Spot,
  /** 大盆栽 ×2 (西北角 / 东墙中段, 避开南位相机贴脸; 冠幅 ~1 m 不穿墙) */
  plants: [
    { x: -cm(130), z: -cm(135) },
    { x: cm(135), z: -cm(40) },
  ] as Array<{ x: number; z: number }>,
} as const;

/** 屏风扇数 (折叠屏) 与单扇尺寸 (580 × 1780 mm) */
export const SCREEN_PANELS = 3;
export const SCREEN_PANEL = { w: cm(58), h: cm(178) } as const;

// ------------------------------------------------------------
// 窗光在地板上投出的光池 (假体积光 + 光池贴片, 由 fx.ts 使用)
// ------------------------------------------------------------
export const WINDOW_LIGHT = {
  /** 光池颜色 (暖白, 模拟午后斜射) */
  color: '#ffe2b4',
  /** 光池在地板上的椭圆半径 (横跨墙面 / 沿进深): 与 850 mm 窗洞匹配 */
  poolRx: cm(90),
  poolRz: cm(65),
  /** 光池中心相对窗下沿向房间内偏移的距离 (落在桌沿外, 不压桌面) */
  inward: cm(70),
} as const;

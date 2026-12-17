// ============================================================
// scene/env/materials.ts — 场景材质总库 (唯一材质来源 · Lead 维护契约)
// ------------------------------------------------------------
// 全场景 (房间 / 家具 / 牌桌 / 骰子) 的 PBR 材质都从这里取, 目的是:
//   1. 同一木种/织物只有一份材质实例 → three 才能按材质合批, draw call 不炸;
//   2. 物理参数 (roughness/metalness/clearcoat/normalScale) 集中调, 风格统一;
//   3. 贴图 repeat 按「世界尺寸」换算, 木纹密度在不同构件上一致 ——
//      这是"建模精度"最直观的一环: 线脚上的木纹和桌面上的木纹必须是同一个尺度。
//
// 用法:
//   import { M } from './materials.ts';   // M 是惰性单例
//   new THREE.Mesh(geo, M.rosewood)
//
// 生命周期: 由 disposeMaterials() 在页面卸载时统一释放 (材质 + 其独占贴图)。
// 贴图本体由 Tex 内部缓存, 这里只用 texVariant 克隆出独立 repeat 的实例,
// 克隆共享底层 image, 不额外占显存。
//
// 注意: 移动端 (IS_MOBILE) 自动关闭法线/粗糙度贴图并降低贴图分辨率,
// 保证低端 GPU 不掉帧。降级只影响"细节", 不影响颜色与光照结构。
// ------------------------------------------------------------
import * as THREE from 'three';
import { Tex } from '../../tex.ts';
import { IS_MOBILE } from '../../constants.ts';

/** 克隆贴图并设置 repeat (共享底层 image, 独立 UV 变换) */
function rep(tex: THREE.Texture | null, rx: number, ry: number, rot = 0): THREE.Texture | null {
  if (!tex) return null;
  const t = tex.clone();
  t.needsUpdate = true;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  if (rot) {
    t.center.set(0.5, 0.5);
    t.rotation = rot;
  }
  return t;
}

/** 桌面端才用法线/粗糙度贴图 (移动端省显存与采样开销) */
const DETAIL = !IS_MOBILE;

export interface WoodOpts {
  /** 颜色贴图重复 (沿 u, 沿 v) */
  repeat?: [number, number];
  /** 木纹方向: 0 = 沿 U 水平, π/2 = 垂直 */
  rotate?: number;
  color?: string;
  roughness?: number;
  metalness?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  normalScale?: number;
  /** 贴图强度: 有些构件 (线脚小件) 木纹要弱一点, 避免噪 */
  texStrength?: number;
}

export type WoodKind = 'walnut' | 'rosewood' | 'cherry' | 'ebony';

/**
 * 木料材质工厂 (导出给需要自定义 repeat 的模块用, 例如桌腿要竖纹)。
 * 每次调用生成独立材质实例, 调用方负责在场景重建时 dispose。
 */
export function woodMaterial(kind: WoodKind, o: WoodOpts = {}): THREE.MeshPhysicalMaterial {
  const m = wood(kind, o);
  _owned.push(m);
  return m;
}

/** 织物材质工厂 (同上) */
export function clothMaterial(opts: Parameters<typeof cloth>[0]): THREE.MeshPhysicalMaterial {
  const m = cloth(opts);
  _owned.push(m);
  return m;
}

/** 金属材质工厂 (同上) */
export function metalMaterial(color: string, roughness: number): THREE.MeshStandardMaterial {
  const m = metal(color, roughness);
  _owned.push(m);
  return m;
}

/**
 * 沿长度方向带木纹的木料材质 —— 专供 geom.mouldingX/Y/Z 的挤出体。
 *
 * 为什么需要单独一个函数: ExtrudeGeometry 的侧面 UV 是
 *   u = 截面坐标 (profile.x), v = 沿挤出轴的长度
 * 而木纹贴图的纤维是沿 u 方向画的。直接贴上去, 木纹会横跨线脚的截面
 * (每 0.5 单位就重复一次), 看起来像塑料贴膜 —— 这是"线脚一眼假"的根因。
 * 这里把贴图旋转 90°, 让纤维沿 v (长度) 走, 并把 repeat 按
 * 「截面深度 / 每段长度」分别换算, 于是 80 单位长的踢脚线与 2 单位的
 * 桌腿木纹密度一致。
 *
 * @param kind        木种
 * @param profileDepth 截面在 profile.x 方向的跨度 (世界单位), 决定 u 的重复
 * @param grainSpan   每一段木纹的世界长度 (默认 3.2, 与家具尺度协调)
 */
export function woodMaterialAlongLength(kind: WoodKind, profileDepth: number, grainSpan = 3.2, color?: string) {
  const rx = Math.max(0.15, profileDepth / grainSpan);
  const map = rep(Tex.makeWood(kind), rx, 1, Math.PI / 2);
  const nrm = DETAIL ? rep(Tex.makeWoodNormal(kind), rx, 1, Math.PI / 2) : null;
  const rgh = DETAIL ? rep(Tex.makeWoodRough(kind), rx, 1, Math.PI / 2) : null;
  const m = new THREE.MeshPhysicalMaterial({
    map,
    normalMap: nrm,
    roughnessMap: rgh,
    normalScale: new THREE.Vector2(0.8, 0.8),
    color: color ?? '#ffffff',
    roughness: 0.48,
    metalness: 0.04,
    clearcoat: 0.42,
    clearcoatRoughness: 0.38,
    envMapIntensity: 0.85,
  });
  _owned.push(m);
  return m;
}

function wood(kind: WoodKind, o: WoodOpts = {}): THREE.MeshPhysicalMaterial {
  const [rx, ry] = o.repeat ?? [1, 1];
  const rot = o.rotate ?? 0;
  const map = rep(Tex.makeWood(kind), rx, ry, rot);
  const nrm = DETAIL ? rep(Tex.makeWoodNormal(kind), rx, ry, rot) : null;
  const rgh = DETAIL ? rep(Tex.makeWoodRough(kind), rx, ry, rot) : null;
  const mat = new THREE.MeshPhysicalMaterial({
    map,
    normalMap: nrm,
    roughnessMap: rgh,
    normalScale: new THREE.Vector2(o.normalScale ?? 0.75, o.normalScale ?? 0.75),
    color: o.color ?? '#ffffff',
    roughness: o.roughness ?? 0.52,
    metalness: o.metalness ?? 0.04,
    clearcoat: o.clearcoat ?? 0.35,
    clearcoatRoughness: o.clearcoatRoughness ?? 0.42,
    envMapIntensity: 0.85,
  });
  return mat;
}

/** 织物/绒面: 无金属度, 高粗糙, 用 sheen 模拟纤维逆光 */
function cloth(opts: {
  map?: THREE.Texture | null;
  normal?: THREE.Texture | null;
  rough?: THREE.Texture | null;
  color?: string;
  roughness?: number;
  sheen?: number;
  sheenColor?: string | THREE.Color;
  sheenRoughness?: number;
  normalScale?: number;
  side?: THREE.Side;
}) {
  return new THREE.MeshPhysicalMaterial({
    map: opts.map ?? null,
    normalMap: DETAIL ? (opts.normal ?? null) : null,
    roughnessMap: DETAIL ? (opts.rough ?? null) : null,
    normalScale: new THREE.Vector2(opts.normalScale ?? 0.45, opts.normalScale ?? 0.45),
    color: opts.color ?? '#ffffff',
    roughness: opts.roughness ?? 0.94,
    metalness: 0,
    sheen: opts.sheen ?? 0.55,
    sheenColor:
      opts.sheenColor instanceof THREE.Color ? opts.sheenColor : new THREE.Color(opts.sheenColor ?? '#9fd7b4'),
    sheenRoughness: opts.sheenRoughness ?? 0.6,
    side: opts.side ?? THREE.FrontSide,
    envMapIntensity: 0.5,
  });
}

/** 抛光金属 (黄铜/青铜) */
function metal(color: string, roughness: number, opts: { roughMap?: THREE.Texture | null } = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness: 1.0,
    roughnessMap: DETAIL ? (opts.roughMap ?? null) : null,
    envMapIntensity: 1.45,
  });
}

// ------------------------------------------------------------
// 材质集合
// ------------------------------------------------------------
export interface SceneMaterials {
  // ---- 木作 ----
  /** 桌框/桌腿: 胡桃木, 中等光泽清漆 */
  tableWood: THREE.MeshPhysicalMaterial;
  /** 家具主木 (茶桌/凳/柜): 胡桃木, 更暖一点 */
  furnitureWood: THREE.MeshPhysicalMaterial;
  /** 深色红木 (框条/窗棂/屏风框/梁): 接近哑光的深红褐 */
  rosewood: THREE.MeshPhysicalMaterial;
  /** 家具深色配件 (牙板/腿/托盘) */
  rosewoodDark: THREE.MeshPhysicalMaterial;
  /** 地板: 浅暖木拼板, 半哑 */
  floor: THREE.MeshPhysicalMaterial;
  /** 顶棚井口板: 深木, 全哑 (俯视不抢戏) */
  ceiling: THREE.MeshStandardMaterial;
  /** 竹材 (帘/筐) */
  bamboo: THREE.MeshStandardMaterial;

  // ---- 墙面 ----
  /** 灰泥墙面 */
  plaster: THREE.MeshStandardMaterial;
  /** 窗纸 (自发光暖黄, 双面) */
  paper: THREE.MeshStandardMaterial;
  /** 窗纸的背面/外侧 (更暗) */
  paperOuter: THREE.MeshStandardMaterial;

  // ---- 织物 ----
  /** 台面绒布: 单张 22×22 (中挖骰盘孔), 单一绿色材质 */
  felt: THREE.MeshPhysicalMaterial;
  /** 骰盘内衬: 与台面同色同纹理, 仅加一点自发光抵消盘壁阴影 */
  trayFelt: THREE.MeshPhysicalMaterial;
  /** 地毯 */
  rug: THREE.MeshStandardMaterial;
  /** 地毯流苏 */
  fringe: THREE.MeshStandardMaterial;
  /** 坐垫/锦缎 (绸面) */
  silk: THREE.MeshPhysicalMaterial;

  // ---- 金属 ----
  /** 抛光黄铜 (包角/围边/铆钉) */
  brass: THREE.MeshStandardMaterial;
  /** 做旧青铜 (香炉/门环/灯盖) */
  bronze: THREE.MeshStandardMaterial;

  // ---- 陶瓷/玻璃 ----
  /** 青瓷 (茶壶/杯) */
  celadon: THREE.MeshPhysicalMaterial;
  /** 白瓷 (花瓶/盏托) */
  porcelain: THREE.MeshPhysicalMaterial;
  /** 玻璃 (骰盘盖) */
  glass: THREE.MeshPhysicalMaterial;
  /** 黑漆 (屏风/托盘) */
  lacquer: THREE.MeshPhysicalMaterial;

  // ---- 灯 / 植物 ----
  /** 灯笼皮面 (自发光) */
  lanternSkin: THREE.MeshStandardMaterial;
  /** 灯笼骨架/灯盖 */
  lanternFrame: THREE.MeshStandardMaterial;
  /** 叶片 (alpha 贴图, 双面) */
  leaf: THREE.MeshStandardMaterial;
  /** 松针/细叶 */
  leafDark: THREE.MeshStandardMaterial;
  /** 树皮/枝干 */
  bark: THREE.MeshStandardMaterial;
  /** 盆土 */
  soil: THREE.MeshStandardMaterial;
  /** 假体积光柱 (加色混合) */
  lightShaft: THREE.MeshBasicMaterial;
}

let _m: SceneMaterials | null = null;
const _owned: THREE.Material[] = [];

/** 惰性单例: 首次访问时构建全部材质 (并登记以便统一释放) */
export function materials(): SceneMaterials {
  if (_m) return _m;
  const reg = <T extends THREE.Material>(m: T): T => {
    _owned.push(m);
    return m;
  };

  // ---- 木作 ----
  // 桌框: 5 单位 repeat 沿桌长 (23), 即每 4.6 单位一段木纹, 与家具尺度一致
  const tableWood = reg(
    wood('walnut', {
      repeat: [5, 1.4],
      color: '#f2e4d2',
      roughness: 0.46,
      clearcoat: 0.45,
      clearcoatRoughness: 0.34,
      // 0.7 → 0.22: 大平板上法线贴图的高频浮雕在斜视角会闪 (高光在纤维上跳),
      // 木纹交给颜色贴图, 法线只保留很轻的起伏。
      normalScale: 0.0,
    })
  );
  const furnitureWood = reg(
    wood('walnut', {
      // repeat 2.2 → 4.4: 家具 UV 被 uvK 压过之后，一张图要覆盖 ~1.5 m，
      // 木纹纤维被拉成"巨浪"，斜视角看就是桌面上一条条白痕。加密一倍后
      // 纤维回到 0.7 m 量级，配合下面压低的 normalScale 才像木头。
      repeat: [4.4, 4.4],
      color: '#f0e2d0',
      roughness: 0.56,
      clearcoat: 0.24,
      clearcoatRoughness: 0.48,
      // 0.8 → 0: 实测桌面上的白色条纹 100% 来自法线贴图的高光 (把 normalScale
      // 归零，条纹立刻消失)。大平板不需要浮雕，纹理交给颜色贴图。
      normalScale: 0.0,
    })
  );
  // 环境反射压低一档: 默认 0.85 会把窗光在桌面上反射成大片白色"油光",
  // 转动视角时这层高光还会游走 (看着像贴图在闪)。
  tableWood.envMapIntensity = 0.62;
  furnitureWood.envMapIntensity = 0.55;
  const rosewood = reg(
    wood('rosewood', {
      repeat: [3.2, 1.2],
      color: '#f4e8d8',
      roughness: 0.42,
      clearcoat: 0.5,
      clearcoatRoughness: 0.34,
      normalScale: 0.85,
    })
  );
  const rosewoodDark = reg(
    wood('rosewood', {
      repeat: [1.8, 1.8],
      rotate: Math.PI / 2,
      color: '#e8dcc8',
      roughness: 0.48,
      clearcoat: 0.35,
      clearcoatRoughness: 0.42,
    })
  );
  // 地板: 贴图本身是 8 块拼板的整幅图, repeat 7 → 每 11.4 单位一组, 板宽 ≈1.4
  const floor = reg(
    wood('cherry', {
      repeat: [3, 3],
      color: '#f6ead8',
      roughness: 0.58,
      clearcoat: 0.28,
      clearcoatRoughness: 0.55,
      normalScale: 0.55,
    })
  );
  const ceilingMap = rep(Tex.makePlaster(), 4, 4);
  const ceiling = reg(
    new THREE.MeshStandardMaterial({
      map: ceilingMap,
      normalMap: DETAIL ? rep(Tex.makePlasterNormal(), 4, 4) : null,
      normalScale: new THREE.Vector2(0.35, 0.35),
      color: '#f7ead6',
      roughness: 0.94,
      metalness: 0,
      envMapIntensity: 0.35,
      // 顶棚底面朝下, 只有环境光/半球光能照到, 实测偏暗; 用贴图自发光抬一档,
      // 保证"天花底色比梁浅"而不冲淡梁的暗缝层次。
      emissive: new THREE.Color('#40301e'),
      emissiveMap: ceilingMap,
      emissiveIntensity: 0.85,
    })
  );
  const bamboo = reg(
    new THREE.MeshStandardMaterial({
      map: rep(Tex.makeBamboo(), 3, 3),
      normalMap: DETAIL ? rep(Tex.makeBambooNormal(), 3, 3) : null,
      color: '#f6efd8',
      roughness: 0.62,
      metalness: 0.03,
    })
  );

  // 墙裙池板: **不做浅色板心** —— 枨条之间直接露出墙面 (同一种棕色)。
  // 用户明确要求去掉这些白色块: 它们在一片深棕木作里是整面墙最亮的地方。

  // ---- 墙面 ----
  const plaster = reg(
    new THREE.MeshStandardMaterial({
      map: rep(Tex.makePlaster(), 5, 2),
      normalMap: DETAIL ? rep(Tex.makePlasterNormal(), 5, 2) : null,
      roughnessMap: DETAIL ? rep(Tex.makePlasterRough(), 5, 2) : null,
      normalScale: new THREE.Vector2(0.55, 0.55),
      color: '#f4e8d8',
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.4,
    })
  );
  const paper = reg(
    new THREE.MeshStandardMaterial({
      map: rep(Tex.makePaper(), 1, 1),
      emissiveMap: rep(Tex.makePaper(), 1, 1),
      emissive: new THREE.Color('#ffb46a'),
      emissiveIntensity: 1.15,
      color: '#ffffff',
      roughness: 0.92,
      metalness: 0,
      side: THREE.DoubleSide,
    })
  );
  const paperOuter = reg(
    new THREE.MeshStandardMaterial({
      map: rep(Tex.makePaper(), 1, 1),
      color: '#c8b090',
      roughness: 0.95,
      metalness: 0,
      side: THREE.FrontSide,
    })
  );

  // ---- 织物 ----
  const feltBase = {
    roughness: 0.94,
    metalness: 0,
    sheen: 0.5,
    sheenColor: new THREE.Color('#7fd8a8'),
    sheenRoughness: 0.55,
  };
  // 单张绒布: 正方形 UV 密度 (7×7), 避免旧版 Z/X 两块 10×2.2 / 4.2×0.8
  // 各向异性导致的明暗差; color 恒为白色, 不再用 #d4dad0 压暗其中一块。
  const felt = reg(
    cloth({
      map: rep(Tex.makeFelt(), 7, 7),
      normal: rep(Tex.makeFeltNormal(), 7, 7),
      rough: rep(Tex.makeFeltRough(), 7, 7),
      color: '#ffffff',
      normalScale: 0.3,
      ...feltBase,
    })
  );
  // 骰盘内衬: clone 共享同一份绒布贴图/参数, 只加一点绿色自发光。
  // 盘深 1.17, 盘壁会把桌面主光挡掉大半, 纯 PBR 材质在里面必然发黑;
  // 自发光只抬暗部, 不改变色相 (仍与台面同色)。
  const trayFelt = reg(felt.clone());
  trayFelt.emissive = new THREE.Color('#123a24');
  trayFelt.emissiveIntensity = 1.1;
  // 内衬四壁的绕向在低角度/俯视之间容易看到背面; 双面渲染只作用于骰盘这两块,
  // 不影响桌面绒布, 保证"从任何角度看内衬都是绿色"。
  trayFelt.side = THREE.DoubleSide;
  const rug = reg(
    new THREE.MeshStandardMaterial({
      map: rep(Tex.makeRug(), 1, 1),
      normalMap: DETAIL ? rep(Tex.makeRugNormal(), 1, 1) : null,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughness: 0.97,
      metalness: 0,
      envMapIntensity: 0.28,
    })
  );
  const fringe = reg(
    new THREE.MeshStandardMaterial({
      map: rep(Tex.makeRugFringe(), 1, 1),
      transparent: true,
      alphaTest: 0.35,
      roughness: 0.95,
      metalness: 0,
      side: THREE.DoubleSide,
    })
  );
  const silk = reg(
    new THREE.MeshPhysicalMaterial({
      map: rep(Tex.makeSilk(), 2, 2),
      normalMap: DETAIL ? rep(Tex.makeSilkNormal(), 2, 2) : null,
      normalScale: new THREE.Vector2(0.35, 0.35),
      color: '#f6ece0',
      roughness: 0.42,
      metalness: 0,
      sheen: 0.9,
      sheenColor: new THREE.Color('#f3d2ae'),
      sheenRoughness: 0.32,
      clearcoat: 0.25,
      clearcoatRoughness: 0.4,
      envMapIntensity: 0.9,
    })
  );

  // ---- 金属 ----
  const brass = reg(metal('#d9b25e', 0.24, { roughMap: DETAIL ? Tex.makeMetalRough() : null }));
  brass.emissive = new THREE.Color('#1d1204');
  const bronze = reg(metal('#8d6b3f', 0.52, { roughMap: DETAIL ? Tex.makeMetalRough() : null }));
  bronze.emissive = new THREE.Color('#0d0903');

  // ---- 陶瓷/玻璃 ----
  const celadon = reg(
    new THREE.MeshPhysicalMaterial({
      map: Tex.makeCeladon(),
      normalMap: DETAIL ? Tex.makeCeladonNormal() : null,
      normalScale: new THREE.Vector2(0.35, 0.35),
      color: '#f2f8f4',
      roughness: 0.16,
      metalness: 0,
      clearcoat: 1,
      clearcoatRoughness: 0.08,
      envMapIntensity: 1.5,
    })
  );
  const porcelain = reg(
    new THREE.MeshPhysicalMaterial({
      map: Tex.makePorcelain(),
      color: '#f6f1e4',
      roughness: 0.2,
      metalness: 0,
      clearcoat: 0.9,
      clearcoatRoughness: 0.12,
      envMapIntensity: 1.35,
    })
  );
  // 玻璃 (骰盘盖): 极低不透明度 + 无 clearcoat。
  // 踩过的坑: clearcoat=1 且 side=DoubleSide 时, 玻璃上下两个面各自叠加一层
  // 强反射, 在桌面主光的正下方会把整个骰盘糊成一块发白的"毛玻璃板",
  // 骰子完全看不见。改成单面 + 微弱 clearcoat + 低 opacity 后才是"隔着玻璃看骰子"。
  const glass = reg(
    new THREE.MeshPhysicalMaterial({
      color: '#cfe6e4',
      transparent: true,
      opacity: 0.1,
      roughness: 0.02,
      metalness: 0,
      clearcoat: 0.35,
      clearcoatRoughness: 0.02,
      envMapIntensity: 0.9,
      side: THREE.FrontSide,
      depthWrite: false,
    })
  );
  const lacquer = reg(
    new THREE.MeshPhysicalMaterial({
      color: '#241a14',
      roughness: 0.28,
      metalness: 0.05,
      clearcoat: 1,
      clearcoatRoughness: 0.1,
      envMapIntensity: 1.1,
    })
  );

  // ---- 灯 / 植物 ----
  const lanternSkin = reg(
    new THREE.MeshStandardMaterial({
      map: Tex.makeLantern(),
      emissiveMap: Tex.makeLantern(),
      emissive: new THREE.Color('#ff8a3c'),
      emissiveIntensity: 1.35,
      color: '#ffe8d0',
      roughness: 0.55,
      metalness: 0,
      side: THREE.DoubleSide,
    })
  );
  const lanternFrame = reg(new THREE.MeshStandardMaterial({ color: '#3a2414', roughness: 0.5, metalness: 0.35 }));
  const leaf = reg(
    new THREE.MeshStandardMaterial({
      map: Tex.makeLeafCluster(),
      alphaTest: 0.42,
      transparent: false,
      side: THREE.DoubleSide,
      color: '#c8e0b0',
      roughness: 0.85,
      metalness: 0,
      envMapIntensity: 0.55,
    })
  );
  const leafDark = reg(
    new THREE.MeshStandardMaterial({
      map: Tex.makeLeafCluster(),
      alphaTest: 0.42,
      side: THREE.DoubleSide,
      color: '#8aa878',
      roughness: 0.9,
      metalness: 0,
    })
  );
  const bark = reg(new THREE.MeshStandardMaterial({ color: '#4a3423', roughness: 0.95, metalness: 0 }));
  const soil = reg(new THREE.MeshStandardMaterial({ color: '#241a12', roughness: 1, metalness: 0 }));
  const lightShaft = reg(
    new THREE.MeshBasicMaterial({
      map: Tex.makeLightShaft(),
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );

  _m = {
    tableWood,
    furnitureWood,
    rosewood,
    rosewoodDark,
    floor,
    ceiling,
    bamboo,
    plaster,
    paper,
    paperOuter,
    felt,
    trayFelt,
    rug,
    fringe,
    silk,
    brass,
    bronze,
    celadon,
    porcelain,
    glass,
    lacquer,
    lanternSkin,
    lanternFrame,
    leaf,
    leafDark,
    bark,
    soil,
    lightShaft,
  } satisfies SceneMaterials;
  return _m;
}

/**
 * 惰性代理: 用 `M.walnut` 的写法直接拿材质, 首次访问才构建。
 * 这样各模块顶层 import 不会触发 canvas 绘制 (buildEnvironment 里调用即可)。
 */
export const M: SceneMaterials = new Proxy({} as SceneMaterials, {
  get(_t, prop: string | symbol) {
    const m = materials() as unknown as Record<string | symbol, unknown>;
    return m[prop];
  },
  has(_t, prop) {
    return prop in (materials() as unknown as object);
  },
  ownKeys() {
    return Reflect.ownKeys(materials() as unknown as object);
  },
  getOwnPropertyDescriptor() {
    return { enumerable: true, configurable: true };
  },
});

/** 释放全部材质 (页面卸载 / 场景重建) */
export function disposeMaterials() {
  for (const m of _owned) {
    // 贴图是 Tex 缓存的 clone (共享 image), 只释放材质本身; clone 的 GPU 纹理
    // 由 three 在材质释放后按引用计数回收, 这里显式 dispose 会误伤共享 image。
    m.dispose();
  }
  _owned.length = 0;
  _m = null;
}

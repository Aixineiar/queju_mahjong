// ============================================================
// scene/environment.ts — 场景环境编排层
// ------------------------------------------------------------
// 本文件**只做编排**, 不再内联任何几何 —— 这是 2026-09 场景重构的核心变化:
//
//   env/room-building.ts 房间建筑 (地板/地毯/墙裙/格栅窗/顶棚梁架/角柱)
//   env/props.ts     家具道具 (屏风/茶席/圆凳/盆景几/矮柜/香几/行灯/宫灯/四角宫灯)
//   env/plants.ts    程序化植物 (盆景/大盆栽)
//   env/wall-art.ts  墙面字画 (横卷 + 立轴)
//   env/fx.ts        窗光光池 / 体积光柱 / 后期管线
//   lights.ts        三段式布光 + 实时阴影
//
// 这里负责:
//   1. 背景天幕 + IBL 环境光 + 雾
//   2. 按固定顺序调用上面各模块 (顺序影响重叠件的绘制次序, 不要随意打乱)
//   3. 顶层 env Group 挂到 scene
//
// 坐标系与锚点全部来自 env/layout.ts (唯一数值源), 本文件不含魔法数字。
// ------------------------------------------------------------
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Tex } from '../tex.ts';
import { sceneRefs } from '../state/scene-refs.ts';
import { IS_MOBILE, dlog } from '../constants.ts';
import { buildRoom } from './env/room-building.ts';
import { buildProps } from './env/props.ts';
import { buildWallArt } from './env/wall-art.ts';
import { buildFx } from './env/fx.ts';
import { clearOverheadGroups } from './overhead.ts';
import { ROOM_HALF, CEIL_Y, FOG, LIGHTS, CAMERA } from './env/layout.ts';

/** 环境构建耗时打点 (dlog 门控, 生产零开销) */
function timed<T>(label: string, fn: () => T): T {
  const t0 = performance.now();
  const r = fn();
  dlog(`[perf]   env/${label}: ${(performance.now() - t0).toFixed(1)}ms`);
  return r;
}

/**
 * 当前挂到 scene.environment 的环境贴图 (占位 DataTexture 或 PMREM 输出纹理)。
 * 替换前先释放旧引用, 避免旧纹理随 scene.environment 留存而泄漏; disposeEnvironmentTextures 统一释放。
 */
let _envTexture: THREE.Texture | null = null;

/** 释放当前环境贴图 (场景销毁/重装配用); 清空引用但不动 scene 本身。 */
export function disposeEnvironmentTextures(): void {
  if (_envTexture) {
    _envTexture.dispose();
    _envTexture = null;
  }
}

/**
 * 背景天幕 + IBL 环境贴图 + 雾。与几何构建拆开（PERF-06 第二步）：
 * 气氛/环境贴图必须在材质并行编译前就位（scene.environment 会改变 PBR program 变体），
 * 而房间/道具几何构建可以随后与 GPU 并行编译重叠。
 */
export function setupEnvironmentAtmosphere(): void {
  const scene = sceneRefs.scene!;

  // ---- 背景天幕: 房间几何之外的兜底视野 (等距柱状暖褐渐变) ----
  scene.background = Tex.makeBackground();

  // ---- IBL 环境光: RoomEnvironment 给材质柔和的漫反射与反射细节 ----
  // 强度 0.55 是"够用但不冲淡明暗"的平衡点: 再高会把阴影洗掉, 再低金属会发黑。
  // PERF-06: PMREM 首次 fromScene 会新编译约 5 个内置程序，Three onFirstUse 的同步
  // getProgramInfoLog/getShaderInfoLog 诊断在 ANGLE 下实测额外占 ~90ms；这里只是内置
  // RoomEnvironment 的环境贴图生成（内部渲染不暴露给用户），生成期间临时关闭错误诊断，
  // finally 无条件恢复；后续运行期/开发调试不受影响。
  const renderer = sceneRefs.renderer!;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const prevCheckShaderErrors = renderer.debug.checkShaderErrors;
  const tPmrem = performance.now();
  try {
    renderer.debug.checkShaderErrors = false;
    // PERF-06: 128 面预滤波 (原 256 面首启同步生成较慢)；PMREM_SIZE*4 与占位环境贴图高度一致。
    disposeEnvironmentTextures(); // 释放上一版占位/旧 PMREM 输出纹理
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04, 0.1, 100, { size: PMREM_SIZE }).texture;
    _envTexture = envTex;
    scene.environment = envTex;
    scene.environmentIntensity = LIGHTS.intensity.environment;
  } finally {
    renderer.debug.checkShaderErrors = prevCheckShaderErrors;
    pmrem.dispose();
  }
  dlog(`[perf]   env/pmrem(IBL): ${(performance.now() - tPmrem).toFixed(1)}ms`);

  // ---- 轻雾: 让 3780 mm 见方厅堂的远角自然沉暗, 增加进深 ----
  // 起点 74 单位 (2.6 m) / 终点 200 单位: 相机最远 30, 房间对角 ≈ 152,
  // 远处墙面刚好被雾压暗, 又不会把牌桌 (半径 ~11.5) 染上雾色。
  scene.fog = new THREE.Fog(FOG.color, FOG.near, FOG.far);
}

/** PERF-06: PMREM 输出尺寸（其中贴图 image.height = PMREM_SIZE * 4，占位与环境贴图共用）。 */
const PMREM_SIZE = 128;

/**
 * PERF-06: 在真实 PMREM 生成之前先挂一个同 mapping/image.height 的极小草稿环境贴图，
 * 让主体材质的线性程序在“有 envMap”口径下提前并行编译；随后真实 PMREM 替换时
 * program cacheKey 仍为 (CubeUVReflectionMapping=306, height=512)，无需重编译。
 * 占位贴图绝不用于最终渲染：调用方必须在首帧渲染前执行 setupEnvironmentAtmosphere()。
 */
export function setupPlaceholderEnvironmentForWarmup(): void {
  const scene = sceneRefs.scene!;
  const data = new Uint8Array([0, 0, 0, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.mapping = THREE.CubeUVReflectionMapping;
  // 只为 getParameters 的 envMapCubeUVHeight 派生与占位渲染安全；随后被真实 PMREM 替换
  (tex as unknown as { image: { data: Uint8Array; width: number; height: number } }).image = {
    data,
    width: 1,
    height: PMREM_SIZE * 4,
  };
  tex.needsUpdate = true;
  disposeEnvironmentTextures(); // 释放上一版占位/旧 PMREM 输出纹理
  _envTexture = tex;
  scene.environment = tex;
  scene.environmentIntensity = LIGHTS.intensity.environment;
  // fog 也参与材质 program 参数：提前设置与正式 atmosphere 相同的雾，
  // 否则主体批次会按无雾编译、真实 PMREM 后全部重编译。
  scene.fog = new THREE.Fog(FOG.color, FOG.near, FOG.far);
}

/** 房间/字画/家具/光效几何编排（不含气氛贴图）；返回挂到场景的 env 组。 */
export function buildEnvironmentGeometry(): THREE.Group {
  const scene = sceneRefs.scene!;
  const t0 = performance.now();

  // 场景重建时先清空俯视淡出注册表, 避免残留指向已释放对象
  clearOverheadGroups();

  const env = new THREE.Group();
  env.name = 'environment';
  // 先挂到 scene：增量并行编译只遍历已进入场景的材质；子节点仍按 room→wallArt→props→fx
  // 顺序加入 env，最终 scene.children / env.children 顺序与原先一致。
  scene.add(env);

  // ---- 按层次构建: 先建筑 → 再墙面装饰 → 再家具道具 → 最后光效 ----
  // 顺序有意义: 透明/加色光效必须最后加, 保证其在透明队列里的排序稳定。
  timed('room', () => buildRoom(env));
  timed('wallArt', () => buildWallArt(env));
  timed('props', () => buildProps(env));
  timed('fx', () => buildFx(env));

  // 房间尺寸自检 (只在调试模式输出):
  //   · 水平: 拉到最远时相机与墙之间要留余量, 否则会穿出墙外, 看到被背面剔除后的空洞;
  //   · 垂直: 最远距离 + 最高极角下的相机高度必须低于顶棚, 否则会穿过天花看到梁架顶面。
  const maxDist = CAMERA.maxDist;
  const camMaxY = CAMERA.targetY + Math.cos(CAMERA.minPolar) * maxDist;
  if (ROOM_HALF - maxDist < 6) {
    console.warn(
      `[env] ROOM_HALF(${ROOM_HALF}) 与相机 maxDistance(${maxDist}) 的余量不足 6 单位, ` +
        `拉远视角会贴墙/穿墙。请调整 env/layout.ts 的 CAMERA.maxDist。`
    );
  }
  if (camMaxY > CEIL_Y - 4) {
    console.warn(
      `[env] 相机最高点 y=${camMaxY.toFixed(1)} 太接近顶棚 ${CEIL_Y.toFixed(1)}, ` +
        `会穿过天花看到梁架顶面。请调整 CAMERA.maxDist / minPolar。`
    );
  }

  dlog(
    `[perf] buildEnvironment 内部合计: ${(performance.now() - t0).toFixed(1)}ms ` +
      `(移动端=${IS_MOBILE}, 房间半边长=${ROOM_HALF})`
  );
  return env;
}

/** 兼容入口：气氛/IBL + 几何一次构建（默认 initScene 同步路径/外部调用保持原语义）。 */
export function buildEnvironment(): THREE.Group {
  setupEnvironmentAtmosphere();
  return buildEnvironmentGeometry();
}

// ============================================================
// scene/init.ts — 场景初始化编排 (从 scene.ts 拆出)
// ------------------------------------------------------------
// 初始化整个 Three.js 场景: 渲染器 / 相机 / OrbitControls /
// 各子模块构建 (table / dice / marks / walls / lights / environment)。
// 其余构建细节分别在 ./table / ./dice / ./marks / ./wall-view /
// ./lights / ./environment 各自模块。
// ------------------------------------------------------------
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { networkRefs } from '../state/network-refs.ts';
import { sceneRefs } from '../state/scene-refs.ts';
import { CFG, MY_SEAT, IS_MOBILE, dlog, camAzimuthForSeat } from '../constants.ts';
import { TileFactory } from '../tile-factory.ts';
import { setCam } from './shared.ts';
import { buildTable } from './table.ts';
import { buildDice } from './dice.ts';
import { buildSeatMarks } from './marks.ts';
import { buildWalls } from './wall-view.ts';
import { buildLights } from './lights.ts';
import { buildEnvironment } from './environment.ts';
import { setupRenderPipeline } from './env/fx.ts';
import { CAMERA } from './env/layout.ts';

/** 当前相机视角档位: 竖屏手机 / 短屏横屏 / 桌面 */
type ViewportCamMode = 'mobile' | 'short' | 'desktop';
let viewportCamMode: ViewportCamMode | null = null;

function viewportCamModeNow(): ViewportCamMode {
  if (innerWidth < 768) return 'mobile';
  if (innerHeight <= 520) return 'short';
  return 'desktop';
}

/**
 * 屏幕旋转/跨断点 resize 时切换机位档位。只在档位变化时重置, 不干扰
 * 同一档位内的用户缩放/旋转。
 */
export function refreshViewportCamera() {
  const mode = viewportCamModeNow();
  if (mode === viewportCamMode || !sceneRefs.camera || !sceneRefs.controls) return;
  viewportCamMode = mode;
  const narrow = mode === 'mobile';
  const short = mode === 'short';
  const fov = narrow ? CAMERA.fovMobile : short ? CAMERA.fovShort : CAMERA.fov;
  const dist = narrow ? CAMERA.distMobile : short ? CAMERA.distShort : CAMERA.dist;
  const polar = narrow ? CAMERA.polarDegMobile : short ? CAMERA.polarDegShort : CAMERA.polarDeg;
  const targetY = narrow ? CAMERA.targetYMobile : short ? CAMERA.targetYShort : CAMERA.targetY;
  sceneRefs.camera.fov = fov;
  sceneRefs.camera.updateProjectionMatrix();
  sceneRefs.controls.maxDistance = narrow ? CAMERA.maxDistMobile : short ? CAMERA.maxDistShort : CAMERA.maxDist;
  sceneRefs.controls.target.set(0, targetY, 0);
  setCam(dist, polar, camAzimuthForSeat(MY_SEAT));
  sceneRefs.controls.update();
}

export function initScene() {
  const t0 = performance.now();
  const app = networkRefs.ui.app as any;
  // 机位按视口选型: 竖屏手机 / 短屏横屏 / 桌面。目标书只规定默认 20/50,
  // 竖屏要在 390×844 里放下 14 张手牌, 必须单独放宽 FOV 并后撤 (见 layout.ts)。
  const narrow = innerWidth < 768;
  const short = !narrow && innerHeight <= 520;
  viewportCamMode = narrow ? 'mobile' : short ? 'short' : 'desktop';
  const camFov = narrow ? CAMERA.fovMobile : short ? CAMERA.fovShort : CAMERA.fov;
  const camDist = narrow ? CAMERA.distMobile : short ? CAMERA.distShort : CAMERA.dist;
  const camPolar = narrow ? CAMERA.polarDegMobile : short ? CAMERA.polarDegShort : CAMERA.polarDeg;
  const camTargetY = narrow ? CAMERA.targetYMobile : short ? CAMERA.targetYShort : CAMERA.targetY;
  sceneRefs.scene = new THREE.Scene();
  // 背景与环境场景在 buildEnvironment() 中设置 (暖色天幕 + 房间, 不再是纯黑 + 浓雾)
  sceneRefs.camera = new THREE.PerspectiveCamera(camFov, innerWidth / innerHeight, 0.1, 200);
  // 初始机位: 座位即罗盘方位 (0南 1西 2北 3东), 相机摆自家方位正后方正对牌桌 —
  // 我是北 → 一进去视角就在正北方 (方位角 270°)。seatPivot 保持单位旋转 (见下)。
  setCam(camDist, camPolar, camAzimuthForSeat(MY_SEAT));
  const tRenderer = performance.now();
  // 移动端渲染降级 (关闭抗锯齿/限制 pixelRatio, 提升 FPS), 判定统一走 constants.IS_MOBILE
  const isMobile = IS_MOBILE;
  sceneRefs.renderer! = new THREE.WebGLRenderer({
    antialias: !isMobile, // 移动端关闭抗锯齿 (GPU 开销大)
    powerPreference: isMobile ? 'low-power' : 'high-performance',
  });
  sceneRefs.renderer!.setSize(innerWidth, innerHeight);
  // 移动端限制 pixelRatio 为 1 (避免高 DPI 屏幕 GPU 过载), 桌面端允许 2
  sceneRefs.renderer!.setPixelRatio(isMobile ? 1 : Math.min(devicePixelRatio, 2));
  // 实时阴影: 桌面端启用 (PCFSoft 软阴影), 移动端整体关闭。
  // 阴影只在 lights.ts 里给 2 个关键光源 (桌面主光 2048 + 窗光 1024) 开启,
  // 其余灯光不投影, 保证阴影 pass 只多 2 次离屏渲染。
  sceneRefs.renderer!.shadowMap.enabled = !isMobile;
  if (!isMobile) {
    sceneRefs.renderer!.shadowMap.type = THREE.PCFSoftShadowMap;
    // 阴影贴图按需更新: 场景光照与家具静止, 只有牌/骰子在动。所有触发点
    // 收敛在 scene/shadow.ts 的 setShadowDirty() (主循环 dirty / 重建 / 骰子),
    // 这里先算一次首帧阴影。
    sceneRefs.renderer!.shadowMap.autoUpdate = false;
    sceneRefs.renderer!.shadowMap.needsUpdate = true;
  }
  sceneRefs.renderer!.outputColorSpace = THREE.SRGBColorSpace;
  sceneRefs.renderer!.toneMapping = THREE.ACESFilmicToneMapping;
  sceneRefs.renderer!.toneMappingExposure = 1.0;
  app.appendChild(sceneRefs.renderer!.domElement);
  dlog(`[perf] WebGLRenderer init: ${(performance.now() - tRenderer).toFixed(1)}ms${isMobile ? ' (移动端降级)' : ''}`);

  const controls = new OrbitControls(sceneRefs.camera, sceneRefs.renderer!.domElement);
  sceneRefs.controls = controls;
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.minDistance = CAMERA.minDist;
  controls.maxDistance = narrow ? CAMERA.maxDistMobile : short ? CAMERA.maxDistShort : CAMERA.maxDist;
  controls.maxPolarAngle = CAMERA.maxPolar;
  // 极角下限: 往上拖到接近正顶时, 相机会撞 maxDistance 上限产生运动突变 (顿一下),
  // 限在 0.08π 以内留一点头部空间, 避免极端顶点
  controls.minPolarAngle = CAMERA.minPolar;
  controls.target.set(0, camTargetY, 0);
  controls.mouseButtons = {
    LEFT: THREE.MOUSE.ROTATE,
    MIDDLE: THREE.MOUSE.DOLLY,
    RIGHT: null,
  };

  // 监听 controls 交互, 设置 dirty 标记, 主循环仅在交互后 500ms 内调用 update
  controls.addEventListener('start', () => {
    sceneRefs._controlsDirty = true;
    sceneRefs._controlsIdle = 0;
  });
  controls.addEventListener('change', () => {
    sceneRefs._controlsDirty = true;
    sceneRefs._controlsIdle = 0;
  });

  sceneRefs.seatPivot! = new THREE.Group();
  sceneRefs.scene!.add(sceneRefs.seatPivot);

  const tTileFactory = performance.now();
  TileFactory.init();
  dlog(`[perf] TileFactory.init: ${(performance.now() - tTileFactory).toFixed(1)}ms`);

  const tTable = performance.now();
  buildTable();
  dlog(`[perf] buildTable: ${(performance.now() - tTable).toFixed(1)}ms`);

  const tDice = performance.now();
  buildDice();
  dlog(`[perf] buildDice: ${(performance.now() - tDice).toFixed(1)}ms`);

  const tMarks = performance.now();
  buildSeatMarks();
  dlog(`[perf] buildSeatMarks: ${(performance.now() - tMarks).toFixed(1)}ms`);

  const tWalls = performance.now();
  buildWalls();
  dlog(
    `[perf] buildWalls: ${(performance.now() - tWalls).toFixed(1)}ms (${CFG.wall.perSide * CFG.wall.layers * 4} mesh)`
  );

  const tLights = performance.now();
  sceneRefs.lights! = buildLights();
  dlog(`[perf] buildLights: ${(performance.now() - tLights).toFixed(1)}ms`);

  const tEnv = performance.now();
  buildEnvironment();
  dlog(`[perf] buildEnvironment: ${(performance.now() - tEnv).toFixed(1)}ms`);

  // 后期管线: 轻量色调/暗角/颗粒 (EffectComposer 接管 renderer.render)。
  // 构造失败会自动降级为直出, 不会中断初始化; 移动端整体跳过。
  const tFx = performance.now();
  setupRenderPipeline(sceneRefs.renderer!, sceneRefs.scene!, sceneRefs.camera!);
  dlog(`[perf] setupRenderPipeline: ${(performance.now() - tFx).toFixed(1)}ms`);

  // 桌面保持世界罗盘朝向 (北=-z), 不按座位旋转 — 相机初始机位已按座位
  // 摆到自家方位正后方 (camAzimuthForSeat), 手牌/弃牌轨道由 handTrack 的
  // 本地系 + MY_SEAT 解析, 与 pivot 旋转解耦。旋转桌面会让北位玩家的
  // 初始视角斜对牌桌, 与"正北方看牌"矛盾。
  sceneRefs.seatPivot!.rotation.y = 0;

  // Three.js 默认懒编译: 首次 render 时为每个 material 编译 shader + 上传纹理到 GPU,
  // 一次性触发导致首帧 render=232ms。
  // 策略: 在 initScene 阶段 (主循环尚未启动, perf 不计帧) 做一次真正的 render(),
  // 把 shader 编译 + 纹理上传开销移到这里。用户感知为 "loader 多停留 200ms",
  // 而非 "进游戏后卡一下"。compile() 单独不够 — 它不渲染, 纹理不上传。
  const tCompile = performance.now();
  try {
    sceneRefs.renderer!.compile(sceneRefs.scene, sceneRefs.camera);
    // 真正渲染一次到屏幕 (触发纹理上传), 但此时主循环未启动, 不会被 perf 计为慢帧
    sceneRefs.renderer!.render(sceneRefs.scene, sceneRefs.camera);
  } catch (e: any) {
    console.warn('[perf] 预渲染失败 (非致命):', e.message);
  }
  dlog(`[perf] compile + 预渲染 (shader 编译 + 纹理上传): ${(performance.now() - tCompile).toFixed(1)}ms`);

  // 手机旋转/跨断点: 重新套用对应机位 (竖屏大 FOV 后撤 / 短屏压视线)
  window.addEventListener('resize', refreshViewportCamera);

  dlog(`[perf] initScene total: ${(performance.now() - t0).toFixed(1)}ms`);
}

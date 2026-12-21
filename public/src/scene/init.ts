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
import { buildRiverGuides } from './river-guides.ts';
import { buildWalls } from './wall-view.ts';
import { buildLights } from './lights.ts';
import {
  setupEnvironmentAtmosphere,
  setupPlaceholderEnvironmentForWarmup,
  buildEnvironmentGeometry,
} from './environment.ts';
import { setupRenderPipeline, renderPipelineCompileTarget } from './env/fx.ts';
import { resizeRenderPipeline } from './env/fx.ts';
import { CAMERA } from './env/layout.ts';
import { beginLinearCompile, takePendingCompiles } from './warmup-compile.ts';
import { requestRender } from './render-clock.ts';

/** 当前相机视角档位: 竖屏手机 / 短屏横屏 / 桌面 */
type ViewportCamMode = 'mobile' | 'short' | 'desktop';
let viewportCamMode: ViewportCamMode | null = null;

function startEarlyWarmup(): void {
  if (IS_MOBILE) return;
  const renderer = sceneRefs.renderer!;
  const scene = sceneRefs.scene!;
  const camera = sceneRefs.camera!;
  if (!renderer || !scene || !camera) return;
  // PERF-06: 主体材质在桌/牌墙/灯光构建完成后即开始线性口径并行编译，
  // 与环境几何构建/后续批次重叠；warmupScene 统一等待全部批次。
  beginLinearCompile(renderer, scene, camera);
}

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

/**
 * 合并后的 resize 处理 (全局单注册): 先切换机位档位, 再同步相机宽高比 / 渲染器尺寸 /
 * 后期管线分辨率, 最后强制重绘。disposeViewportResize 负责移除该监听。
 */
function handleViewportResize(): void {
  refreshViewportCamera();
  const cam = sceneRefs.camera;
  const renderer = sceneRefs.renderer;
  if (!cam || !renderer) return;
  cam.aspect = innerWidth / innerHeight;
  cam.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  resizeRenderPipeline(innerWidth, innerHeight);
  requestRender();
}

/** 移除 initScene 注册的 resize 监听 (场景销毁/重装配时释放)。 */
export function disposeViewportResize(): void {
  window.removeEventListener('resize', handleViewportResize);
}

export function initScene(opts: { precompile?: boolean } = {}) {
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
    // PERF-06: 桌面实际画面全部经 EffectComposer 的 MSAA HDR RT 渲染再由 OutputPass 输出，
    // 默认帧缓冲的 antialias 只在直出回退路径生效，保留它只会增加上下文/显存开销与启动时间。
    // 抗锯齿统一由后期管线 RT 采样 (4×/2×) 提供；移动端本来关闭。
    antialias: false,
    // PERF-06 对照实测: high-performance 在 headless/RTX5090 上比省略更稳定 (省略时
    // 冷启动 initScene 波动达 ~180ms，3 次中有 1 次逼近 2s)；移动端保持 low-power。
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

  // PERF-06: 气氛/IBL 先就位 (scene.environment 影响 PBR 程序变体)，几何构建后移；
  // 异步启动路径可在灯光就绪后立刻并行编译主体材质，与环境几何构建重叠。
  const tAtmo = performance.now();
  if (opts.precompile === false) {
    // 异步路径先用同 program 口径的占位环境贴图，等主体编译启动后把真实 PMREM 生成
    // 与 GPU 并行编译重叠，再替换成真实环境贴图（首帧渲染前确保已完成）。
    setupPlaceholderEnvironmentForWarmup();
    dlog(`[perf] env/placeholder: ${(performance.now() - tAtmo).toFixed(1)}ms`);
  } else {
    setupEnvironmentAtmosphere();
    dlog(`[perf] env/atmosphere: ${(performance.now() - tAtmo).toFixed(1)}ms`);
  }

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
  buildRiverGuides(); // 第三轮：河界金线 (仅图样)
  dlog(`[perf] buildSeatMarks: ${(performance.now() - tMarks).toFixed(1)}ms`);

  const tWalls = performance.now();
  buildWalls();
  dlog(
    `[perf] buildWalls: ${(performance.now() - tWalls).toFixed(1)}ms (${CFG.wall.perSide * CFG.wall.layers * 4} mesh)`
  );

  const tLights = performance.now();
  sceneRefs.lights! = buildLights();
  dlog(`[perf] buildLights: ${(performance.now() - tLights).toFixed(1)}ms`);

  // PERF-06: 灯光已就绪且环境材质不新增灯光 → 现在就按 HDR/线性口径并行编译主体材质，
  // 与随后的 buildEnvironment 构建重叠；warmupScene 会增量补齐环境新增材质。
  if (opts.precompile === false) {
    startEarlyWarmup();
    // GPU 正在并行编译主体材质期间，同步生成真实 IBL（约 100ms）并替换占位环境贴图；
    // 同为 CubeUV 306 / height 512 → 已排队程序无需重编译。
    const tRealPmrem = performance.now();
    setupEnvironmentAtmosphere();
    dlog(`[perf] env/atmosphere(overlap): ${(performance.now() - tRealPmrem).toFixed(1)}ms`);
  }

  const tEnv = performance.now();
  buildEnvironmentGeometry();
  dlog(`[perf] buildEnvironment(geometry): ${(performance.now() - tEnv).toFixed(1)}ms`);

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

  // PERF-06: 默认保持旧的同步预编译行为（兼容外部调用）；main.ts 启动路径传
  // precompile:false，在首帧绘制后再调用 warmupScene() 做异步并行编译，避免
  // 长同步 compile+render 阻塞首屏与并发编译等待。
  if (opts.precompile !== false) {
    prewarmSceneSync();
  }

  // 手机旋转/跨断点: 单注册合并监听 (机位档位 + 宽高比 + 渲染器/管线尺寸 + 重绘)
  window.addEventListener('resize', handleViewportResize);

  dlog(`[perf] initScene total: ${(performance.now() - t0).toFixed(1)}ms`);
}

/**
 * 同步预编译 + 首次真实渲染（旧路径/显式调用 initScene() 默认值）。
 * compile() 单独不够 — 它不渲染, 纹理不上传；真正 render 一次触发纹理上传。
 */
function prewarmSceneSync(): void {
  const renderer = sceneRefs.renderer!;
  const scene = sceneRefs.scene!;
  const camera = sceneRefs.camera!;
  const tCompile = performance.now();
  try {
    renderer.compile(scene, camera);
    // 真正渲染一次到屏幕 (触发纹理上传), 但此时主循环未启动, 不会被 perf 计为慢帧
    renderer.render(scene, camera);
  } catch (e: any) {
    console.warn('[perf] 预渲染失败 (非致命):', e.message);
  }
  dlog(`[perf] compile + 预渲染 (shader 编译 + 纹理上传): ${(performance.now() - tCompile).toFixed(1)}ms`);
}

/**
 * PERF-06 异步预热: 使用 Three compileAsync (KHR_parallel_shader_compile 可用时
 * 驱动并行编译, 主线程可继续绘制 loader/响应), 就绪后再真实渲染首帧触发纹理上传。
 * 必须在 initScene({precompile:false}) 且页面已完成首绘让出之后调用。
 */
export async function warmupScene(): Promise<void> {
  const earlyPromises = takePendingCompiles();
  const renderer = sceneRefs.renderer!;
  const scene = sceneRefs.scene!;
  const camera = sceneRefs.camera!;
  if (!renderer || !scene || !camera) return;
  const tCompile = performance.now();
  let compileWait = 0;
  // PERF-06 根因: compileAsync 必须在与首个 composer RenderPass 相同的 target 口径下执行，
  // 否则会按默认帧缓冲编译成 outputColorSpace=srgb + ACES 变体，首帧仍重新链接全部 PBR 变体并
  // 在 onFirstUse 的 getProgramInfoLog/getProgramParameter(LINK_STATUS) 串行阻塞数秒。
  // 用后期管线的真实 HDR RT 作为当前 target (非空 → LinearSRGB + NoToneMapping)；结束后异常安全地恢复。
  const prevTarget = renderer.getRenderTarget();
  const compileTarget = renderPipelineCompileTarget();
  let targetSwitched = false;
  if (compileTarget && compileTarget !== prevTarget) {
    renderer.setRenderTarget(compileTarget);
    targetSwitched = true;
  }
  try {
    try {
      if (typeof renderer.compileAsync === 'function') {
        // 主体材质可能在 initScene 末尾已提前编译（与 buildEnvironment 重叠）；这里再做
        // 一次增量 compileAsync 覆盖环境/后置新增材质，并统一等待全部程序 ready。
        const secondPromise = renderer.compileAsync(scene, camera);
        let secondMs = 0;
        const tasks: Promise<unknown>[] = [
          secondPromise.then(() => {
            secondMs = performance.now() - tCompile;
          }),
          ...earlyPromises,
        ];
        await Promise.all(tasks);
        compileWait = performance.now() - tCompile;
        dlog(
          `[perf] warmup wait breakdown: secondCompile@${secondMs.toFixed(1)}ms / earlierBatches=${earlyPromises.length}`
        );
      } else {
        await Promise.all(earlyPromises);
        renderer.compile(scene, camera);
        compileWait = performance.now() - tCompile;
      }
    } catch (e: any) {
      compileWait = performance.now() - tCompile;
      console.warn('[perf] 异步预编译失败, 回退同步预渲染 (非致命):', e && e.message ? e.message : e);
    }
  } finally {
    if (targetSwitched) {
      try {
        renderer.setRenderTarget(prevTarget);
      } catch (e: any) {
        console.warn('[perf] 恢复 render target 失败 (非致命):', e && e.message ? e.message : e);
      }
    }
  }
  const tRender = performance.now();
  try {
    // 程序已就绪 (或回退路径) 后真实渲染一次, 触发纹理上传/剩余状态初始化
    // PERF-06: 预编译完成的程序在 Three onFirstUse 仍会逐个同步 getProgramInfoLog/
    // getShaderInfoLog/LINK_STATUS 诊断 (ANGLE 下 30+ 次调用实测 ~180ms，且首用新程序
    // 仍会等待驱动链接)。预渲染是内部预热、不展示给用户；仅在这唯一一次 render 期间
    // 关闭 shader 错误诊断，结束后无条件恢复，后续运行期新程序/开发调试仍正常校验。
    // (生产 Three 文档也建议发布时关闭 checkShaderErrors；这里只缩短启动关键路径。)
    const prevCheckShaderErrors = renderer.debug.checkShaderErrors;
    renderer.debug.checkShaderErrors = false;
    try {
      renderer.render(scene, camera);
    } finally {
      renderer.debug.checkShaderErrors = prevCheckShaderErrors;
    }
  } catch (e: any) {
    console.warn('[perf] 预渲染失败 (非致命):', e && e.message ? e.message : e);
  }
  const renderMs = performance.now() - tRender;
  dlog(
    `[perf] compile + 预渲染 (异步并行编译 + 首帧上传): ${(performance.now() - tCompile).toFixed(1)}ms (compileAsync ${compileWait.toFixed(1)}ms / 首帧 ${renderMs.toFixed(1)}ms)`
  );
}

// ============================================================
// scene/env/fx.ts — 窗光光池 / 体积光柱 / 桌面光锥 + 轻量后期 (light-fx)
// ------------------------------------------------------------
// 这个文件只做「光的可见形体」与「屏幕空间的最后一道调味」, 不产生任何光照计算:
//   · 光池: 窗下地板上的椭圆柔光贴片 (加色混合, 不写深度) —— 房间的光源方向靠它
//   · 光柱: 从窗洞斜射到地面的半透光柱 (8 束合并 1 draw call)
//   · 光锥: 吊灯到桌面之间的柔和锥体, 让灯下"有光落下来"
// 全部静态几何按材质合并, 运行期只改 material.opacity 做呼吸 (不新建材质、不改 transparent,
// 否则会触发 shader 重编译 → 每帧几毫秒的卡顿)。
//
// 后期管线 (EffectComposer + RenderPass + 自写 ShaderPass + OutputPass):
//   渲染顺序必须是 RenderPass → 调色/暗角/颗粒 → OutputPass
//   原因: three 只有在「渲染到屏幕」时才做色调映射与 sRGB 编码; 渲染到 render target
//   (composer 的中间 buffer) 时输出的是线性 HDR 值。所以自写的调色 pass 必须放在
//   OutputPass 之前、工作在线性空间, 由 OutputPass 统一做 ACES + sRGB。
//   如果把它放到 OutputPass 之后, 颜色会被二次编码, 画面会明显发灰发白。
//
// 降级策略 (优先级最高): 移动端 (IS_MOBILE) 整条管线不启用, buildFx 也直接返回;
// 任何一步构造失败 / 运行期异常都立即回滚到 renderer.render 直出, 绝不破坏现有渲染。
// ------------------------------------------------------------
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Tex } from '../../tex.ts';
import { IS_MOBILE, dlog } from '../../constants.ts';
import { RUG, WINDOW_LIGHT, WINDOWS, wallToWorld } from './layout.ts';

// ------------------------------------------------------------
// 模块级状态 (buildFx 只跑一次, updateFx 每帧只读)
// ------------------------------------------------------------
/** 光池材质 (8 个椭圆合并成 1 个 mesh) */
let _poolMat: THREE.MeshBasicMaterial | null = null;
/** 体积光柱材质 (8 个棱台合并成 1 个 mesh) */
let _shaftMat: THREE.ShaderMaterial | null = null;
/**
 * 呼吸基准不透明度。房间放大到 3.78 m 后, 光柱从 2.26 m 高的窗台落到地面,
 * 路径很长, 同样的亮度在墙上就是一道硬白光 —— 降到 0.14 才像"窗光斜射"。
 */
const BASE = { pool: 0.34, shaft: 0.14 };
let _fxBuilt = false;

/**
 * 光池离地高度: 必须**高于地毯顶面** —— 房间放大后地毯厚 17.5 mm（0.5 单位）,
 * 旧的 (FLOOR_Y + 0.03) 会被毯体整个挡住, 四个方向都看不到窗光了。
 */
const POOL_Y = RUG.y + RUG.thickness + 0.04;

/**
 * 体积光柱 shader: 在线性空间输出加色光, 宽度方向 / 长度方向都做软边。
 * 不用贴图是为了让棱台四壁的 alpha 连续, 侧视时不会出现一条细线。
 */
const ShaftShader = {
  uniforms: {
    uColor: { value: new THREE.Color(WINDOW_LIGHT.color).convertSRGBToLinear() },
    uOpacity: { value: BASE.shaft },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 uColor;
    uniform float uOpacity;
    varying vec2 vUv;
    void main() {
      // u: 宽度方向 (0/1 = 两侧边缘), v: 从窗到地面
      float edge = smoothstep(0.0, 0.32, vUv.x) * smoothstep(1.0, 0.68, vUv.x);
      float along = smoothstep(0.0, 0.1, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
      float a = edge * along * uOpacity;
      gl_FragColor = vec4(uColor * a, a);
    }
  `,
};

/**
 * 构建窗光光效 (窗光光池 + 体积光柱)。
 * 必须在 buildEnvironment 之后、渲染循环之前调用一次。移动端直接返回 (零开销)。
 *
 * ⚠ 早期版本还有一个「吊灯 → 桌面」的加色光锥, 已移除 —— 锥体是实心几何,
 * 会在桌面上扣一个半透明罩子 (Raycaster 第一个命中的就是锥壁), 并把桌面
 * 洗成一片惨白。现在"光落下来"的体积感交给 lights.ts 的 SpotLight + 实时阴影表达。
 */
export function buildFx(env: THREE.Group): void {
  if (IS_MOBILE || _fxBuilt) return;
  _fxBuilt = true;

  const glow = Tex.makeGlow();
  // 光池: 加色 + 不写深度。合并成 1 个 mesh = 1 draw call, 呼吸只改 1 个 opacity。
  _poolMat = new THREE.MeshBasicMaterial({
    map: glow,
    color: WINDOW_LIGHT.color,
    transparent: true,
    opacity: BASE.pool,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  _shaftMat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.clone(ShaftShader.uniforms),
    vertexShader: ShaftShader.vertexShader,
    fragmentShader: ShaftShader.fragmentShader,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    fog: false,
  });

  const poolGeos: THREE.BufferGeometry[] = [];
  const shaftGeos: THREE.BufferGeometry[] = [];

  for (const win of WINDOWS) {
    const f = win.frame;
    // 墙面内法线 (墙面局部 +Z 指向房间内) = (sin ry, 0, cos ry)
    const inwardX = Math.sin(f.ry);
    const inwardZ = Math.cos(f.ry);
    // 沿墙方向 (墙面局部 +X) = (cos ry, 0, -sin ry)
    const alongX = Math.cos(f.ry);
    const alongZ = -Math.sin(f.ry);
    // 光池中心: 窗下沿沿内法线内收 WINDOW_LIGHT.inward
    const basePos = wallToWorld(f, win.localX, 0, 0);
    const px = basePos.x + inwardX * WINDOW_LIGHT.inward;
    const pz = basePos.z + inwardZ * WINDOW_LIGHT.inward;

    // ---- 光池: 椭圆贴片 (长轴沿进深方向, 短轴沿窗宽) ----
    const g = new THREE.CircleGeometry(1, 32);
    g.scale(WINDOW_LIGHT.poolRx, WINDOW_LIGHT.poolRz, 1);
    g.rotateX(-Math.PI / 2); // 平躺到地面 (从 XY 平面 → XZ 平面)
    g.rotateY(f.ry); // 长轴转向房间内侧
    g.translate(px, POOL_Y, pz);
    poolGeos.push(g);

    // ---- 体积光柱: 窗洞四角 → 地面光池四角的棱台 (8 顶点 / 4 侧面) ----
    // 旧版是单张 Plane + setFromUnitVectors 对齐光向, 绕光轴的滚转任意,
    // 侧视时会退化成一条细线。棱台四个侧面同时可见, 任何座位方向都有宽度。
    const halfW = win.w / 2;
    const y0 = win.sillY;
    const y1 = win.sillY + win.h;
    // 起点 (墙面内侧 0.28, 略缩进窗洞, 避免与窗框共面)
    const sBL = wallToWorld(f, win.localX - halfW, y0, 0.28);
    const sTL = wallToWorld(f, win.localX - halfW, y1, 0.28);
    const sTR = wallToWorld(f, win.localX + halfW, y1, 0.28);
    const sBR = wallToWorld(f, win.localX + halfW, y0, 0.28);
    // 终点: 光池中心 ± 沿墙半宽 (窗宽 ×0.7, 总宽 = 窗宽 ×1.4 ≈ 1.3) ± 进深半长
    const ew = win.w * 0.7;
    const ed = WINDOW_LIGHT.poolRz * 0.55;
    const ey = POOL_Y + 0.01;
    const eNL = new THREE.Vector3(px - alongX * ew - inwardX * ed, ey, pz - alongZ * ew - inwardZ * ed);
    const eFL = new THREE.Vector3(px - alongX * ew + inwardX * ed, ey, pz - alongZ * ew + inwardZ * ed);
    const eFR = new THREE.Vector3(px + alongX * ew + inwardX * ed, ey, pz + alongZ * ew + inwardZ * ed);
    const eNR = new THREE.Vector3(px + alongX * ew - inwardX * ed, ey, pz + alongZ * ew - inwardZ * ed);
    const startPts = [sBL, sTL, sTR, sBR];
    const endPts = [eNL, eFL, eFR, eNR];
    const pos: number[] = [];
    const uv: number[] = [];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      const a = startPts[i];
      const b = startPts[j];
      const c = endPts[j];
      const d = endPts[i];
      // 两个三角面, 每条边独立的 UV (u: 0→1, v: 0→1)
      pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      pos.push(a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z);
      uv.push(0, 0, 1, 0, 1, 1);
      uv.push(0, 0, 1, 1, 0, 1);
    }
    const shaft = new THREE.BufferGeometry();
    shaft.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    shaft.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    shaftGeos.push(shaft);
  }

  // 8 个椭圆光池合并成 1 个 mesh (1 draw call), 呼吸时只改 1 个 opacity
  const poolMerged = poolGeos.length ? mergeGeometries(poolGeos) : null;
  for (const g of poolGeos) g.dispose();
  if (poolMerged) {
    const poolMesh = new THREE.Mesh(poolMerged, _poolMat);
    poolMesh.name = 'fx-window-pools';
    poolMesh.renderOrder = 2;
    env.add(poolMesh);
  }

  const shaftMesh = shaftGeos.length ? mergeGeometries(shaftGeos) : null;
  for (const g of shaftGeos) g.dispose();
  if (shaftMesh) {
    const m = new THREE.Mesh(shaftMesh, _shaftMat);
    m.name = 'fx-window-shafts';
    m.renderOrder = 3;
    env.add(m);
  }

  // 只保留窗光光池与体积光柱: 它们落在地板上, 不遮挡桌面
  dlog(`[fx] 窗光光池 ${poolGeos.length} 处 / 体积光柱 ${WINDOWS.length} 束`);
}

/**
 * 每帧光效呼吸。只改已有 material.opacity / uniform, 绝不新建材质、
 * 不改 transparent/needsUpdate —— 那些会触发 shader 重编译。
 *
 * @param t **绝对时间** (秒, 来自主循环的 elapsed), 不是帧间隔。
 *   早期版本 main.ts 传的是 elapsed, 函数内部又做 `_fxTime += dt` 累加, 于是
 *   `_fxTime ≈ t²/2`, 正弦频率随挂机时间线性增大: 挂机 20 分钟后窗光已经变成
 *   100+ Hz 的频闪 (用户看到的"窗光一直在闪")。改成直接吃绝对时间后频率恒定。
 *
 * 幅度也压到 ±0.006~0.008: 静止画面里能感到"烛火在动", 但不会觉得在闪。
 */
export function updateFx(t: number): void {
  if (!_fxBuilt) return;
  if (_poolMat) _poolMat.opacity = BASE.pool + Math.sin(t * 0.7) * 0.008 + Math.sin(t * 1.9) * 0.004;
  if (_shaftMat) _shaftMat.uniforms.uOpacity.value = BASE.shaft + Math.sin(t * 0.9 + 1.3) * 0.006;
}

// ------------------------------------------------------------
// 后期处理管线
// ------------------------------------------------------------
let _composer: EffectComposer | null = null;
let _gradePass: ShaderPass | null = null;
/** 管线绑定的 renderer (resize 时据此重算当前 DPR, 不沿用构造时的旧值) */
let _renderer: THREE.WebGLRenderer | null = null;
/**
 * 后期管线的像素比上限 (MOD-03/MO-03 修复)。EffectComposer 需要 2 张全屏 RT + 3 个 pass,
 * 旧值 1.5 让 DPR2/1400×900 的内部 RT 变成 2100×1350 (HDR HalfFloat + 4×MSAA)。
 * 现在内部渲染像素比封顶 1.0: 画布仍按 renderer 的 min(devicePixelRatio,2) 输出高分辨率,
 * 但 HDR 中间缓冲最多是 CSS 像素尺寸 (DPR2/1400×900 → 1400×900, 像素 −56%)。
 * 配合 DPR≥1.5 时 MSAA 4×→2×, DPR2 下 RT 采样色/深度占用约为旧值的 2/9 (≤50%)。
 */
const MAX_PIPELINE_PIXEL_RATIO = 1.0;
let _pipelinePixelRatio = 1;
/** 当前 HDR RT 的 MSAA 采样数 (0 表示未启用/不支持) */
let _pipelineSamples = 0;
/** 是否真的启用了后期 (移动端 / 构造失败 / 运行期异常回滚 都为 false) */
let _pipelineOn = false;
/** 重入保护: composer 内部的 RenderPass 也会调 renderer.render, 必须直出 */
let _inPipeline = false;
/** 原始 renderer.render (回滚用) */
let _rawRender: ((scene: THREE.Object3D, camera: THREE.Camera) => void) | null = null;
let _lastFrameMs = 0;

/** 自写调色 shader: 线性空间内做 暖/冷分离 + 暗角 + 胶片颗粒 (极轻, 单 pass) */
const GradeShader = {
  name: 'QueJuGradeShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uVignette: { value: 0.42 },
    // 胶片颗粒强度: 只做"打散色带"的静态抖动。**不要随时间变化** —— 每帧换噪声
    // 在暗部就是"电视雪花", 高对比交界处看着像在闪, 属于负收益。
    uGrain: { value: 0.009 },
    uResolution: { value: new THREE.Vector2(1, 1) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uVignette;
    uniform float uGrain;
    uniform vec2 uResolution;
    varying vec2 vUv;

    // 便宜的 hash 噪声 (静态颗粒), 不依赖任何贴图
    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      // 色调分离: 暗部往青蓝推一点, 亮部往暖橙推一点 —— 中式厅堂的"暖灯 + 冷窗光"
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      vec3 shadowTint = vec3(0.97, 1.0, 1.05);
      vec3 highTint   = vec3(1.05, 1.0, 0.95);
      c *= mix(shadowTint, highTint, smoothstep(0.05, 0.75, l));

      // 暗角: 让视线自然收在牌桌上 (角落压掉约 40%)
      vec2 d = vUv - 0.5;
      float vig = 1.0 - uVignette * smoothstep(0.2, 0.85, dot(d, d) * 1.9);
      c *= vig;

      // 静态颗粒: 只跟像素坐标有关, 画面不动时纹理完全不动 (消除"雪花闪烁")
      float g = hash(vUv * uResolution) - 0.5;
      c += g * uGrain;

      gl_FragColor = vec4(max(c, vec3(0.0)), 1.0);
    }
  `,
};

/**
 * 接线后期管线。由 init.ts 在 renderer / scene / camera 就绪后调用一次。
 *
 * 实现方式: 接管 renderer.render —— 主循环 (main.ts) 每帧调用的
 * `renderer.render(scene, camera)` 会自动走 composer, 因此 **main.ts 无需改动**。
 * composer 内部的 RenderPass 用保存下来的原始 render 直出 (重入保护)。
 * 任何异常都回滚到原始 render 并把 _pipelineOn 置 false。
 */
export function setupRenderPipeline(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void {
  if (IS_MOBILE || _pipelineOn) return;
  try {
    _renderer = renderer;
    const size = renderer.getSize(new THREE.Vector2());
    // 抗锯齿: EffectComposer 自带的 RenderTarget 不开 MSAA —— 一旦接管 renderer.render,
    // WebGLRenderer 构造参数里的 antialias 就完全失效 (它只作用于画布默认帧缓冲)。
    // 后果是所有斜边 / 高对比交界退化成 1px 锯齿, 相机一动就"爬行闪烁" (墙裙亮面
    // 与深色桌沿、枨条的交界处最明显)。这里显式给 composer 一个 4x MSAA 的 HDR 目标,
    // 采样数跟随设备上限; WebGL1 上 maxSamples 为 0, 自动退化为原来的行为。
    const maxSamples = (renderer.capabilities as { maxSamples?: number }).maxSamples ?? 4;
    // MSAA 随 DPR 自适应: 高 DPR 画布本身的超采样已足够抗锯齿, 4×→2× 省一半 MSAA 缓冲;
    // DPR1 维持 4×, 不改变既有桌面观感。
    const rendererRatio = renderer.getPixelRatio();
    const samples = Math.min(rendererRatio >= 1.5 ? 2 : 4, maxSamples);
    _pipelineSamples = samples;
    const hdrTarget = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      samples,
    });
    _composer = new EffectComposer(renderer, hdrTarget);
    _composer.setSize(size.x, size.y);
    _pipelinePixelRatio = Math.min(renderer.getPixelRatio(), MAX_PIPELINE_PIXEL_RATIO);
    _composer.setPixelRatio(_pipelinePixelRatio);
    _composer.addPass(new RenderPass(scene, camera));

    _gradePass = new ShaderPass(GradeShader);
    _gradePass.uniforms.uResolution.value.set(size.x, size.y);
    _composer.addPass(_gradePass);

    // 必须在最后: 色调映射 (ACES, 取自 renderer.toneMapping) + sRGB 编码
    _composer.addPass(new OutputPass());

    // 保存原始 render 并接管
    const raw = renderer.render.bind(renderer);
    _rawRender = raw as (s: THREE.Object3D, c: THREE.Camera) => void;
    renderer.render = function patchedRender(s: THREE.Object3D, c: THREE.Camera) {
      if (_inPipeline || !_composer) {
        raw(s, c);
        return;
      }
      _inPipeline = true;
      try {
        const now = performance.now();
        const dt = _lastFrameMs ? Math.min((now - _lastFrameMs) / 1000, 0.1) : 1 / 60;
        _lastFrameMs = now;
        _composer.render(dt);
      } catch (e: any) {
        // 运行期异常: 一次性回滚, 之后永远直出, 不反复刷错误日志
        console.warn('[fx] 后期渲染失败, 回滚到直出:', e?.message ?? e);
        _pipelineOn = false;
        _composer = null;
        if (_rawRender) renderer.render = _rawRender as typeof renderer.render;
        raw(s, c);
      } finally {
        _inPipeline = false;
      }
    } as typeof renderer.render;

    _pipelineOn = true;
    dlog('[fx] 后期管线启用: RenderPass + Grade(vignette/grade/grain) + OutputPass');
  } catch (e: any) {
    console.warn('[fx] 后期管线构造失败, 降级为直出:', e?.message ?? e);
    _pipelineOn = false;
    _composer = null;
    _gradePass = null;
  }
}

/** 窗口尺寸变化时同步 composer 与 shader 分辨率 (init.ts 的 resize 里调用) */
export function resizeRenderPipeline(w: number, h: number): void {
  if (!_pipelineOn || !_composer) return;
  // 像素比在 resize 路径按当前 renderer 重算: 窗口跨到不同 DPI 显示器时,
  // EffectComposer 不会自己重新取 renderer 的 pixelRatio, 沿用构造期旧值会导致 RT 分辨率错配。
  _pipelinePixelRatio = _renderer ? Math.min(_renderer.getPixelRatio(), MAX_PIPELINE_PIXEL_RATIO) : _pipelinePixelRatio;
  _composer.setPixelRatio(_pipelinePixelRatio);
  _composer.setSize(w, h);
  if (_gradePass) _gradePass.uniforms.uResolution.value.set(w, h);
}

/** 后期管线实际使用的像素比 (调试/验收用; 未启用时返回 0) */
export function renderPipelinePixelRatio(): number {
  return _pipelineOn ? _pipelinePixelRatio : 0;
}

/**
 * 释放后期管线资源 (场景销毁/重装配用): 还原被接管的 renderer.render,
 * 释放 composer 内部 HDR RT 与调色 pass 材质, 清空模块级状态。
 */
export function disposeRenderPipeline(): void {
  if (_renderer && _rawRender) {
    _renderer.render = _rawRender as typeof _renderer.render;
  }
  if (_gradePass) {
    const mat = _gradePass.material as THREE.Material | null;
    if (mat) mat.dispose();
    _gradePass = null;
  }
  if (_composer) {
    try {
      if (typeof _composer.dispose === 'function') {
        _composer.dispose();
      } else {
        _composer.readBuffer?.dispose();
        _composer.writeBuffer?.dispose();
      }
    } catch {
      /* 释放期忽略, 避免阻断后续清理 */
    }
    _composer = null;
  }
  _renderer = null;
  _rawRender = null;
  _pipelineOn = false;
  _pipelineSamples = 0;
  _pipelinePixelRatio = 1;
  _lastFrameMs = 0;
}

/**
 * PERF-06: 后期管线当前绑定的 HDR 渲染目标 (供 warmupScene 在相同色彩空间/色调映射口径下预编译)。
 * RenderPass 总是把场景画进非空 render target → 程序变体为 LinearSRGB + NoToneMapping；
 * 若在默认帧缓冲 (null target) 下调用 renderer.compileAsync，会误编译成 sRGB + ACES 变体，
 * 导致首个 composer render 全部重新链接并同步阻塞数秒。仅返回真实目标，不创建新 GL 资源。
 */
export function renderPipelineCompileTarget(): THREE.WebGLRenderTarget | null {
  return _pipelineOn && _composer ? _composer.renderTarget1 : null;
}

/** 后期是否启用 (移动端恒为 false; 供 perf / 调试面板查询) */
export function renderPipelineEnabled(): boolean {
  return _pipelineOn;
}

/**
 * 只读指标 (MOD-03 验收/探针用): 后期管线实际像素比、内部 RT 尺寸与 MSAA 采样数。
 * 未启用 (移动端/构造失败/已回滚) 时返回 null。
 */
export function renderPipelineInfo(): {
  enabled: boolean;
  pixelRatio: number;
  samples: number;
  rtWidth: number;
  rtHeight: number;
  passes: number;
} | null {
  if (!_pipelineOn || !_composer) return null;
  const rt = _composer.readBuffer;
  return {
    enabled: true,
    pixelRatio: _pipelinePixelRatio,
    samples: _pipelineSamples,
    rtWidth: rt ? rt.width : 0,
    rtHeight: rt ? rt.height : 0,
    passes: _composer.passes.length,
  };
}

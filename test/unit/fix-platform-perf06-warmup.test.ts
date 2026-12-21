// ============================================================
// test/fix-platform-perf06-warmup.test.ts — PERF-06 首帧阻塞二次攻坚回归护栏
// ------------------------------------------------------------
// 根因 (2026-12-20 实测): compileAsync 在默认帧缓冲 (target=null) 下按
// srgb + ACES 编译场景材质，而 EffectComposer 的 RenderPass 在 HalfFloat HDR RT
// (非空 target → LinearSRGB + NoToneMapping) 下渲染，导致首帧重新链接 ~25 个
// STANDARD 变体并同步等待 getProgramInfoLog/LINK_STATUS，累计阻塞 ~3.7–3.9s。
// 本测试锁定已实现且经在本机前后对照的修复契约:
//   1. fx 暴露 composer 的真实 HDR RT 作为 compile target；warmup 在 compileAsync
//      前绑定、finally 异常安全恢复，首帧内层 render 也在恢复后的默认 target 状态执行；
//   2. 主体材质提前在 HDR/线性口径下排队 (warmup-compile.ts)，与真实 PMREM/环境几何
//      重叠；占位环境贴图必须有与真实 PMREM 相同的 CubeUV mapping/image.height 与
//      scene.fog，防止所有材质因 cacheKey 不同而重新编译；
//   3. PMREM 生成与 warmup 预渲染仅内部预热阶段临时关闭 shader 错误诊断，结束
//      (含异常) 必须恢复；默认 initScene() 同步预编译/兼容入口保留；
//   4. 冗余的默认帧缓冲 antialias 关闭（实际画面走 composer MSAA RT）；
//   5. render 的 PERF-08 门控 / rAF 节拍 / 4 个 dbg 暴露 / warmupDone 不回归。
// 真实冷启动数据见 scripts/archive/fix-platform-cold-start.mjs (after-a12 3 次) 与
// test-results/platform-gates/p1-evidence/cold-start-after-*.json。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('fix-platform/PERF-06 root-cause guard: warmup 在 composer HDR RT 口径下 compileAsync 并 finally 恢复', () => {
  const fx = read('public/src/scene/env/fx.ts');
  assert.match(fx, /export function renderPipelineCompileTarget\(\): THREE\.WebGLRenderTarget \| null/);
  assert.ok(fx.includes('return _pipelineOn && _composer ? _composer.renderTarget1 : null;'));
  const init = read('public/src/scene/init.ts');
  assert.match(init, /import \{ setupRenderPipeline, renderPipelineCompileTarget \} from '\.\/env\/fx\.ts';/);
  const warm = init.slice(init.indexOf('export async function warmupScene'));
  const pTarget = warm.indexOf('const compileTarget = renderPipelineCompileTarget();');
  const pSet = warm.indexOf('renderer.setRenderTarget(compileTarget);');
  const pAsync = warm.indexOf('renderer.compileAsync(scene, camera)');
  const pRestore = warm.indexOf('renderer.setRenderTarget(prevTarget);', pAsync);
  assert.ok(pTarget >= 0 && pSet > pTarget, 'warmup 需取管线 HDR RT 并绑定');
  assert.ok(pAsync > pSet, 'compileAsync 必须在非空 HDR target 下调用');
  assert.ok(pRestore > pAsync, '等待完成后需恢复原 render target');
  assert.ok(warm.includes('finally {'), '恢复逻辑必须在 finally 中保证异常安全');
  assert.match(init, /beginLinearCompile\(renderer, scene, camera\)/, '主体批次通过线性口径队列提前启动');
});

test('fix-platform/PERF-06 overlap guard: 占位环境贴图映射/高度与 PMREM 一致且提前设雾', () => {
  const env = read('public/src/scene/environment.ts');
  assert.ok(env.includes('const PMREM_SIZE = 128;'), 'PMREM 输出尺寸固定且与占位高度共用');
  assert.ok(env.includes('mapping = THREE.CubeUVReflectionMapping'), '占位环境贴图必须用 CubeUV mapping');
  assert.ok(env.includes('height: PMREM_SIZE * 4'), '占位 image.height 必须等于真实 PMREM 输出高度');
  assert.ok(env.includes('pmrem.fromScene(new RoomEnvironment(), 0.04, 0.1, 100, { size: PMREM_SIZE })'));
  assert.ok(env.includes('scene.fog = new THREE.Fog(FOG.color, FOG.near, FOG.far);'), '占位阶段必须提前设置相同雾参数');
  const init = read('public/src/scene/init.ts');
  const boot = init.slice(init.indexOf('export function initScene'));
  const pPlaceholder = boot.indexOf('setupPlaceholderEnvironmentForWarmup();');
  const pTable = boot.indexOf('buildTable();');
  const pEarly = boot.indexOf('startEarlyWarmup();');
  const pReal = boot.indexOf('setupEnvironmentAtmosphere();', pEarly);
  const pGeometry = boot.indexOf('buildEnvironmentGeometry();');
  const pFx = boot.indexOf('setupRenderPipeline(sceneRefs.renderer!');
  assert.ok(pPlaceholder >= 0 && pTable > pPlaceholder, '异步路径先占位环境贴图再构建牌桌');
  assert.ok(pEarly > pTable, '主体构建后尽早启动并行编译');
  assert.ok(pReal > pEarly, '真实 PMREM 在早期编译启动后重叠生成');
  assert.ok(pGeometry > pReal, '环境几何在真实环境贴图就位后构建');
  assert.ok(pFx > pGeometry, '后期管线接管 renderer.render 必须在 PMREM/环境几何之后');
  assert.ok(boot.indexOf('prewarmSceneSync();') > pFx, '默认同步预编译兼容路径保留');
});

test('fix-platform/PERF-06 safety guard: 内部预热临时关诊断后恢复，antialias 交 composer MSAA', () => {
  const init = read('public/src/scene/init.ts');
  assert.ok(init.includes('antialias: false,'));
  assert.ok(init.includes('powerPreference: isMobile'), '保留桌面 high-performance GPU 选择以免默认适配器抖动');
  const warm = init.slice(init.indexOf('export async function warmupScene'));
  assert.ok(warm.includes('const prevCheckShaderErrors = renderer.debug.checkShaderErrors;'));
  assert.ok(warm.includes('renderer.debug.checkShaderErrors = false;'));
  assert.ok(warm.includes('renderer.debug.checkShaderErrors = prevCheckShaderErrors;'));
  assert.ok(
    warm.indexOf('renderer.debug.checkShaderErrors = prevCheckShaderErrors;') >
      warm.indexOf('renderer.render(scene, camera);'),
    '预渲染后必须恢复诊断开关'
  );
  const env = read('public/src/scene/environment.ts');
  assert.ok(env.includes('const prevCheckShaderErrors = renderer.debug.checkShaderErrors;'));
  assert.ok(env.includes('renderer.debug.checkShaderErrors = prevCheckShaderErrors;'), 'PMREM 生成后必须恢复诊断开关');
});

test('fix-platform/PERF-06 compatibility guard: PERF-08 门控/dbg 钩子/warmupDone 不回归', () => {
  const main = read('public/src/main.ts');
  assert.ok(main.includes('(sceneRefs as any)._warmupDone = false;'));
  assert.ok(main.includes('(sceneRefs as any)._warmupDone = true;'));
  assert.ok(main.includes('await warmupScene();'));
  assert.ok(main.includes('if (isSingleMode) {'));
  assert.ok(main.includes('requestAnimationFrame(tick);'));
  for (const k of [
    '__sceneRefs',
    '__pipelineInfo',
    '__resetBoard',
    '__forceResetAnim',
    '__updateOverhead',
    '__renderStats',
    '__handState',
    '__gameState',
  ]) {
    assert.ok(main.includes(`(window as any).${k} =`), `缺少 dbg 暴露 ${k}`);
  }
  assert.ok(main.includes('const forced = consumeRenderRequest();'));
  assert.ok(main.includes('const reason = decideRender({'));
  assert.match(main, /const IDLE_RENDER_INTERVAL_MS = 50;/);
});

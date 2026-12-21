// ============================================================
// test/fix-platform-boot-order.test.ts — PERF-06 启动顺序回归护栏
// ------------------------------------------------------------
// 锁定已实测的启动调度合同:
//   - main.ts 先让出首绘 (rAF → setTimeout(0) → boot3d) 再做 3D 场景构建;
//   - initScene({ precompile: false }) 后 await warmupScene() 再启动主循环/连接;
//   - render 的 4 个 ?dbg=1 调试句柄与 renderPipelineInfo 全部保留;
//   - scene/init.ts 保留默认同步预编译兼容路径, warmupScene 使用 compileAsync 后首帧 render。
// 真实 FCP/DCL/长任务前后数据见 scripts/archive/fix-platform-cold-start.mjs 产物。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('fix-platform/PERF-06: main.ts 首绘让出后启动 3D, warmupScene 完成后才启动主循环与连接', () => {
  const main = read('public/src/main.ts');
  const bootStart = main.indexOf('const boot3d = async () =>');
  assert.ok(bootStart > 0, '缺少 boot3d 启动函数');
  const boot = main.slice(bootStart);
  const pInit = boot.indexOf('initScene({ precompile: false })');
  const pWarm = boot.indexOf('await warmupScene()');
  const pTick = boot.indexOf('requestAnimationFrame(tick)');
  const pConnect = boot.indexOf('connect();');
  assert.ok(pInit >= 0, '必须调用 initScene({ precompile: false })');
  assert.ok(pWarm > pInit, 'initScene 后必须 await warmupScene()');
  assert.ok(pTick > pWarm, '主循环必须在预热完成后启动');
  assert.ok(pConnect > pWarm, '连接/单机启动必须在预热完成后');
  assert.match(main, /import\s*\{\s*warmupScene\s*\}\s*from\s+['"]\.\/scene\/init\.ts['"]/);
  // 首绘让出: rAF 回调内再 setTimeout(0) 才调用 boot3d
  assert.match(main, /requestAnimationFrame\(\(\) => \{\s*setTimeout\(\(\) => \{\s*void boot3d\(\)/);
});

test('fix-platform/PERF-06: main.ts 保留 4 个 ?dbg=1 调试暴露与 renderPipelineInfo', () => {
  const main = read('public/src/main.ts');
  for (const needle of [
    '(window as any).__sceneRefs = sceneRefs;',
    '(window as any).__pipelineInfo = renderPipelineInfo;',
    '(window as any).__resetBoard = board.resetBoard;',
    '(window as any).__forceResetAnim = board.forceCompleteResetAnim;',
    '(window as any).__updateOverhead = updateOverheadFade;',
    '(window as any).__handState = handState;',
    '(window as any).__gameState = gameState;',
  ]) {
    assert.ok(main.includes(needle), `调试暴露丢失: ${needle}`);
  }
  const bootStart = main.indexOf('const boot3d = async () =>');
  const initPos = main.indexOf('initScene({ precompile: false })', bootStart);
  const dbgPos = main.indexOf('if (DBG) {', bootStart);
  const bindPos = main.indexOf('bindButtons();', bootStart);
  assert.ok(initPos > 0 && dbgPos > initPos, '调试暴露必须在 initScene 之后');
  assert.ok(bindPos > dbgPos, '调试暴露不得晚于后续 UI 绑定之外的破坏性移动');
});

test('fix-platform/PERF-06: scene/init.ts 默认保留同步预编译, warmupScene 先 compileAsync 再 render', () => {
  const src = read('public/src/scene/init.ts');
  assert.match(src, /export function initScene\(opts:\s*\{\s*precompile\?:\s*boolean\s*\}\s*=\s*\{\}\)/);
  assert.ok(src.includes('if (opts.precompile !== false) {'), '默认需保留同步预编译兼容路径');
  assert.ok(src.includes('prewarmSceneSync();'), '默认同步预编译函数需保留');
  assert.match(src, /export async function warmupScene\(\): Promise<void>/);
  const warm = src.slice(src.indexOf('export async function warmupScene'));
  const pAsync = warm.indexOf('renderer.compileAsync(scene, camera)');
  const pAwait = warm.indexOf('await Promise.all(tasks)');
  const pRender = warm.indexOf('renderer.render(scene, camera)');
  assert.ok(pAsync >= 0, 'warmupScene 应使用 compileAsync');
  assert.ok(pAwait > pAsync, 'warmupScene 必须等待全部早/晚编译批次就绪');
  assert.ok(pRender > pAwait, '首帧 render 必须在编译就绪后进行');
  assert.ok(warm.includes('compileAsync'), '日志/回退需保持 compileAsync 语义');
});

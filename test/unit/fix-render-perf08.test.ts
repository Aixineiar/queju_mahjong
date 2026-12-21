// ============================================================
// test/fix-render-perf08.test.ts — PERF-08 按需/空闲降帧渲染回归 (task-17)
// ------------------------------------------------------------
// 纯逻辑: render-clock 的 decideRender 优先级/边界与 requestRender 幂等置位消费。
// 静态契约: main.ts 保留 platform PERF-06 启动调度 (rAF→setTimeout、boot3d、warmupScene、
// _warmupDone、?dbg=1 调试暴露) 与新的渲染门控条件 (活跃全速/空闲 20fps/强制位)。
// 运行时 render 次数/活跃期不漏帧证据由 test/fix-render-perf08-probe.mjs 与
// docs/fix-2026-12-20-round1/evidence/render/p1-perf08/ 提供。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decideRender,
  requestRender,
  consumeRenderRequest,
  renderRequestCount,
} from '../../public/src/scene/render-clock.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const mainSrc = fs.readFileSync(path.join(ROOT, 'public', 'src', 'main.ts'), 'utf8');
const initSrc = fs.readFileSync(path.join(ROOT, 'public', 'src', 'scene', 'init.ts'), 'utf8');

test('PERF-08 decideRender: forced > active > idle 节流 > skip (边界含 == interval)', () => {
  const base = { forced: false, active: false, sinceLastRenderMs: 0, intervalMs: 50 };
  assert.equal(decideRender({ ...base, forced: true }), 'forced');
  assert.equal(decideRender({ ...base, forced: true, active: true }), 'forced');
  assert.equal(decideRender({ ...base, active: true, sinceLastRenderMs: 1 }), 'active', '活跃期即使刚渲染过也每帧渲染');
  assert.equal(decideRender({ ...base, active: true, sinceLastRenderMs: 49 }), 'active');
  assert.equal(decideRender({ ...base, sinceLastRenderMs: 0 }), 'skip');
  assert.equal(decideRender({ ...base, sinceLastRenderMs: 49.9 }), 'skip');
  assert.equal(decideRender({ ...base, sinceLastRenderMs: 50 }), 'idle', '达到空闲间隔即渲染 (>=)');
  assert.equal(decideRender({ ...base, sinceLastRenderMs: 100 }), 'idle');
  assert.equal(decideRender({ ...base, sinceLastRenderMs: 999, forced: true }), 'forced');
});

test('PERF-08 requestRender: 幂等置位/一次消费/计数单调 (多次请求合并为一次强制帧)', () => {
  // 先清掉其他测试/模块可能留下的请求
  while (consumeRenderRequest()) {
    /* drain */
  }
  const c0 = renderRequestCount();
  assert.equal(consumeRenderRequest(), false, '无请求时消费返回 false');
  requestRender();
  requestRender();
  requestRender();
  assert.ok(renderRequestCount() >= c0 + 3, '每次调用累计计数');
  assert.equal(consumeRenderRequest(), true, '首次消费拿到请求');
  assert.equal(consumeRenderRequest(), false, '同一批请求只消费一次');
  requestRender();
  assert.equal(consumeRenderRequest(), true, '再次请求可再次消费');
});

test('PERF-08 main.ts: 空闲 20fps 门控 + 活跃源齐全 + 不在门控外无条件渲染', () => {
  assert.match(mainSrc, /const IDLE_RENDER_INTERVAL_MS = 50;/);
  assert.match(mainSrc, /const INPUT_ACTIVE_MS = 450;/);
  // 对 prettier 换行不敏感 (Q-11): 只约束调用实参语义
  assert.match(
    mainSrc,
    /decideRender\(\{\s*forced,\s*active,\s*sinceLastRenderMs:\s*now - _lastRenderAt,\s*intervalMs:\s*IDLE_RENDER_INTERVAL_MS,?\s*\}\)/
  );
  // 不再是无条件 section('render'); sceneRefs.renderer!.render(...) 的旧 tick
  assert.ok(
    !mainSrc.includes(
      "section('render');\n  sceneRefs.renderer!.render(sceneRefs.scene as any, sceneRefs.camera as any);"
    ),
    '旧无条件渲染已移除'
  );
  const gated = mainSrc.slice(
    mainSrc.indexOf('const active ='),
    mainSrc.indexOf('frameEnd();', mainSrc.indexOf('const active ='))
  );
  for (const token of [
    'animsAtStart > 0',
    'interactionState.animations.length > 0',
    'tasksAtStart > 0',
    'scheduledTaskCount() > 0',
    'sceneRefs._diceActive',
    'gameState.boardAnimEndTime > 0',
    'bodiesMoved',
    'shadowDirty',
    'controlsUpdating',
    'inputActive',
  ]) {
    assert.ok(gated.includes(token), `活跃条件应包含 ${token}`);
  }
  assert.ok(gated.includes("if (reason !== 'skip')"), 'renderer.render 必须在门控内');
  // 输入活跃窗覆盖指针/滚轮/键盘/触控
  for (const ev of [
    "'pointerdown'",
    "'pointermove'",
    "'pointerup'",
    "'pointercancel'",
    "'wheel'",
    "'keydown'",
    "'keyup'",
    "'touchstart'",
    "'touchmove'",
    "'touchend'",
  ]) {
    // 对 prettier 多行数组不敏感 (Q-11)
    const start = mainSrc.indexOf('for (const ev of [');
    const block = start >= 0 ? mainSrc.slice(start, mainSrc.indexOf(']) {', start)) : '';
    assert.ok(block.includes(ev), `输入监听数组应包含 ${ev}`);
  }
  // resize / visibility 恢复 必须强制渲染
  // resize 监听已合并到 init.ts 单注册 (handleViewportResize): 机位 + 宽高比 + 渲染器/管线 + 重绘
  const resizeIdx = initSrc.indexOf("window.addEventListener('resize'");
  assert.ok(resizeIdx > 0, 'resize 监听存在');
  const handlerIdx = initSrc.indexOf('function handleViewportResize()');
  assert.ok(handlerIdx > 0, 'resize 处理函数存在');
  const handlerBlock = initSrc.slice(handlerIdx, handlerIdx + 800);
  assert.ok(handlerBlock.includes('resizeRenderPipeline(innerWidth, innerHeight);'), 'resize 仍同步 composer');
  assert.ok(handlerBlock.includes('requestRender();'), 'resize 后 requestRender');
  assert.ok(initSrc.includes('disposeViewportResize'), 'resize 监听提供清理函数');
  const visIdx = mainSrc.indexOf("document.addEventListener('visibilitychange'");
  assert.ok(visIdx > 0, 'visibilitychange 监听存在');
  const visBlock = mainSrc.slice(visIdx, visIdx + 2400);
  assert.ok(visBlock.includes('requestRender();'), 'visibility 恢复后 requestRender');
  // 异步可见变化钩子: board/ scene/wall-ops 至少含 requestRender 调用或 import
  for (const rel of [
    'public/src/board.ts',
    'public/src/wall-ops.ts',
    'public/src/scene/marks.ts',
    'public/src/scene/shared.ts',
  ]) {
    const s = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(s.includes('render-clock.ts') && s.includes('requestRender('), `${rel} 应接入 requestRender`);
  }
});

test('PERF-08 main.ts: 保留 platform PERF-06 启动调度/warmupDone/调试暴露 (不倒退)', () => {
  assert.ok(mainSrc.includes('import { warmupScene } from'), 'warmupScene import');
  assert.ok(mainSrc.includes('const boot3d = async () => {'), 'boot3d');
  assert.ok(mainSrc.includes('initScene({ precompile: false });'), '延后预编译 initScene');
  assert.ok(mainSrc.includes('(sceneRefs as any)._warmupDone = false;'));
  assert.ok(mainSrc.includes('await warmupScene();'));
  assert.ok(mainSrc.includes('(sceneRefs as any)._warmupDone = true;'));
  assert.ok(mainSrc.includes('void boot3d().catch((err) => {'), '异常捕获入口保留');
  assert.ok(mainSrc.includes("console.error('[boot] 3D 初始化失败:', err);"));
  // rAF → setTimeout 的让步顺序仍在 main() 末尾
  const tail = mainSrc.slice(mainSrc.indexOf('requestAnimationFrame(() => {'));
  assert.ok(
    tail.includes('setTimeout(() => {') && tail.includes('void boot3d().catch'),
    'rAF→setTimeout→boot3d 顺序保留'
  );
  // 4 个 ?dbg=1 调试暴露 + renderPipelineInfo + 新 __renderStats
  for (const token of [
    '__pipelineInfo = renderPipelineInfo',
    '__resetBoard = board.resetBoard',
    '__forceResetAnim = board.forceCompleteResetAnim',
    '__updateOverhead = updateOverheadFade',
    '__renderStats = renderLoopStats',
  ]) {
    assert.ok(mainSrc.includes(token), `调试暴露保留: ${token}`);
  }
  assert.ok(mainSrc.includes('if (DBG) {'), '调试暴露仍仅在 DBG 下');
});

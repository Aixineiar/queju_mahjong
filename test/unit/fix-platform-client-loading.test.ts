// ============================================================
// test/fix-platform-client-loading.test.ts — PERF-03 单机引擎按需加载回归护栏
// ------------------------------------------------------------
// 真实浏览器网络清单/单机可玩性由 scripts/gates/fix-platform-browser-coverage.mjs 与
// 构建后探测 (test-results 证据) 实测；本单测锁定源码合同, 防回退:
//   - network.ts 不得恢复 LocalEngine 顶层静态值导入, 只能在 startSinglePlayer 内动态 import;
//   - engine.ts 只能用相对路径导入项目根 lib/*.ts, 且保留 NEW-002 的 selfOptionsTimeFields;
//   - vite.config.mjs 不得再把 /lib/*.ts 列为 rollup external;
//   - 相对导入在 Node 下可直接解析并导出 LocalEngine。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('fix-platform/PERF-03: network.ts 顶层不静态导入 LocalEngine, 仅在 startSinglePlayer 动态 import', () => {
  const src = read('public/src/network.ts');
  assert.ok(
    !/^import\s+(?!type\b)[^;]*\bLocalEngine\b[^;]*from\s+['"]\.\/single-player\/engine\.ts['"]/m.test(src),
    '不得顶层静态值导入 LocalEngine'
  );
  assert.match(
    src,
    /import\s+type\s*\{\s*LocalEngine\s*\}\s*from\s+['"]\.\/single-player\/engine\.ts['"]/,
    '应保留 type-only 引用'
  );
  const start = src.indexOf('export function startSinglePlayer');
  assert.ok(start >= 0, '缺少 startSinglePlayer');
  const body = src.slice(start, start + 1800);
  assert.ok(body.includes("import('./single-player/engine.ts')"), 'startSinglePlayer 内必须动态 import 引擎');
  assert.ok(body.includes('new LocalEngine('), '动态加载完成后才实例化 LocalEngine');
  assert.ok(
    body.indexOf("import('./single-player/engine.ts')") < body.indexOf('new LocalEngine('),
    '实例化必须在动态 import 之后'
  );
  assert.ok(body.includes('__engine'), '?dbg=1 调试暴露 __engine 门控需保留');
});

test('fix-platform/PERF-03: engine.ts 使用相对路径导入共享 lib/*.ts, 并保留 NEW-002 selfOptionsTimeFields', () => {
  const src = read('public/src/single-player/engine.ts');
  assert.ok(!/from\s+['"]\/lib\//.test(src), 'engine.ts 不得再含 /lib/*.ts 绝对运行期导入');
  for (const mod of ['mahjong.ts', 'game-flow.ts', 'claim-flow.ts', 'self-options.ts', 'game-core.ts']) {
    const re = new RegExp('from\\s+[\'"]\\.\\.\\/\\.\\.\\/\\.\\.\\/lib\\/' + mod.replace('.', '\\.') + '[\'"]');
    assert.match(src, re, `缺少相对导入 ../../../lib/${mod}`);
  }
  assert.ok(src.includes('selfOptionsTimeFields'), 'NEW-002 的 selfOptionsTimeFields 修复不得丢失');
});

test('fix-platform/PERF-03: vite.config.mjs 不再将 /lib/*.ts 列为 external, 引擎可在 Node 直接导入', async () => {
  const vite = read('vite.config.mjs');
  assert.ok(!/external\s*:\s*\[[^\]]*\/lib\/[a-z-]+\.ts/.test(vite), 'rollup external 不得再含 /lib/*.ts');
  const mod = await import('../../public/src/single-player/engine.ts');
  assert.equal(typeof mod.LocalEngine, 'function', '相对导入应可在 Node 解析并导出 LocalEngine');
  assert.ok(Object.getOwnPropertyNames(mod.LocalEngine.prototype).length > 2, 'LocalEngine 应保留原型方法');
});

// ============================================================
// test/fix-rules-engine.test.ts — RULE-04 单机引擎 AI 门禁回归入口
// 通过子进程加载 scripts/lib/lib-resolver.mjs 驱动 LocalEngine (见 probe)
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('RULE-04: 单机 AI 碰后 mustDiscardOnly=true 只出牌 (不暗杠/不续杠; 阳性对照仍可暗杠)', () => {
  const out = execFileSync(
    process.execPath,
    ['--import', './scripts/lib/lib-resolver.mjs', 'test/harness/fix-rules-engine-probe.ts'],
    { cwd: ROOT, encoding: 'utf8', timeout: 60000 }
  );
  const last = out.trim().split(/\r?\n/).pop() || '';
  const result = JSON.parse(last) as {
    allPassed: boolean;
    results: Array<{ name: string; pass: boolean; detail: unknown }>;
  };
  for (const r of result.results) {
    assert.equal(r.pass, true, `${r.name}: ${JSON.stringify(r.detail)}`);
  }
  assert.equal(result.allPassed, true);
});

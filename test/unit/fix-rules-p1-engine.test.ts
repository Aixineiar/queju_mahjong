// ============================================================
// test/fix-rules-p1-engine.test.ts — P1 RULE-06 单机引擎超时探针入口
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('RULE-06: 单机 LocalEngine 庄家第一手超时摸切第14张；无 lastDrawnTileId 时 fallback 末张', () => {
  const out = execFileSync(
    process.execPath,
    ['--import', './scripts/lib/lib-resolver.mjs', 'test/harness/fix-rules-p1-engine-probe.ts'],
    { cwd: ROOT, encoding: 'utf8', timeout: 30000 }
  );
  const last = out.trim().split(/\r?\n/).pop() || '';
  const result = JSON.parse(last) as {
    allPassed: boolean;
    results: Array<{ name: string; pass: boolean; detail: unknown }>;
  };
  for (const r of result.results) assert.equal(r.pass, true, `${r.name}: ${JSON.stringify(r.detail)}`);
  assert.equal(result.allPassed, true);
});

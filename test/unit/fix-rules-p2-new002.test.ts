// ============================================================
// test/fix-rules-p2-new002.test.ts — NEW-002 (S3 假设配置) 回归
// ------------------------------------------------------------
// 根因: offerSelfOptions 在 deadline<=0 (无 turnTimeout 的 host) 时仍发 remainingMs:0,
// 新版客户端把它当已到期 → 按钮立即禁用。
// 修复: 共享纯函数 selfOptionsTimeFields 仅 dl>0 才带 remainingMs, 否则省略并保留 deadline:0;
// server.ts 与单机 engine.ts 均使用该函数 (静态断言) + LocalEngine fake-timer 实跑探针。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { selfOptionsTimeFields } from '../../lib/game-core.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('NEW-002: selfOptionsTimeFields dl=0/undefined 时省略 remainingMs 并保留 deadline:0', () => {
  for (const dl of [0, undefined]) {
    const f = selfOptionsTimeFields(dl, 1_000);
    assert.deepEqual(f, { deadline: 0 });
    assert.equal(Object.prototype.hasOwnProperty.call(f, 'remainingMs'), false, '不得带 remainingMs 字段');
    assert.equal(JSON.stringify(f), '{"deadline":0}');
  }
  const neg = selfOptionsTimeFields(-5, 1_000);
  assert.equal(Object.prototype.hasOwnProperty.call(neg, 'remainingMs'), false, '负 deadline 同样不得带 remainingMs');
});

test('NEW-002: selfOptionsTimeFields dl>0 时带 remainingMs = max(0, deadline - now)', () => {
  assert.deepEqual(selfOptionsTimeFields(5_000, 1_000), { deadline: 5_000, remainingMs: 4_000 });
  assert.deepEqual(selfOptionsTimeFields(500, 1_000), { deadline: 500, remainingMs: 0 }, '已过真实期限仍合法为 0');
  const target = Date.now() + 60_000;
  const f = selfOptionsTimeFields(target);
  assert.equal(f.deadline, target);
  assert.equal(typeof f.remainingMs, 'number');
  assert.ok(f.remainingMs! > 0 && f.remainingMs! <= 60_000);
});

function offerSelfOptionsBlock(src: string): string {
  const i = src.indexOf('offerSelfOptions:');
  assert.ok(i >= 0, '源码应有 offerSelfOptions');
  return src.slice(i, i + 700);
}

test('NEW-002 server 静态断言: server.ts offerSelfOptions 用 selfOptionsTimeFields, 不再无条件发 remainingMs:0', () => {
  const serverSrc = read('server.ts');
  const block = offerSelfOptionsBlock(serverSrc);
  assert.ok(block.includes('selfOptionsTimeFields(deadline)'), 'server.ts offerSelfOptions 应使用共享时间字段 helper');
  assert.ok(!/remainingMs\s*:\s*dl\s*>\s*0/.test(block), '不得残留 dl<=0 时发 remainingMs:0 的旧三元');
  assert.ok(
    serverSrc.includes("from './lib/game-core.ts'") && serverSrc.includes('selfOptionsTimeFields,'),
    'server.ts 应从 game-core 导入 helper'
  );
  // 同步断言 CLAIM_OFFER/其他出口未被误改: 认领窗 deadline 恒 >0, 仍带 remainingMs 字段
  assert.ok(serverSrc.includes('remainingMs: Math.max(0, deadline - Date.now())'), 'CLAIM_OFFER.remainingMs 应保持');
});

test('NEW-002 engine 静态断言: engine.ts offerSelfOptions 用 selfOptionsTimeFields, 不再无条件发 remainingMs:0', () => {
  const engSrc = read('public/src/single-player/engine.ts');
  const block = offerSelfOptionsBlock(engSrc);
  assert.ok(block.includes('selfOptionsTimeFields(deadline)'), 'engine.ts offerSelfOptions 应使用共享时间字段 helper');
  assert.ok(!/remainingMs\s*:\s*dl\s*>\s*0/.test(block), '不得残留 dl<=0 时发 remainingMs:0 的旧三元');
  assert.ok(engSrc.includes('selfOptionsTimeFields,'), 'engine.ts 应从 game-core 导入 helper');
});

test('NEW-002: LocalEngine fake-timer 探针 — turnTimeout=0 的 SELF_OPTIONS 无 remainingMs、deadline=0；60s 对照仍带', () => {
  const out = execFileSync(
    process.execPath,
    ['--import', './scripts/lib/lib-resolver.mjs', 'test/harness/fix-rules-p2-engine-probe.ts'],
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

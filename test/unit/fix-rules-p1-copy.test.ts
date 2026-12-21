// ============================================================
// test/fix-rules-p1-copy.test.ts — RULE-07 / D-04 文案语义对齐断言
// ------------------------------------------------------------
// D-04 保守收口: 计分算法不变; UI 文案必须如实说明「本场只计数不计分、连庄加番另计」。
// 覆盖: zh/en 字典 panelMatchNote、game.html 静态默认文案、public/ 下不得残留旧宣称;
// 另以 GameCore.doWin 行为断言 honba 不影响结算番数。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZH } from '../../public/src/i18n/zh.ts';
import { EN } from '../../public/src/i18n/en.ts';
import { calcScore, makeTiles } from '../../lib/mahjong.ts';
import { createHarness } from '../harness/core-harness.ts';
import { PHASE } from '../../public/proto/protocol.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

test('RULE-07: 中文字典 panelMatchNote 说明本场只计数不计分、连庄加番另计', () => {
  const text = ZH.panelMatchNote;
  assert.ok(text.includes('本场只计数不计分'), `ZH.panelMatchNote 应说明本场只计数不计分: ${text}`);
  assert.ok(text.includes('连庄加番另计'), `ZH.panelMatchNote 应说明连庄加番另计: ${text}`);
  assert.ok(!text.includes('本场加算'), `不得再宣称本场加算: ${text}`);
});

test('RULE-07: 英文字典 panelMatchNote 说明 honba 仅计数、连庄加番另计', () => {
  const text = EN.panelMatchNote;
  assert.ok(/honba is a counter only/i.test(text), `EN.panelMatchNote 应说明 honba 仅计数: ${text}`);
  assert.ok(/not scored/i.test(text), `EN.panelMatchNote 应说明不计分: ${text}`);
  assert.ok(/repeat-dealer bonus is separate/i.test(text), `EN.panelMatchNote 应说明连庄加番另计: ${text}`);
  assert.ok(!/honba adds/i.test(text), `不得再宣称 honba adds: ${text}`);
});

test('RULE-07: game.html 静态默认文案与 ZH.panelMatchNote 一致，不含旧宣称', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'game.html'), 'utf8');
  const m = /<p[^>]*data-i18n="panelMatchNote"[^>]*>([^<]*)<\/p>/.exec(html);
  assert.ok(m, 'game.html 应有 data-i18n=panelMatchNote 的 <p>');
  assert.equal(m![1].trim(), ZH.panelMatchNote, '静态默认文案应与中文字典同步');
  assert.ok(!html.includes('本场加算'), 'game.html 不得残留 本场加算');
  assert.ok(!/honba adds/i.test(html), 'game.html 不得残留 honba adds');
});

test('RULE-07: public/ 下全部 ts/html/mjs 不再出现「本场加算 / honba adds」旧宣称', () => {
  const files = walk(path.join(ROOT, 'public')).filter((f) => /\.(ts|html|mjs)$/.test(f));
  const hits: string[] = [];
  for (const f of files) {
    const raw = fs.readFileSync(f, 'utf8');
    if (/本场加算|honba adds/i.test(raw)) hits.push(path.relative(ROOT, f));
  }
  assert.deepEqual(hits, [], `仍残留旧宣称: ${hits.join(', ')}`);
});

test('RULE-07 D-04: honba 仍不参与 doWin 计分 (计分算法未改)', () => {
  const h = createHarness();
  const core = h.core;
  core.phase = PHASE.PLAY;
  core.dealer = 0;
  core.honba = 5; // 即使本场计数为 5, 也不应增加番数
  const hand = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 4],
    ['wan', 4],
    ['wan', 5],
    ['wan', 5],
    ['wan', 6],
    ['wan', 6],
    ['wan', 7],
    ['wan', 7],
  ]);
  core.hands[0] = hand;
  core.handCounts[0] = 14;
  core.doWin(0, null, -1, true);
  const win = h.ofType('winBc').at(-1) as any;
  assert.ok(win && win.score, '应产生 WIN_BC score');
  const names: string[] = win.score.breakdown.map((b: any) => b.name);
  assert.ok(!names.some((n) => /本场|honba/i.test(n)), `结算不应含本场加番项: ${names.join('、')}`);
  const expected = calcScore({ concealed: hand, selfDraw: true, isDealer: true });
  assert.equal(win.score.fan, expected.fan, 'honba=5 不得改变基础番数 (仅连庄加成按 consecutiveDealerWins 另计)');
  assert.equal(core.honba, 6, '庄家自摸后本场计数仍 +1 (计数语义保持)');
});

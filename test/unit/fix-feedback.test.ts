// ============================================================
// test/fix-feedback.test.ts — feedback-ui 纯函数 + 静态契约回归 (task-25)
// ------------------------------------------------------------
// 浏览器/真实 DOM 行为由 test/fix-feedback-browser.mjs 覆盖 (真服务端+Edge);
// 这里锁定: 分差校验 (零和才显示) / 碰杠种类归一 / 中英文案 / CSS 降级与穿透。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeRoundDeltas,
  resolveMeldKind,
  feedbackLabels,
  FEEDBACK_TIMING,
} from '../../public/src/ui/feedback-ui.ts';
import { setLocale } from '../../public/src/i18n/index.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('computeRoundDeltas: 仅当 4 席齐全 + 零和 + 非全 0 时返回本局分差', () => {
  assert.deepEqual(computeRoundDeltas([39, -13, -13, -13], [0, 0, 0, 0]), [39, -13, -13, -13]);
  assert.deepEqual(computeRoundDeltas([12, -12, 0, 0], [0, 0, 0, 0]), [12, -12, 0, 0]);
  assert.deepEqual(computeRoundDeltas([16, 4, 12, 8], [10, 10, 10, 10]), [6, -6, 2, -2]);
  assert.equal(computeRoundDeltas([39, -13, -13, -12], [0, 0, 0, 0]), null, '非零和不得显示');
  assert.equal(computeRoundDeltas([10, 10, 10, 10], [10, 10, 10, 10]), null, '全 0 不显示');
  assert.equal(computeRoundDeltas([1, 2, 3], [0, 0, 0]), null, '不足 4 席');
  assert.equal(computeRoundDeltas(null, [0, 0, 0, 0]), null, '缺分时');
  assert.equal(computeRoundDeltas([1, -1, 0, NaN], [0, 0, 0, 0]), null, '非有限数');
});

test('resolveMeldKind: 明杠/暗杠/续杠/碰 归一 (kong+upgrade=续杠)', () => {
  assert.equal(resolveMeldKind('pong'), 'pong');
  assert.equal(resolveMeldKind('kong'), 'kong');
  assert.equal(resolveMeldKind('kong', true), 'addKong');
  assert.equal(resolveMeldKind('addKong'), 'addKong');
  assert.equal(resolveMeldKind('ckong'), 'ckong');
  assert.equal(resolveMeldKind('mystery'), 'pong');
});

test('feedbackLabels: 中英双语文案齐全; en 无中文; 关键语义文字各自独立', () => {
  setLocale('zh');
  const zh = feedbackLabels();
  setLocale('en');
  const en = feedbackLabels();
  setLocale('zh');
  for (const k of Object.keys(zh) as (keyof typeof zh)[]) {
    assert.ok(typeof zh[k] === 'string' && zh[k].length > 0, 'zh 缺失 ' + k);
    assert.ok(typeof en[k] === 'string' && en[k].length > 0, 'en 缺失 ' + k);
  }
  assert.ok(!/[\u4e00-\u9fff]/.test(Object.values(en).join(' ')), 'en 文案不得含中文硬编码');
  assert.notEqual(zh.meldKong, zh.meldCkong, '明杠/暗杠文案不同');
  assert.notEqual(zh.meldCkong, zh.meldAddKong, '暗杠/续杠文案不同');
  assert.equal(zh.dealtInArrow, '点炮');
  assert.equal(en.dealtInArrow, 'Dealt in');
  assert.ok(zh.winnerTag !== zh.shooterTag && en.winnerTag !== en.shooterTag);
});

test('FEEDBACK_TIMING 默认值: 单槽停留后离场, 队列有上限', () => {
  assert.ok(FEEDBACK_TIMING.holdMs >= 900 && FEEDBACK_TIMING.holdMs <= 2000);
  assert.ok(FEEDBACK_TIMING.leaveMs > 0 && FEEDBACK_TIMING.leaveMs < FEEDBACK_TIMING.holdMs);
  assert.ok(FEEDBACK_TIMING.queueMax >= 1 && FEEDBACK_TIMING.queueMax <= 3);
});

test('静态契约: feedback.css 有 pointer-events:none / reduced-motion 静态可读 / 滚动与关闭按钮', () => {
  const css = read('public/src/theme/feedback.css');
  assert.match(css, /#feedbackLayer\.fb-layer\s*\{[\s\S]*?pointer-events:\s*none/);
  assert.match(css, /\.fb-meld\s*\{[\s\S]*?pointer-events:\s*none/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /animation:\s*none !important/);
  assert.match(css, /#winOverlay #winInfo\s*\{[\s\S]*?overflow-y:\s*auto/);
  assert.match(css, /#winOverlay #winCard\s*\{[\s\S]*?display:\s*flex[\s\S]*?flex-direction:\s*column/);
  assert.match(css, /#winOverlay #winCloseBtn\s*\{[\s\S]*?flex:\s*0 0 auto/);
  assert.match(css, /#winInfo \.wsCell\.is-winner/);
  assert.match(css, /#winInfo \.wsCell\.is-shooter/);
  assert.match(css, /#claimBtns \.cb-ckong/);
  assert.match(css, /#claimBtns \.cb-addkong/);
  assert.match(css, /#claimBtns \.cb-pong/);
});

test('静态契约: 动态 DOM 只用 textContent/createElement (无 innerHTML 注入面)', () => {
  const ui = read('public/src/ui/feedback-ui.ts');
  assert.ok(!/\.innerHTML\s*=/.test(ui), 'feedback-ui 不得使用 innerHTML 赋值');
  assert.ok(ui.includes("setAttribute('aria-hidden', 'true')"), 'callout 层/印章 aria-hidden');
  assert.ok(ui.includes('clearMeldCallouts()'), 'renderWinReport 前清理 callout');
  const win = read('public/src/handlers/win.ts');
  assert.ok(win.includes('renderWinReport'), 'win.ts 使用 feedback-ui');
  assert.ok(win.includes('prevScores'), 'win.ts 捕获结算前累计分快照');
  assert.ok(!win.includes("className = 'winSub'"), '旧 winSub 结构已替换');
  const play = read('public/src/handlers/play.ts');
  assert.ok(play.includes('showMeldCallout') && play.includes('showMeldFeedback'), 'MELD_BC 反馈 hook');
  const cb = read('public/src/ui/claim-buttons.ts');
  for (const cls of ["cls: 'pong'", "cls: 'kong'", "cls: 'ckong'", "cls: 'addkong'"])
    assert.ok(cb.includes(cls), '缺少 ' + cls);
});

// r3-action.test.ts — 第三轮「金漆令台」纯函数与静态契约 (无 DOM)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claimActionKey, isLongClaimLabel } from '../../public/src/core/claim-text.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('r3 claimActionKey: cls 优先, 文案兜底, 未识别→plain', () => {
  assert.equal(claimActionKey('win'), 'win');
  assert.equal(claimActionKey('kong'), 'kong');
  assert.equal(claimActionKey('ckong'), 'ckong');
  assert.equal(claimActionKey('addkong'), 'addkong');
  assert.equal(claimActionKey('pong'), 'pong');
  assert.equal(claimActionKey('pass'), 'pass');
  assert.equal(claimActionKey(undefined, '胡'), 'win');
  assert.equal(claimActionKey(undefined, '自摸胡'), 'win');
  assert.equal(claimActionKey(undefined, '暗杠4万'), 'ckong');
  assert.equal(claimActionKey(undefined, '续杠3万'), 'addkong');
  assert.equal(claimActionKey(undefined, '杠'), 'kong');
  assert.equal(claimActionKey(undefined, '碰'), 'pong');
  assert.equal(claimActionKey(undefined, '过'), 'pass');
  assert.equal(claimActionKey(undefined, '继续'), 'pass');
  assert.equal(claimActionKey(undefined, 'Win'), 'win');
  assert.equal(claimActionKey(undefined, 'Pung'), 'pong');
  assert.equal(claimActionKey('unknown', '未知动作'), 'plain');
  assert.equal(claimActionKey(undefined, ''), 'plain');
});

test('r3 isLongClaimLabel: 手机 4 列只用于短标签(胡杠碰过/继续); 长标签 2×2', () => {
  for (const s of ['胡', '杠', '碰', '过', '继续', 'Win', 'Kong', 'Pung', 'Pass'])
    assert.equal(isLongClaimLabel(s), false, s);
  for (const s of [
    '自摸胡',
    '暗杠4万',
    '续杠3万',
    '暗杠1万',
    '续杠2筒',
    'Self-draw Win',
    'Concealed Kong',
    'Added Kong',
  ])
    assert.equal(isLongClaimLabel(s), true, s);
});

test('r3 静态契约: game.html claimBar 已迁入 body 级 actionStage, 旧 a11y 属性顺序保留', () => {
  const html = read('public/game.html');
  const iStage = html.indexOf('id="actionStage"');
  const iBar = html.indexOf('id="claimBar"');
  const iDockEnd = html.indexOf('</footer>');
  assert.ok(iStage > iDockEnd, 'actionStage 必须在 dock 之外(之后)');
  assert.ok(iBar > iStage, 'claimBar 在 actionStage 内');
  assert.ok(!html.slice(0, iDockEnd).includes('id="claimBar"'), 'claimBar 不再位于 footer.dock 内');
  assert.match(html, /id="claimBar"[^>]*role="alertdialog"[^>]*aria-describedby="claimSub"/);
  assert.match(html, /id="claimLive"[^>]*role="alert"[^>]*aria-live="assertive"[^>]*aria-atomic="true"/);
  assert.ok(html.includes('class="action-stage"'), '舞台容器存在');
});

test('r3 静态契约: 金漆令台 CSS 含动作/响应式/reduced-motion/pointer-events 与非动画填充修复', () => {
  const css = read('public/src/theme/feedback.css');
  const tokens = read('public/src/theme/tokens.css');
  assert.ok(tokens.includes('--action-band-bottom') && tokens.includes('--action-btn-font'));
  for (const sel of [
    '#claimBtns .cb-win',
    '#claimBtns .cb-kong',
    '#claimBtns .cb-ckong',
    '#claimBtns .cb-addkong',
    '#claimBtns .cb-pong',
    '#claimBtns .cb-pass',
  ])
    assert.ok(css.includes(sel), sel);
  assert.match(css, /\.action-stage\s*\{[\s\S]*?pointer-events:\s*none/);
  assert.ok(css.includes("#claimBar[data-hintonly='1']"));
  assert.ok(
    css.includes('@media (max-width: 767px) and (min-height: 521px), (max-width: 599px) and (max-height: 520px)')
  );
  assert.ok(css.includes('@media (max-height: 520px) and (min-width: 600px)'));
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'));
  assert.ok(css.includes('animation: none !important;'));
  assert.ok(css.includes('r3StageIn') && css.includes('r3TokenIn') && css.includes('r3GleamOnce'));
  // 关键修复: 入场动画必须 backwards (不能 both 把 transform:none 钉死, 否则 hover/active transform 失效)
  assert.ok(css.includes('animation: r3StageIn var(--action-dur) var(--action-ease) backwards;'));
  assert.ok(css.includes('animation: r3TokenIn 0.26s var(--action-ease) backwards;'));
  // 出牌耳台: ≥1024 宽 & ≥630 高; 矮窗兜底
  assert.ok(css.includes('@media (min-width: 1024px) and (min-height: 630px)'));
  assert.ok(css.includes('@media (min-width: 768px) and (min-height: 521px) and (max-height: 820px)'));
});

test('r3 静态契约: ui.ts 保留原 click 顺序/aria/快捷键/live; 只追加装饰与 data-*', () => {
  const ui = read('public/src/ui.ts');
  assert.ok(ui.includes('const action = claimActionKey(b?.cls, labelText);'));
  assert.ok(ui.includes('node.dataset.action = action;'));
  assert.ok(ui.includes("node.setAttribute('aria-label', labelText);"));
  assert.ok(ui.includes("for (const dc of ['cb-gleam', 'cb-glyph', 'cb-mark'])"));
  assert.ok(ui.includes('btnsEl.dataset.count = String(labels.length);'));
  assert.ok(ui.includes('bar.dataset.kicker = hintOnly ? T.claimHintLabel : T.claimBarLabel;'));
  assert.ok(
    ui.includes(
      "if (!hintOnly) {\n      node.dataset.key = key;\n      node.setAttribute('aria-keyshortcuts', isPass ? `${key} Escape` : key);\n    }"
    )
  );
  assert.ok(ui.includes('hideClaimBar();\n      b?.onClick?.();'), '原回调顺序: 先 hide 再调用原 onClick');
  const cb = read('public/src/ui/claim-buttons.ts');
  for (const a of [
    "action: 'win'",
    "action: 'kong'",
    "action: 'pong'",
    "action: 'ckong'",
    "action: 'addkong'",
    "action: 'pass'",
  ])
    assert.ok(cb.includes(a), a);
});

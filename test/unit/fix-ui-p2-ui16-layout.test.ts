// ============================================================
// fix-ui-p2-ui16-layout.test.ts — UI-16 左面板底注裁切 CSS 契约
// ------------------------------------------------------------
// 真实 Edge 布局断言与截图见 test/fix-ui-p2-ui16-browser.mjs:
// 1280x800 底注完整、1024x768 整条隐藏、1400x900 不回归。
// 本文件是 Node 可跑的最小静态防回退门 (不改 DOM/协议)。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const css = fs.readFileSync(path.join(ROOT, 'public', 'src', 'theme', 'game.css'), 'utf8');

test('UI-16: 桌面左面板 max-height 由 480 放宽到 450, 兼容 1280x800 的四行+底注 (=346.5px)', () => {
  assert.doesNotMatch(css, /calc\(100vh - 480px\)/);
  assert.match(css, /\.panel-left\s*\{[^}]*max-height:\s*min\(46vh,\s*calc\(100vh - 450px\),\s*430px\)/s);
  assert.match(css, /@media \(min-width: 768px\)\s*\{[\s\S]*?\.panel-left \.panel-body\s*\{\s*padding-bottom: 8px;/s);
});

test('UI-16: 768–799px 高桌面允许整条隐藏底注, 并把面板限高到不与战况日志重叠', () => {
  const media = css.match(
    /@media \(max-height: 799px\) and \(min-height: 521px\) and \(min-width: 768px\) \{([\s\S]*?)\n\}/
  );
  assert.ok(media, '缺少短桌面 media 块');
  assert.match(media[1], /\.panel-left\s*\{[^}]*max-height:\s*min\(46vh,\s*calc\(100vh - 460px\),\s*430px\)/s);
  assert.match(media[1], /\.panel-left \.panel-note\s*\{\s*display:\s*none;/s);
});

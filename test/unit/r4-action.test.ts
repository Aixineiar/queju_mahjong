// r4-action.test.ts — 第四轮：紧收令台 + 「过」素玉退让签 的纯函数/静态契约 (无 DOM)
// 只读源码文本; 浏览器实测在 test/r4-action-browser.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claimActionKey, isLongClaimLabel } from '../../public/src/core/claim-text.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const css = read('public/src/theme/feedback.css');
const tokens = read('public/src/theme/tokens.css');
const html = read('public/game.html');
const ui = read('public/src/ui.ts');

// 只取 §8 动作舞台块 (第四轮), 不把 §9 出牌耳台/旧 feedback 规则混进来
const actionStart = css.indexOf('   8. 第四轮 · 紧收令台');
const actionEnd = css.indexOf('   9. 出牌行 / dock 压手牌修复');
const action = actionStart >= 0 && actionEnd > actionStart ? css.slice(actionStart, actionEnd) : '';

function ruleBody(selector: string): string {
  const i = action.indexOf(selector);
  assert.ok(i >= 0, '缺少规则: ' + selector);
  const a = action.indexOf('{', i);
  let depth = 0;
  for (let j = a; j < action.length; j++) {
    if (action[j] === '{') depth++;
    else if (action[j] === '}') {
      depth--;
      if (depth === 0) return action.slice(a + 1, j);
    }
  }
  throw new Error('未闭合规则: ' + selector);
}

test('r4 静态: §8 第四轮块存在, 舞台 fit-content + 上限由内容/断点决定, 不再引用固定 --action-band-w', () => {
  assert.ok(action.length > 10000, '§8 第四轮动作块应已替换第三轮块, len=' + action.length);
  const stage = ruleBody('.action-stage {');
  assert.match(stage, /width:\s*fit-content;/);
  assert.match(stage, /max-width:\s*min\(640px,\s*calc\(100vw - 24px\)\)/);
  assert.ok(stage.includes('pointer-events: none;'), '隐藏时舞台不拦截点击');
  // fixed+fit-content 必须用 left/right:0+margin:auto 居中; left:50% 会把可用宽砍成半屏 (812/375 溢出根因)
  assert.match(stage, /left:\s*0;/);
  assert.match(stage, /right:\s*0;/);
  assert.match(stage, /margin:\s*0 auto;/);
  assert.ok(
    !/left:\s*50%;/.test(stage) && !/translateX\(-50%\)/.test(stage),
    '舞台不得再用 left:50% + fit-content 的半屏夹宽'
  );
  assert.ok(!/var\(--action-band-w\)/.test(action), '第四轮不应再用固定 --action-band-w 作为舞台宽度');
  assert.ok(action.includes('max-width: min(640px, calc(100vw - 40px))'), '≥1600 只加宽上限');
  assert.ok(
    action.includes('max-width: calc(100vw - var(--panel-w-left) - var(--panel-w-right) - 68px)'),
    '1024–1279 面板净宽上限'
  );
  assert.ok(action.includes('max-width: calc(100vw - 220px - 46px - 24px)'), '768–1023 左侧栏净宽上限');
  // 舞台高度锚点沿用: --action-band-bottom 仍被 action-stage 使用 (手牌上沿安全带)
  assert.match(stage, /bottom:\s*var\(--action-band-bottom\);/);
});

test('r4 静态: 按钮不再 flex:1 1 0 / grow 分食; 按动作 min-width 且过在 5–6 按钮态更窄', () => {
  const base = ruleBody('/* ---------- 令牌 (按钮) 基座 ---------- */');
  assert.match(base, /flex:\s*0 1 auto;/);
  assert.ok(!/flex:\s*1 1 0;/.test(action), '不得再按 flex:1 1 0 分食整条舞台');
  assert.ok(!/flex-grow:/.test(action), '不得再按 flex-grow 分食整条舞台');
  const win = ruleBody('#claimBtns .cb-win {' + '\n' + '  min-width: 122px;');
  assert.match(win, /min-width:\s*122px;/);
  assert.ok(
    action.includes(
      '#claimBtns .cb-kong,\n#claimBtns .cb-ckong,\n#claimBtns .cb-addkong,\n#claimBtns .cb-pong {\n  min-width: 114px;'
    )
  );
  assert.ok(action.includes('#claimBtns .cb-pass {\n  min-width: 92px;'));
  // ≥1600 宽屏档: 主 70 / 过 60, 主字 28 / 过 24, 胡136 其他126 过106
  assert.ok(action.includes('--action-btn-h: 70px;') && action.includes('--action-pass-h: 60px;'));
  assert.ok(action.includes('--action-btn-font: 28px;') && action.includes('--action-pass-font: 24px;'));
  assert.ok(action.includes('#claimBtns .cb-win {\n    min-width: 136px;'));
  assert.ok(action.includes('#claimBtns .cb-pong {\n    min-width: 126px;'));
  assert.ok(action.includes('#claimBtns .cb-pass {\n    min-width: 106px;'));
  // 两按钮态: 过比主令牌矮一级 + 内容自适应; 过在 5/6 按钮态 64px 宽
  assert.match(ruleBody("#claimBtns button[data-action='pass'] {"), /height:\s*var\(--action-pass-h\);/);
  assert.ok(
    action.includes(
      "#claimBtns[data-count='5'] button[data-action='pass'],\n#claimBtns[data-count='6'] button[data-action='pass'] {\n  min-width: 64px;"
    )
  );
});

test('r4 静态: 「过」重绘为素玉退让签 —— 非深灰胶囊/大箭头/PASS; 装饰只用伪元素/aria-hidden', () => {
  const passStart = action.indexOf('/* 过: 素玉退让签 (第四轮重绘)');
  const passEnd = action.indexOf('/* hintOnly 的“继续”', passStart);
  assert.ok(passStart >= 0 && passEnd > passStart, '过重绘注释块存在');
  const pass = action.slice(passStart, passEnd);
  assert.match(pass, /--cb-radius:\s*12px;/, '方签圆角, 不再是 999px 胶囊');
  assert.match(pass, /linear-gradient\(180deg, #f0e5ca 0%, #e2d2ac 50%, #c8b080 100%\)/, '牙白/温玉底');
  assert.match(pass, /color:\s*#33291a;/, '墨字');
  assert.match(pass, /inset 0 0 0 2px rgba\(123, 91, 44, 0\.3\)/, '描金内线');
  assert.ok(!/rgb\(51, 50, 59\)|#33323b|#121217/.test(action), '旧玄铁墨色已从动作块移除');
  assert.ok(action.includes("#claimBtns .cb-pass .cb-glyph::before {\n  content: '○';"), '留白空心圆取代大箭头');
  assert.ok(action.includes("#claimBtns .cb-pass .cb-mark::before {\n  content: 'ESC';"), 'ESC 小印取代 PASS');
  assert.ok(!/content:\s*'PASS'/.test(action), '不再有 PASS 英文大字');
  assert.ok(!/content:\s*'→'/.test(action), '不再有 → 大箭头');
  assert.match(ruleBody('#claimBtns .cb-pass .cb-glyph {'), /font-size:\s*1\.15em;/);
  assert.ok(
    action.includes(
      "#claimBtns[data-count='5'] .cb-pass .cb-glyph,\n#claimBtns[data-count='6'] .cb-pass .cb-glyph {\n  display: none;"
    )
  );
  assert.match(
    ruleBody('#claimBtns .cb-pass .cb-mark {'),
    /background:\s*linear-gradient\(180deg, #ae442e 0%, #83291a 100%\)/
  );
  // hintOnly「继续」仍是玉金长牌 (非过): linear-gradient(100deg) 保留
  assert.ok(action.includes('linear-gradient(100deg, #174c39 0%, #1f5a43 48%, #6e5222 100%)'));
  assert.ok(action.includes("#claimBar[data-hintonly='1'] #claimBtns .cb-pass .cb-mark::before {\n  content: 'GO';"));
  // 只走 CSS 伪元素/ aria-hidden span: 按钮的真实 textContent 与 aria 逻辑在 ui.ts 未改
  assert.ok(ui.includes('node.textContent = labelText;'));
  assert.ok(ui.includes("for (const dc of ['cb-gleam', 'cb-glyph', 'cb-mark']) {"));
  assert.ok(ui.includes("deco.setAttribute('aria-hidden', 'true');"));
  assert.ok(
    html.includes('id="claimBar"') &&
      html.includes('role="alertdialog"') &&
      html.includes('aria-describedby="claimSub"')
  );
  assert.equal(claimActionKey('pass'), 'pass');
  assert.equal(claimActionKey(undefined, '过'), 'pass');
  assert.equal(claimActionKey(undefined, '继续'), 'pass');
  assert.equal(isLongClaimLabel('过'), false);
});

test('r4 静态: 过期态去脏灰 — 不再 grayscale/opacity .55; 保留 disabled 语义与 reduced-motion/高对比', () => {
  assert.ok(!/filter:[^;]*grayscale/.test(action), '动作块不得再对过期按钮 grayscale');
  const dis = ruleBody('#claimBtns button:disabled {');
  assert.match(dis, /opacity:\s*0\.78;/);
  assert.match(dis, /filter:\s*saturate\(0\.62\) brightness\(0\.86\);/);
  assert.match(ruleBody('#claimBar.expired {'), /saturate\(0\.82\) brightness\(0\.94\)/);
  assert.match(ruleBody('#claimBar.expired {'), /opacity:\s*1;/);
  assert.ok(!/opacity:\s*0\.55;/.test(action), '旧 opacity .55 已去掉');
  assert.ok(action.includes('@media (prefers-reduced-motion: reduce)'));
  assert.ok(action.includes('animation: none !important;'));
  assert.ok(action.includes('@media (prefers-contrast: more)'));
});

test('r4 静态: 动画 backwards / 响应式断点 / 5–6 宫格与 data-many 全保留', () => {
  assert.ok(action.includes('animation: r3StageIn var(--action-dur) var(--action-ease) backwards;'));
  assert.ok(action.includes('animation: r3TokenIn 0.26s var(--action-ease) backwards;'));
  assert.ok(action.includes('r3GleamOnce') && action.includes('r3Gleam'));
  assert.ok(action.includes('@media (min-width: 1600px)'));
  assert.ok(
    action.includes('@media (max-width: 767px) and (min-height: 521px), (max-width: 599px) and (max-height: 520px)')
  );
  assert.ok(action.includes('@media (max-height: 520px) and (min-width: 600px)'));
  assert.ok(action.includes(".action-stage:has(#claimBtns[data-count='4'])"));
  assert.ok(action.includes(".action-stage:has(#claimBtns[data-count='3'])"), '手机 3 按钮也走宫格, 不溢出');
  assert.ok(action.includes("#claimBtns[data-many='1']"), '7+ 允许换行, 不隐藏任何选项');
  // 第四轮 token 契约
  for (const t of [
    '--action-band-bottom',
    '--action-btn-font',
    '--action-pass-h',
    '--action-pass-font',
    '--action-sub-font',
  ])
    assert.ok(tokens.includes(t), 'tokens 缺 ' + t);
  assert.ok(tokens.includes('--action-btn-h: 66px;'));
  assert.ok(tokens.includes('--action-pass-h: 58px;'));
  assert.ok(tokens.includes('--action-btn-font: clamp(22px, 2.05vw, 26px);'));
  assert.ok(tokens.includes('--action-pass-font: clamp(19px, 1.72vw, 22px);'));
});

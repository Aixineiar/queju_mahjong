// ============================================================
// fix-hud-contract.test.ts — 第二轮 HUD 重组的环境契约 (Node 静态防回退)
// ------------------------------------------------------------
// 真实浏览器断言见 test/fix-hud-browser.mjs (5 个视口 + 结算赢家流程)。
// 这里只锁住信息架构的关键契约, 防止后续改动把结构改回去:
//   1. 战况记录贴底 (不再 bottom:230px), 三张卡/操作入口/无障碍属性仍在;
//   2. 右侧场况卡不再有「最近弃牌」重复流; 出牌流合并进战况日志;
//   3. 左栏赢家明示 (winnerBanner + tagWin + 手机 winnerPill) 与 i18n 键;
//   4. feedback.css 链接在 game.css 之后。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZH } from '../../public/src/i18n/zh.ts';
import { EN } from '../../public/src/i18n/en.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const html = read('public/game.html');
const css = read('public/src/theme/game.css');
const ui = read('public/src/ui.ts');

test('HUD-1: 战况记录贴屏幕底边 (不再悬在左栏下方 230px)', () => {
  assert.doesNotMatch(css, /bottom:\s*calc\(230px\s*\+\s*var\(--safe-b\)\)/, '旧 bottom:230px 必须移除');
  const logBlock = css.match(/\n\.log-panel\s*\{([^}]*)\}/);
  assert.ok(logBlock, '缺少 .log-panel 基础块');
  assert.match(logBlock![1], /bottom:\s*calc\(6px\s*\+\s*var\(--safe-b\)\)/, '桌面默认贴底 6px');
  assert.match(logBlock![1], /left:\s*calc\(14px\s*\+\s*var\(--safe-l\)\)/, '与左栏同列');
  // 桌面收起态: 标题 + 单条日志 (高度受控) 且有展开钮; 展开态可滚动看历史
  assert.match(css, /\.log-panel \.log-body\s*\{[^}]*max-height:\s*25px/s);
  assert.match(css, /\.log-panel\.expanded \.log-body\s*\{[^}]*max-height:\s*min\(180px,\s*30vh\)/s);
  // 矮横屏: 贴左下角 ticker (不再在顶部), 宽度收窄避开居中行动坞
  const shortBlock = css.slice(css.indexOf('@media (max-height: 520px) and (min-width: 768px)'));
  assert.match(shortBlock, /\.log-panel\s*\{[^}]*bottom:\s*calc\(6px\s*\+\s*var\(--safe-b\)\)[^}]*width:\s*200px/s);
  assert.match(shortBlock, /\.log-panel\s*\{[^}]*top:\s*auto/s);
});

test('HUD-1: 战况面板保留角色/live/tab 语义 + 展开钮 aria 状态', () => {
  assert.match(
    html,
    /<section class="panel log-panel" id="logPanel" role="tabpanel"[^>]*aria-labelledby="sheetTabLog"/
  );
  assert.match(html, /id="logFeed" aria-live="polite" tabindex="-1"/);
  assert.match(html, /id="logToggle"[^>]*aria-expanded="false"[^>]*aria-controls="logFeed"/);
  assert.match(html, /id="sheetTabLog"[^>]*aria-controls="logPanel"/);
  assert.match(ui, /panel\.classList\.toggle\('expanded', expanded\)/);
  assert.match(ui, /btn\.setAttribute\('aria-expanded', String\(expanded\)\)/);
  assert.match(ui, /\$\('logToggle'\)\?\.addEventListener\('click', toggleLogExpanded\)/);
  assert.ok(html.indexOf('id="logToggle"') < html.indexOf('id="logFeed"'), '展开钮在日志容器之前/同一面板内');
});

test('HUD-2: 最近弃牌流已并入战况 (右侧场况卡不再重复出牌流)', () => {
  assert.doesNotMatch(html, /id="discardFeed"/);
  assert.doesNotMatch(html, /data-i18n="recentDiscards"/);
  assert.doesNotMatch(html, /class="feed-wrap"/);
  assert.doesNotMatch(css, /\.discard-feed/);
  assert.doesNotMatch(ui, /function renderDiscardFeed\(/);
  // 兼容导出仍在 (play.ts / dice-deal.ts 未改): pushDiscard 现在给战况里刚落的那条补花色点
  assert.match(ui, /function pushDiscard\(seat: number, tile:/);
  assert.match(ui, /function clearDiscardFeed\(\) \{\}/);
  assert.match(ui, /export \{[\s\S]*?\bpushDiscard,[\s\S]*?\bclearDiscardFeed,/);
  assert.match(ui, /last\.classList\.add\('log-discard'\)/);
  assert.match(ui, /const dot = el\('span', 'log-dot ' \+ suit\)/);
  // 右侧场况的顺序: 余牌 -> 事实 -> 操作 (没有 feed)
  const right = html.slice(html.indexOf('id="rightPanel"'), html.indexOf('id="logPanel"'));
  // (slice 到 rightPanel 的 </aside> 为止, 避免把紧跟着的 log 注释算进来)
  const rightEnd = right.indexOf('</aside>');
  const rightOnly = right.slice(0, rightEnd);
  assert.ok(right.indexOf('class="wall-big"') < right.indexOf('class="facts"'));
  assert.ok(right.indexOf('class="facts"') < right.indexOf('class="ops"'));
  assert.doesNotMatch(rightOnly, /最近弃牌|discard/i);
});

test('HUD-2: 全部功能入口保留 (整理/自动理牌/速度/音效/帮助/设置/余牌统计 tab)', () => {
  for (const id of [
    'sortSuitBtn',
    'autoSortBtn',
    'speedBtn',
    'soundBtn',
    'btnHelp',
    'btnSettings',
    'tabStats',
    'tabStatus',
    'statsPane',
    'statusPane',
  ]) {
    assert.ok(html.includes('id="' + id + '"'), '缺少入口 ' + id);
  }
  assert.match(html, /id="tabStats"[^>]*role="tab"[^>]*aria-selected="false"[^>]*aria-controls="statsPane"/);
  assert.match(html, /id="tabStatus"[^>]*role="tab"[^>]*aria-selected="true"[^>]*aria-controls="statusPane"/);
  assert.match(html, /id="leftToggle"[^>]*aria-expanded="true"[^>]*aria-controls="leftBody"/);
  assert.match(html, /id="rightToggle"[^>]*aria-expanded="true"[^>]*aria-controls="rightBody"/);
  assert.ok(
    html.includes('id="sheetTabs"') && html.includes('id="sheetTabLeft"') && html.includes('id="sheetTabRight"')
  );
});

test('HUD-3: 左栏本局赢家明示 (横幅 + 玩家行文字徽标 + 手机胶囊)', () => {
  const leftStart = html.indexOf('id="leftPanel"');
  const leftEnd = html.indexOf('id="rightPanel"');
  const left = html.slice(leftStart, leftEnd);
  assert.ok(left.includes('id="winnerBanner"'), '赢家横幅在左栏内');
  assert.match(left, /id="winnerBanner"[^>]*role="status"[^>]*aria-live="polite"[^>]*hidden/);
  assert.ok(left.indexOf('id="winnerBanner"') < left.indexOf('id="leftBody"'));
  assert.match(html, /id="winnerPill"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(ui, /function captureEndSummary\(\): void \{/);
  assert.match(ui, /gameState\.winnerSeat/);
  assert.match(ui, /data-fb-method/);
  assert.match(ui, /data-fb-from-seat/);
  assert.match(ui, /r\.tagWin\.hidden = !isWinner/);
  assert.match(ui, /document\.body\.classList\.toggle\('game-ended', !!s\)/);
  assert.match(ui, /\$\(isWinner \? ` · \$\{T\.winnerTag\}` : ''\)|isWinner \? ` · \$\{T\.winnerTag\}` : ''/);
  // 新局清除: 只在 gameEnded 为真时保留; dice-deal 置 false 后 renderPlayers 会走到 syncWinnerUI 清空
  assert.match(ui, /if \(!gameState\.gameEnded\) _endSummary = null;/);
  assert.match(ui, /function renderPlayers\(\)[\s\S]*?syncWinnerUI\(\);[\s\S]*?\n\}/);
  // 行内 tagWin 追加在 time 之后, 保持既有 nameRow.children[6] = time 的契约
  const buildRow = ui.slice(ui.indexOf('function buildPlayerRow'), ui.indexOf('let _tenpaiHint'));
  assert.ok(buildRow.indexOf('nameRow.appendChild(time)') < buildRow.indexOf('nameRow.appendChild(tagWin)'));
  // 赢家只靠文字也能读出: aria-label 追加 winnerTag
  assert.match(css, /\.prow\.winner\s*\{/);
  assert.match(css, /\.tag-win\s*\{/);
  assert.match(css, /body\.game-ended \.panel-left\s*\{[^}]*max-height:/s);
  assert.match(css, /body\.left-collapsed \.panel-left \.winner-banner\s*\{[^}]*display:\s*none/s);
});

test('HUD-3: 赢家/战况新 i18n key 中英齐备且非空', () => {
  const keys = [
    'tipLogExpand',
    'tipLogCollapse',
    'winnerKicker',
    'winnerTag',
    'winnerSeatFmt',
    'winnerSelfDrawTag',
    'winnerPointFmt',
    'winnerDrawKicker',
    'winnerDrawSub',
  ];
  for (const k of keys) {
    assert.ok(typeof ZH[k] === 'string' && ZH[k].trim().length > 0, 'ZH 缺 ' + k);
    assert.ok(typeof EN[k] === 'string' && EN[k].trim().length > 0, 'EN 缺 ' + k);
    assert.notEqual(ZH[k], EN[k], k + ' 英文不应与中文相同');
  }
  assert.match(html, /data-i18n-title="tipLogExpand"/);
  assert.match(html, /id="logToggle"[^>]*data-i18n-title="tipLogExpand"/);
});

test('HUD: feedback.css 在 game.css 之后引入 (fix-feedback 的样式层)', () => {
  const iGame = html.indexOf('href="/src/theme/game.css"');
  const iFb = html.indexOf('href="/src/theme/feedback.css"');
  assert.ok(iGame > 0 && iFb > iGame, 'feedback.css 必须在 game.css 之后');
  assert.match(html, /<link rel="stylesheet" href="\/src\/theme\/feedback\.css" \/>/);
  // load 顺序: tokens -> base -> game -> feedback -> perf
  assert.ok(iFb < html.indexOf('href="/src/theme/perf.css"'));
});

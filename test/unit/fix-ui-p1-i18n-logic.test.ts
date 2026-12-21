// ============================================================
// fix-ui-p1-i18n-logic.test.ts — P1-UI 纯逻辑/静态契约回归
// ------------------------------------------------------------
// UI-08/09/10 本地化: tileLabel/dirLabel/番型名/分隔符;
// NEW-001: mustDiscardOnly 重连防御过滤; applyI18n 的 data-i18n-aria;
// UI-03/04/06/07/13/14/15 的静态契约 (防回退到旧实现)。
// 真实 DOM/焦点/浏览器行为由 test/fix-ui-p1-browser.mjs 另行覆盖。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tileLabel } from '../../public/src/constants.ts';
import { EN } from '../../public/src/i18n/en.ts';
import { ZH, applyI18n } from '../../public/src/i18n/zh.ts';
import { getLocale, setLocale, dirLabel, fanName } from '../../public/src/i18n/index.ts';
import {
  claimOfferSubtitle,
  filterReconnectSelfOptions,
  tenpaiHintsSubtitle,
} from '../../public/src/core/claim-text.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('UI-09: tileLabel 按 locale 分派 (zh 万/筒/条/東; en 1W/1D/1B/E/S/W/N/Red/Green/White)', () => {
  const prev = getLocale();
  try {
    setLocale('zh');
    assert.equal(tileLabel({ type: 'wan', value: 3 }), '3万');
    assert.equal(tileLabel({ type: 'tong', value: 7 }), '7筒');
    assert.equal(tileLabel({ type: 'tiao', value: 9 }), '9条');
    assert.equal(tileLabel({ type: 'feng', value: '東' }), '東');
    assert.equal(tileLabel({ type: 'feng', value: '白' }), '白');
    setLocale('en');
    assert.equal(tileLabel({ type: 'wan', value: 3 }), '3W');
    assert.equal(tileLabel({ type: 'tong', value: 7 }), '7D');
    assert.equal(tileLabel({ type: 'tiao', value: 9 }), '9B');
    assert.equal(tileLabel({ type: 'feng', value: '東' }), 'E');
    assert.equal(tileLabel({ type: 'feng', value: '南' }), 'S');
    assert.equal(tileLabel({ type: 'feng', value: '西' }), 'W');
    assert.equal(tileLabel({ type: 'feng', value: '北' }), 'N');
    assert.equal(tileLabel({ type: 'feng', value: '中' }), 'Red');
    assert.equal(tileLabel({ type: 'feng', value: '發' }), 'Green');
    assert.equal(tileLabel({ type: 'feng', value: '白' }), 'White');
    assert.equal(tileLabel(null), '');
    assert.equal(tileLabel({ type: 'unknown', value: 5 }), '5');
  } finally {
    setLocale(prev);
  }
});

test('UI-09: 英文听牌提示/认领副标题的牌张、方位与分隔符本地化 (zh 仍原样)', () => {
  const prev = getLocale();
  try {
    setLocale('en');
    assert.equal(
      tenpaiHintsSubtitle([
        {
          discard: { type: 'wan', value: 3 },
          waits: [
            { type: 'wan', value: 4 },
            { type: 'tong', value: 5 },
          ],
        },
      ]),
      'Discard 3W → waits 4W, 5D'
    );
    assert.equal(claimOfferSubtitle(1, { type: 'wan', value: 4 }), 'West discarded 4W');
    assert.equal(dirLabel(0), 'South');
    assert.equal(dirLabel(1), 'West');
    setLocale('zh');
    assert.equal(
      tenpaiHintsSubtitle([
        {
          discard: { type: 'wan', value: 3 },
          waits: [
            { type: 'wan', value: 4 },
            { type: 'tong', value: 5 },
          ],
        },
      ]),
      '打3万听4万、5筒'
    );
    assert.equal(claimOfferSubtitle(1, { type: 'wan', value: 4 }), '西 打出 4万');
    assert.equal(dirLabel(1), '西');
  } finally {
    setLocale(prev);
  }
});

test('UI-10: 番型展示名英文映射 (不改原数据); 未知名回退', () => {
  const prev = getLocale();
  try {
    setLocale('en');
    assert.equal(fanName('碰碰胡'), 'All pungs');
    assert.equal(fanName('三暗刻'), 'Three concealed pungs');
    assert.equal(fanName('不求人'), 'Concealed self-draw');
    assert.equal(fanName('未知番'), '未知番');
    setLocale('zh');
    assert.equal(fanName('碰碰胡'), '碰碰胡');
    for (const k of Object.keys(ZH).filter((k) => k.startsWith('fan'))) {
      assert.ok(typeof EN[k] === 'string' && EN[k].length > 0, 'EN missing ' + k);
    }
  } finally {
    setLocale(prev);
  }
});

test('NEW-001: mustDiscardOnly 重连过滤清空 canWin/ckong/addKong 但保留听牌提示且不改原对象', () => {
  const so = {
    canWin: true,
    ckong: [{ type: 'wan', value: 1 }],
    addKong: [{ type: 'tong', value: 5 }],
    tenpaiHints: [{ discard: { type: 'wan', value: 2 }, waits: [{ type: 'wan', value: 3 }] }],
  };
  const filtered = filterReconnectSelfOptions(so, true);
  assert.notEqual(filtered, so);
  assert.equal(filtered.canWin, false);
  assert.deepEqual(filtered.ckong, []);
  assert.deepEqual(filtered.addKong, []);
  assert.equal(filtered.tenpaiHints, so.tenpaiHints);
  assert.equal(so.canWin, true, '原对象不得被 mutate');
  assert.equal(so.ckong?.length, 1);
  assert.equal(filterReconnectSelfOptions(so, false), so, '非 mustDiscardOnly 原样返回');
});

test('UI-08: applyI18n 支持 data-i18n-aria (aria-label) 与 data-i18n 文本', () => {
  const fakeEl = (attrs: Record<string, string>) => ({
    textContent: '',
    attrs: { ...attrs } as Record<string, string>,
    getAttribute(n: string) {
      return this.attrs[n] ?? null;
    },
    setAttribute(n: string, v: string) {
      this.attrs[n] = v;
    },
  });
  const ariaEl = fakeEl({ 'data-i18n-aria': 'ariaMatchStatus' });
  const textEl = fakeEl({ 'data-i18n': 'docTitleGame' });
  const prevDoc = (globalThis as any).document;
  (globalThis as any).document = {
    querySelectorAll(sel: string) {
      if (sel === '[data-i18n]') return [textEl];
      if (sel === '[data-i18n-aria]') return [ariaEl];
      return [];
    },
  };
  try {
    applyI18n(EN);
    assert.equal(ariaEl.attrs['aria-label'], 'Match status');
    assert.equal(textEl.textContent, 'QUEJU · Table');
  } finally {
    (globalThis as any).document = prevDoc;
  }
});

test('P1 静态契约: 结算/重连/移动 sheet/焦点环/ipnote/绝张格/回放链接不再回退旧实现', () => {
  const gameHtml = read('public/game.html');
  const indexHtml = read('public/index.html');
  const replayHtml = read('public/replay.html');
  const ui = read('public/src/ui.ts');
  const baseCss = read('public/src/theme/base.css');
  const gameCss = read('public/src/theme/game.css');
  const lobbyCss = read('public/src/theme/lobby.css');
  const replayTs = read('public/src/replay.ts');
  // NEW-001: 重连分支确实接入 mustDiscardOnly 防御过滤
  assert.match(
    read('public/src/handlers/reconnect.ts'),
    /filterReconnectSelfOptions\(m\.selfOptions,\s*!!m\.mustDiscardOnly\)/
  );
  // UI-03: 无 4s 自动关; 关闭/重看按钮 + aria-describedby
  assert.doesNotMatch(ui, /setTimeout\(winOverlayDismiss,\s*4000\)/);
  assert.match(ui, /function dismissWinOverlay\(/);
  assert.match(gameHtml, /id="winCloseBtn"/);
  assert.match(gameHtml, /id="winReopenBtn"/);
  assert.match(gameHtml, /id="winOverlay"[^>]*aria-describedby="winInfo"/);
  // UI-04: 可见重连横幅 + 立即重试
  assert.match(gameHtml, /id="reconnectBanner"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(gameHtml, /id="reconnectRetryBtn"/);
  // UI-06: sheet tablist/tabpanel 语义
  assert.match(gameHtml, /id="sheetTabs"[^>]*role="tablist"/);
  assert.match(gameHtml, /id="sheetTabLeft"[^>]*role="tab"[^>]*aria-controls="leftPanel"/);
  assert.match(gameHtml, /id="leftPanel"[^>]*role="tabpanel"[^>]*aria-labelledby="sheetTabLeft"/);
  // UI-07: 焦点环改 outline
  assert.match(baseCss, /:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--jade-bright\)/s);
  // UI-12/13/14: ipnote 不再 fixed; 44px 触控目标
  assert.doesNotMatch(lobbyCss, /\.ipnote\s*\{[^}]*position:\s*fixed/s);
  assert.match(lobbyCss, /\.ipnote:empty/);
  assert.match(lobbyCss, /\.field\s*\{[^}]*min-height:\s*44px/s);
  assert.match(lobbyCss, /\.lobby-foot summary\s*\{[^}]*min-height:\s*44px/s);
  assert.ok(indexHtml.includes('id="ipnote"') && indexHtml.indexOf('id="ipnote"') > indexHtml.indexOf('</footer>'));
  // UI-15: 绝张格不整体 opacity .42; 字号 11px
  assert.doesNotMatch(gameCss, /\.stats-cell\.gone\s*\{[^}]*opacity:\s*0\.42/s);
  assert.match(gameCss, /\.stats-cell\.gone\s*\{[^}]*opacity:\s*1/s);
  assert.match(gameCss, /\.stats-cell \.stats-tile\s*\{[^}]*font-size:\s*var\(--fs-xs\)/s);
  // UI-11: 回放行链接与返回按钮是真元素
  assert.match(replayTs, /el\('a', 'badge row-link'\)/);
  assert.match(replayTs, /el\('button', 'back-link'/);
  // UI-08: 页面标题/静态 aria 走 i18n
  assert.match(indexHtml, /<title data-i18n="docTitleLobby">/);
  assert.match(gameHtml, /<title data-i18n="docTitleGame">/);
  assert.match(replayHtml, /<title data-i18n="docTitleReplay">/);
  assert.match(indexHtml, /data-i18n-aria="lobbyNameLabel"/);
});

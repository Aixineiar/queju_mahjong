// ============================================================
// test/r4-action-browser.mjs — 第四轮: 决策令台紧收 + “过”重绘 专项浏览器实测
// ------------------------------------------------------------
// 自起隔离端口 (默认 18884) 的 MANUAL_TEST=1 单机牌桌 + Edge headless + SwiftShader。
// 覆盖 6 视口 × { four, fourSelf, two, twoExpired, five, six, hint }；
// after 模式追加 过按钮 hover/focus/pressed/reduced 实拍与 R4 尺寸/遮挡断言。
// 用法:
//   R4_MODE=before R4_ASSERT=0 node test/r4-action-browser.mjs
//   R4_MODE=after  R4_ASSERT=1 R4_INTERACTIONS=1 node test/r4-action-browser.mjs
//   R4_VIEWS=1280x640-dpr2 (只跑某视口) / R4_OUT=... / R4_PORT=...
// ============================================================
import puppeteer from 'puppeteer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.R4_PORT || 18884);
const BASE = process.env.R4_BASE || 'http://127.0.0.1:' + PORT;
const MODE = process.env.R4_MODE || 'measure';
const TAG = process.env.R4_TAG || MODE;
const OUT = path.resolve(process.env.R4_OUT || path.join(ROOT, 'tmp', 'r4-action', TAG));
fs.mkdirSync(OUT, { recursive: true });
const EDGE =
  process.env.EDGE_PATH ||
  [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ].find((p) => fs.existsSync(p));
if (!EDGE) throw new Error('no Edge/Chrome executable');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VERBOSE = !!process.env.R4_VERBOSE;
const ASSERT = process.env.R4_ASSERT === '1';
const INTERACTIVE = process.env.R4_INTERACTIONS === '1';
const VIEW_FILTER = process.env.R4_VIEWS ? new Set(process.env.R4_VIEWS.split(',').map((s) => s.trim())) : null;
const NO_SHOTS = process.env.R4_NO_SHOTS === '1';
const FULL_SHOTS = process.env.R4_FULL_SHOTS !== '0';

const VIEWPORTS = [
  { id: '2040x1020-dpr125', w: 2040, h: 1020, dpr: 1.25, desktop: true, mobile: false },
  { id: '1280x640-dpr2', w: 1280, h: 640, dpr: 2, desktop: true, mobile: false },
  { id: '1280x800', w: 1280, h: 800, dpr: 1, desktop: true, mobile: false },
  { id: '1440x900', w: 1440, h: 900, dpr: 1, desktop: true, mobile: false },
  { id: '375x667', w: 375, h: 667, dpr: 1, desktop: false, mobile: true },
  { id: '812x375', w: 812, h: 375, dpr: 1, desktop: false, mobile: true },
];
const STATES = (process.env.R4_STATES || 'four,fourSelf,two,twoExpired,five,six,hint')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const FULL_STATE_FILTER = new Set(
  (process.env.R4_FULL_STATES || 'four,fourSelf,two,twoExpired,five,six,hint').split(',')
);
const FULL_VIEW_FILTER = process.env.R4_FULL_VIEWS
  ? new Set(process.env.R4_FULL_VIEWS.split(',').map((s) => s.trim()))
  : null;

const result = {
  mode: MODE,
  startedAt: new Date().toISOString(),
  port: PORT,
  edge: EDGE,
  checks: [],
  views: {},
  errors: [],
};
let failed = 0;
function check(name, ok, detail) {
  const d = detail === undefined ? '' : typeof detail === 'string' ? detail : JSON.stringify(detail);
  result.checks.push({ name, ok: !!ok, detail: d.slice(0, 1600) });
  if (!ok) {
    failed++;
    console.log('FAIL ' + name + ' | ' + d.slice(0, 1100));
  } else if (VERBOSE) console.log('PASS ' + name);
}
function writeResult() {
  result.failed = failed;
  result.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT, 'r4-action-' + TAG + '.json'), JSON.stringify(result, null, 1));
}
const overlaps = (a, b) =>
  !!a && !!b && a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '127.0.0.1');
  });
}
async function startServer() {
  if (!(await portFree(PORT))) throw new Error('port ' + PORT + ' busy');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'queju-r4a-'));
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      NODE_ENV: 'development',
      MANUAL_TEST: '1',
      GAME_RECORDS: '0',
      GAME_RECORDS_DIR: path.join(tmp, 'records'),
      LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    try {
      const hr = await fetch(BASE + '/health');
      if (hr.ok) {
        const html = await (await fetch(BASE + '/game.html')).text();
        if (!html.includes('actionStage')) throw new Error('stale server snapshot on ' + PORT);
        return { child, log: () => log };
      }
    } catch (e) {
      if (String(e).includes('stale server')) {
        try {
          child.kill();
        } catch {}
        throw e;
      }
    }
    await sleep(150);
  }
  try {
    child.kill();
  } catch {}
  throw new Error('server not ready: ' + log.slice(-800));
}

async function driveToPlay(page) {
  const t0 = Date.now();
  let st = null;
  while (Date.now() - t0 < 120000) {
    st = await page.evaluate(() => {
      const g = window.__gameState;
      const vis = (id) => {
        const e = document.getElementById(id);
        return !!e && getComputedStyle(e).display !== 'none' && !e.hidden;
      };
      return {
        phase: g && g.phase,
        turn: g && g.currentTurn,
        hand: window.__handState && window.__handState.myHand.length,
        roll: vis('diceCenter') && !document.getElementById('rollBtn').disabled,
        deal: vis('dealCenter') && !document.getElementById('dealBtn').disabled,
      };
    });
    if (st.phase === 'play' && st.turn === 0 && st.hand >= 14) return st;
    if (st.roll) {
      try {
        await page.click('#rollBtn');
      } catch {}
      await sleep(220);
      continue;
    }
    if (st.deal) {
      try {
        await page.click('#dealBtn');
      } catch {}
      await sleep(220);
      continue;
    }
    await sleep(200);
  }
  throw new Error('driveToPlay timeout ' + JSON.stringify(st));
}

async function installHelpers(page) {
  await page.evaluate(async () => {
    const cb = await import('/src/ui/claim-buttons.ts');
    const ui = await import('/src/ui.ts');
    window.__r4 = { cb, ui, clicks: [] };
    window.__r4Record = () => [
      { label: '胡', cls: 'win', action: 'win', onClick: () => window.__r4.clicks.push('win') },
      { label: '杠', cls: 'kong', action: 'kong', onClick: () => window.__r4.clicks.push('kong') },
      { label: '碰', cls: 'pong', action: 'pong', onClick: () => window.__r4.clicks.push('pong') },
      { label: '过', cls: 'pass', action: 'pass', onClick: () => window.__r4.clicks.push('pass') },
    ];
    window.__r4Show = (kind) => {
      const { cb, ui } = window.__r4;
      if (kind === 'four') ui.showClaimBar(cb.buildClaimOfferButtons(['win', 'kong', 'pong']), '西 打出 4万', 60000);
      else if (kind === 'fourSelf')
        ui.showClaimBar(
          cb.buildSelfOptionButtons({
            canWin: true,
            ckong: [{ type: 'wan', value: 1 }],
            addKong: [{ type: 'tong', value: 2 }],
          }),
          '摸到 3万',
          60000
        );
      else if (kind === 'two') ui.showClaimBar(cb.buildClaimOfferButtons(['pong']), '西 打出 5万', 60000);
      else if (kind === 'twoExpired') ui.showClaimBar(cb.buildClaimOfferButtons(['pong']), '西 打出 5万', 320);
      else if (kind === 'five')
        ui.showClaimBar(
          cb.buildSelfOptionButtons({
            canWin: true,
            ckong: [
              { type: 'wan', value: 1 },
              { type: 'tong', value: 9 },
            ],
            addKong: [{ type: 'tong', value: 2 }],
          }),
          '可操作 · 请选择动作',
          60000
        );
      else if (kind === 'six')
        ui.showClaimBar(
          cb.buildSelfOptionButtons({
            canWin: true,
            ckong: [
              { type: 'wan', value: 1 },
              { type: 'tong', value: 9 },
            ],
            addKong: [
              { type: 'tong', value: 2 },
              { type: 'tiao', value: 3 },
            ],
          }),
          '可操作 · 请选择动作',
          60000
        );
      else if (kind === 'hint')
        ui.showClaimBar(
          [{ label: '继续', cls: 'pass', onClick: () => ui.hideClaimBar() }],
          '打4筒听1筒 / 打1筒听4筒',
          null,
          { hintOnly: true }
        );
      else if (kind === 'record') {
        window.__r4.clicks = [];
        ui.showClaimBar(window.__r4Record(), '西 打出 5万', 60000);
      }
    };
    window.__r4Measure = () => {
      const R = (e) => {
        if (!e) return null;
        const b = e.getBoundingClientRect();
        if (b.width <= 0 || b.height <= 0) return null;
        return {
          x: +b.x.toFixed(1),
          y: +b.y.toFixed(1),
          w: +b.width.toFixed(1),
          h: +b.height.toFixed(1),
          top: +b.top.toFixed(1),
          bottom: +b.bottom.toFixed(1),
          left: +b.left.toFixed(1),
          right: +b.right.toFixed(1),
        };
      };
      const vis = (e) => {
        if (!e) return false;
        const c = getComputedStyle(e);
        const b = e.getBoundingClientRect();
        return (
          c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && b.width > 0 && b.height > 0
        );
      };
      const bar = document.getElementById('claimBar'),
        sub = document.getElementById('claimSub'),
        btnsEl = document.getElementById('claimBtns'),
        stage = document.getElementById('actionStage');
      const btns = [...document.querySelectorAll('#claimBtns button')];
      let hand = null;
      try {
        const cam = window.__sceneRefs.camera,
          hs = window.__handState.myHand;
        let x0 = 1e9,
          y0 = 1e9,
          x1 = -1e9,
          y1 = -1e9;
        for (const o of hs) {
          const geo = o.mesh.geometry;
          if (!geo.boundingBox) geo.computeBoundingBox();
          const bb = geo.boundingBox;
          for (const x of [bb.min.x, bb.max.x])
            for (const y of [bb.min.y, bb.max.y])
              for (const z of [bb.min.z, bb.max.z]) {
                const v = o.mesh.position.clone();
                v.set(x, y, z);
                v.applyMatrix4(o.mesh.matrixWorld);
                v.project(cam);
                const sx = ((v.x + 1) / 2) * innerWidth,
                  sy = ((1 - v.y) / 2) * innerHeight;
                x0 = Math.min(x0, sx);
                x1 = Math.max(x1, sx);
                y0 = Math.min(y0, sy);
                y1 = Math.max(y1, sy);
              }
        }
        hand = {
          left: +x0.toFixed(1),
          top: +y0.toFixed(1),
          right: +x1.toFixed(1),
          bottom: +y1.toFixed(1),
          w: +(x1 - x0).toFixed(1),
          h: +(y1 - y0).toFixed(1),
        };
      } catch (e) {
        hand = { error: String(e) };
      }
      const bRect = vis(bar) ? R(bar) : null;
      const sels = {
        topbar: '.topbar',
        left: '#leftPanel',
        right: '#rightPanel',
        log: '#logPanel',
        sheetTabs: '#sheetTabs',
        playRow: '#playRow',
        dockIdle: '#dockIdle',
        countdownWrap: '#countdownWrap',
        winnerBanner: '#winnerBanner',
        winnerPill: '#winnerPill',
        toast: '#toast',
        diceCenter: '#diceCenter',
        dealCenter: '#dealCenter',
        restartFloat: '#restartFloat',
      };
      const hud = {};
      for (const k of Object.keys(sels)) {
        const el = document.querySelector(sels[k]);
        hud[k] = el && vis(el) ? R(el) : null;
      }
      const ov = {};
      for (const k of Object.keys(hud)) {
        const h = hud[k];
        if (!h || !bRect) continue;
        ov[k] = !(bRect.right <= h.left || bRect.left >= h.right || bRect.bottom <= h.top || bRect.top >= h.bottom);
      }
      if (bRect && hand && !hand.error)
        ov.hand = !(
          bRect.right <= hand.left ||
          bRect.left >= hand.right ||
          bRect.bottom <= hand.top ||
          bRect.top >= hand.bottom
        );
      const btnData = btns.map((b) => {
        const r = R(b);
        const cs = getComputedStyle(b);
        let tr = null;
        try {
          const rg = document.createRange();
          rg.selectNodeContents(b.firstChild || b);
          const q = rg.getBoundingClientRect();
          tr = {
            left: +q.left.toFixed(1),
            right: +q.right.toFixed(1),
            top: +q.top.toFixed(1),
            bottom: +q.bottom.toFixed(1),
          };
        } catch {}
        const hitEl = r ? document.elementFromPoint(r.x + r.w / 2, r.y + r.h / 2) : null;
        const g = b.querySelector('.cb-glyph'),
          m = b.querySelector('.cb-mark');
        return {
          text: b.textContent,
          cls: b.className,
          action: b.dataset.action || null,
          key: b.dataset.key || null,
          ariaKeyshortcuts: b.getAttribute('aria-keyshortcuts'),
          ariaLabel: b.getAttribute('aria-label'),
          disabled: b.disabled,
          rect: r,
          fontSize: +parseFloat(cs.fontSize).toFixed(2),
          fontWeight: cs.fontWeight,
          letterSpacing: cs.letterSpacing,
          padding: cs.padding,
          borderRadius: cs.borderRadius,
          animationName: cs.animationName,
          transition: cs.transition.slice(0, 160),
          color: cs.color,
          backgroundImage: cs.backgroundImage.slice(0, 300),
          borderColor: cs.borderColor,
          boxShadow: cs.boxShadow.slice(0, 260),
          opacity: cs.opacity,
          filter: cs.filter,
          transform: cs.transform,
          outline: cs.outline,
          outlineOffset: cs.outlineOffset,
          beforeContent: getComputedStyle(b, '::before').content,
          afterContent: getComputedStyle(b, '::after').content,
          glyphContent: g ? getComputedStyle(g, '::before').content : null,
          markContent: m ? getComputedStyle(m, '::before').content : null,
          decoCount: b.querySelectorAll('[aria-hidden="true"]').length,
          labelRect: tr,
          labelClipped: !!(
            r &&
            tr &&
            (tr.left < r.left - 1 || tr.right > r.right + 1 || tr.top < r.top - 1 || tr.bottom > r.bottom + 1)
          ),
          hit: hitEl
            ? hitEl === b || b.contains(hitEl)
              ? 'self'
              : hitEl.id || (typeof hitEl.className === 'string' ? hitEl.className : '') || hitEl.tagName
            : null,
        };
      });
      const ae = document.activeElement;
      return {
        vp: [innerWidth, innerHeight],
        dpr: devicePixelRatio,
        scroll: {
          sw: document.documentElement.scrollWidth,
          sh: document.documentElement.scrollHeight,
          bw: document.body.scrollWidth,
          bh: document.body.scrollHeight,
        },
        bodyClass: document.body.className,
        stage: stage
          ? {
              rect: R(stage),
              pointerEvents: getComputedStyle(stage).pointerEvents,
              display: getComputedStyle(stage).display,
            }
          : null,
        bar: bRect,
        barInfo: bar
          ? {
              display: getComputedStyle(bar).display,
              role: bar.getAttribute('role'),
              ariaLabel: bar.getAttribute('aria-label'),
              ariaModal: bar.getAttribute('aria-modal'),
              describedby: bar.getAttribute('aria-describedby'),
              cls: bar.className,
              kicker: bar.dataset.kicker || '',
              hintonly: bar.dataset.hintonly || '',
              animationName: getComputedStyle(bar).animationName,
              pointerEvents: getComputedStyle(bar).pointerEvents,
              opacity: getComputedStyle(bar).opacity,
              filter: getComputedStyle(bar).filter,
              padding: getComputedStyle(bar).padding,
              gap: getComputedStyle(bar).gap,
              borderRadius: getComputedStyle(bar).borderRadius,
              beforeContent: getComputedStyle(bar, '::before').content,
              afterContent: getComputedStyle(bar, '::after').content,
            }
          : null,
        sub: sub
          ? {
              text: sub.textContent,
              rect: R(sub),
              fontSize: getComputedStyle(sub).fontSize,
              color: getComputedStyle(sub).color,
            }
          : null,
        btns: btnData,
        btnsInfo: btnsEl
          ? {
              count: btnsEl.dataset.count || '',
              long: btnsEl.dataset.long || '',
              many: btnsEl.dataset.many || '',
              gap: getComputedStyle(btnsEl).gap,
              flexWrap: getComputedStyle(btnsEl).flexWrap,
              width: R(btnsEl),
            }
          : null,
        active: ae
          ? {
              tag: ae.tagName,
              id: ae.id || null,
              text: (ae.textContent || '').trim().slice(0, 30),
              inBar: !!(bar && bar.contains(ae)),
            }
          : null,
        claimLive: document.getElementById('claimLive') ? document.getElementById('claimLive').textContent : null,
        playRow: {
          display: document.getElementById('playRow')
            ? getComputedStyle(document.getElementById('playRow')).display
            : null,
          shown: document.getElementById('playRow')
            ? document.getElementById('playRow').classList.contains('show')
            : false,
        },
        hud,
        overlaps: ov,
        hand,
      };
    };
    window.__r4Pick = (which) => {
      const b =
        which === 'pass'
          ? document.querySelector('#claimBtns .cb-pass')
          : document.querySelectorAll('#claimBtns button')[0];
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, w: r.width, h: r.height };
    };
  });
}

async function settle(page) {
  try {
    await page.evaluate(() => {
      try {
        document.getAnimations().forEach((a) => {
          try {
            a.finish();
          } catch {}
        });
      } catch {}
    });
  } catch {}
  await sleep(80);
}
async function measure(page) {
  return await page.evaluate(() => window.__r4Measure());
}
async function shotFull(page, vp, name) {
  if (NO_SHOTS) return null;
  const file = path.join(OUT, TAG + '-' + vp.id + '-' + name + '.png');
  await page.screenshot({ path: file, type: 'png' });
  return file;
}
async function shotCrop(page, vp, name) {
  if (NO_SHOTS) return null;
  const m = await page.evaluate(() => {
    const b = document.getElementById('claimBar').getBoundingClientRect();
    return { x: b.left, y: b.top, w: b.width, h: b.height, vw: innerWidth, vh: innerHeight };
  });
  if (!m.w) return null;
  const x = Math.max(0, Math.floor(m.x - 30));
  const y = Math.max(0, Math.floor(m.y - 30));
  const r = Math.min(m.vw, Math.ceil(m.x + m.w + 30));
  const b = Math.min(m.vh, Math.ceil(m.y + m.h + 18));
  const file = path.join(OUT, TAG + '-' + vp.id + '-' + name + '-crop.png');
  await page.screenshot({ path: file, type: 'png', clip: { x, y, width: r - x, height: b - y } });
  return file;
}
async function showState(page, kind, wait = 420) {
  await page.evaluate((k) => window.__r4Show(k), kind);
  await sleep(wait);
  await settle(page);
}
async function hide(page) {
  await page.evaluate(() => window.__r4.ui.hideClaimBar());
  await sleep(120);
}
async function waitHandNormal(page, vp) {
  let h = null;
  for (let i = 0; i < 50; i++) {
    h = await page.evaluate(() => window.__r4Measure().hand);
    if (h && !h.error && h.top > vp.h * 0.55 && h.h < vp.h * 0.25) return h;
    await sleep(300);
  }
  return h;
}

function fullShotWanted(vp, state) {
  if (!FULL_SHOTS || !FULL_STATE_FILTER.has(state)) return false;
  if (FULL_VIEW_FILTER && !FULL_VIEW_FILTER.has(vp.id)) return false;
  // before: 全六视口只拍 four/two/twoExpired; five/six 拍 4 个代表视口 (省磁盘, 其余看 crop 与 JSON)
  if (
    MODE === 'before' &&
    (state === 'five' || state === 'six') &&
    !['2040x1020-dpr125', '1280x640-dpr2', '375x667', '812x375'].includes(vp.id)
  )
    return false;
  if (MODE === 'before' && (state === 'fourSelf' || state === 'hint')) return false;
  return true;
}

function auditState(vp, state, m, expected, hintOnly = false, expired = false) {
  const tag = vp.id + ':' + state;
  const bs = m.btns || [];
  const label = bs.map((b) => b.text);
  check(
    tag + ' 可见且按钮数正确',
    !!m.bar && bs.length === expected.length && JSON.stringify(label) === JSON.stringify(expected),
    { bar: m.bar, labels: label }
  );
  if (!m.bar || !bs.length) return;
  check(tag + ' 不压手牌', !!m.hand && !m.hand.error && m.overlaps.hand === false, { bar: m.bar, hand: m.hand });
  const badHud = Object.keys(m.overlaps || {}).filter((k) => k !== 'hand' && m.overlaps[k]);
  check(tag + ' 不压关键 HUD', badHud.length === 0, {
    badHud,
    bar: m.bar,
    hud: Object.fromEntries(Object.entries(m.hud || {}).filter(([, v]) => v)),
  });
  const bottomGap = +(m.vp[1] - m.bar.bottom).toFixed(1);
  check(tag + ' 距底≥56 (不贴底)', bottomGap >= 56, bottomGap);
  const centerOff = +((m.bar.left + m.bar.right) / 2 - m.vp[0] / 2).toFixed(1);
  check(tag + ' 水平居中(±12)', Math.abs(centerOff) <= 12, centerOff);
  check(
    tag + ' 在视口内/无横向溢出',
    m.bar.left >= -0.5 &&
      m.bar.top >= -0.5 &&
      m.bar.right <= m.vp[0] + 0.5 &&
      m.bar.bottom <= m.vp[1] + 0.5 &&
      m.scroll.sw <= m.vp[0] + 1 &&
      m.scroll.bw <= m.vp[0] + 1,
    { bar: m.bar, scroll: m.scroll }
  );
  check(
    tag + ' 标签未裁切',
    bs.every((b) => b.labelClipped === false),
    bs.filter((b) => b.labelClipped).map((b) => [b.text, b.rect, b.labelRect])
  );
  check(
    tag + ' 中心命中自身',
    bs.every((b) => b.hit === 'self'),
    bs.map((b) => [b.text, b.hit])
  );
  check(
    tag + ' 装饰层3个 aria-hidden 且 glyph/mark 非 none',
    bs.every(
      (b) =>
        b.decoCount >= 3 && b.glyphContent && b.glyphContent !== 'none' && b.markContent && b.markContent !== 'none'
    ),
    bs.map((b) => [b.decoCount, b.glyphContent, b.markContent])
  );
  check(
    tag + ' 同视口按钮不重叠',
    bs.every((a, i) => bs.every((c, j) => i === j || !overlaps(a.rect, c.rect))),
    bs.map((b) => [b.text, b.rect])
  );
  if (hintOnly) {
    check(
      tag + ' hintOnly role=group/无aria-modal/不抢焦点/无快捷键',
      m.barInfo.role === 'group' &&
        m.barInfo.ariaModal === null &&
        m.barInfo.ariaLabel === '听牌提示' &&
        !!m.active &&
        m.active.inBar === false &&
        bs.every((b) => b.ariaKeyshortcuts === null && b.key === null),
      { barInfo: m.barInfo, active: m.active }
    );
    check(
      tag + ' 继续按钮玉金外观(linear-gradient 100deg) 保留',
      !!(bs[0] && bs[0].backgroundImage.includes('linear-gradient(100deg')) && bs[0].glyphContent !== null,
      bs[0] && bs[0].backgroundImage.slice(0, 120)
    );
  } else {
    check(
      tag + ' role=alertdialog / aria-modal=false / aria-label=操作选择',
      m.barInfo.role === 'alertdialog' &&
        m.barInfo.ariaModal === 'false' &&
        m.barInfo.ariaLabel === '操作选择' &&
        m.barInfo.describedby === 'claimSub',
      m.barInfo
    );
    const expKeys = bs.map((b, i) => (i === bs.length - 1 ? i + 1 + ' Escape' : String(i + 1)));
    check(
      tag + ' aria-keyshortcuts=1..n/Esc',
      JSON.stringify(bs.map((b) => b.ariaKeyshortcuts)) === JSON.stringify(expKeys),
      bs.map((b) => b.ariaKeyshortcuts)
    );
    check(
      tag + ' aria-label=按钮文案',
      bs.every((b) => b.ariaLabel === b.text),
      bs.map((b) => [b.text, b.ariaLabel])
    );
    if (!expired) {
      check(tag + ' 自动聚焦首选', !!m.active && m.active.inBar === true && m.active.text === bs[0].text, m.active);
      check(
        tag + ' live 含动作列表',
        !!m.claimLive && m.claimLive.includes(bs.map((b) => b.text).join(' / ')),
        m.claimLive
      );
    }
  }
}

function assertViewport(vp, V) {
  const st = V.states;
  const four = st.four,
    two = st.two,
    exp = st.twoExpired;
  const w = (m) => (m && m.bar ? m.bar.w : 0);
  const h = (m) => (m && m.bar ? m.bar.h : 0);
  check(vp.id + ': 两按钮舞台 ≤ 四按钮舞台 60%', w(two) > 0 && w(four) > 0 && w(two) <= w(four) * 0.6 + 0.5, {
    two: w(two),
    four: w(four),
    ratio: +(w(two) / w(four)).toFixed(3),
  });
  if (vp.id === '1280x640-dpr2')
    check('1280x640 四按钮舞台 ≤540×106', w(four) <= 540 && h(four) <= 106, { w: w(four), h: h(four) });
  if (vp.id === '2040x1020-dpr125')
    check('2040x1020 四按钮舞台 ≤600×114', w(four) <= 600 && h(four) <= 114, { w: w(four), h: h(four) });
  if (vp.desktop) {
    const small = two.btns.filter((b) =>
      b.action === 'pass'
        ? !(b.rect.w >= 76 && b.rect.w <= 108 && b.rect.h >= 54 && b.rect.h <= 64)
        : !(b.rect.w >= 108 && b.rect.w <= 150 && b.rect.h >= 64 && b.rect.h <= 72)
    );
    check(
      vp.id + ': 两按钮态主按钮 108–150×64–72 / 过 76–108×54–64',
      small.length === 0,
      two.btns.map((b) => [b.text, b.action, b.rect.w, b.rect.h])
    );
    const fsz = two.btns.filter((b) => b.action !== 'pass' && b.fontSize < 24);
    check(
      vp.id + ': 两按钮主标签字号 ≥24',
      fsz.length === 0,
      two.btns.map((b) => [b.text, b.fontSize])
    );
    const all = Object.values(st).flatMap((m) => m.btns || []);
    const tooSmall = all.filter((b) => !(b.rect.w >= 56 && b.rect.h >= 52));
    check(
      vp.id + ': 桌面所有状态按钮 ≥56×52',
      tooSmall.length === 0,
      tooSmall.map((b) => [b.text, b.rect.w, b.rect.h])
    );
  } else {
    const all = Object.values(st).flatMap((m) => m.btns || []);
    const tooSmall = all.filter((b) => !(b.rect.w >= 56 && b.rect.h >= 56));
    check(
      vp.id + ': 移动所有状态按钮 ≥56×56',
      tooSmall.length === 0,
      tooSmall.map((b) => [b.text, b.rect.w, b.rect.h])
    );
    check(
      vp.id + ': 两按钮舞台未拉满 (≤ 85% 视口宽, 且 ≤ 四按钮 75%)',
      w(two) <= vp.w * 0.85 && w(two) <= w(four) * 0.75,
      { two: w(two), four: w(four), vw: vp.w }
    );
    const fourFull = st.four.btns;
    const over = fourFull.filter((b) => b.rect.left < 0 || b.rect.right > vp.w);
    check(vp.id + ': 四按钮不溢出', over.length === 0 && st.four.scroll.sw <= vp.w + 1, {
      bar: st.four.bar,
      over: over.length,
    });
  }
  // 过期态
  check(
    vp.id + ': 过期态仍展示(show+expired), 两按钮全部 disabled, 文案含 0s',
    exp.bar !== null &&
      exp.barInfo.cls.includes('expired') &&
      exp.barInfo.cls.includes('show') &&
      exp.btns.length === 2 &&
      exp.btns.every((b) => b.disabled === true) &&
      /[（(]0s[）)]/.test(exp.sub && exp.sub.text),
    { cls: exp.barInfo.cls, dis: exp.btns.map((b) => b.disabled), sub: exp.sub && exp.sub.text }
  );
  const near = (a, b) => Math.abs(a - b) <= 0.6;
  const geoOK =
    near(exp.bar.w, two.bar.w) &&
    near(exp.bar.h, two.bar.h) &&
    near(exp.bar.left, two.bar.left) &&
    exp.btns.length === two.btns.length &&
    exp.btns.every(
      (b, i) =>
        near(b.rect.x, two.btns[i].rect.x) &&
        near(b.rect.w, two.btns[i].rect.w) &&
        near(b.rect.h, two.btns[i].rect.h) &&
        near(b.rect.y, two.btns[i].rect.y)
    );
  check(vp.id + ': 过期态几何与激活态一致 (不缩跳, ±0.6px)', geoOK, {
    active: two.bar,
    expired: exp.bar,
    ab: two.btns.map((b) => b.rect),
    eb: exp.btns.map((b) => b.rect),
  });
  // 过重绘: 不再是旧深灰椭圆+大箭头+PASS
  const passA = two.btns.find((b) => b.action === 'pass'),
    passE = exp.btns.find((b) => b.action === 'pass');
  check(
    vp.id + ': 过已重绘(非旧椭圆/大箭头/PASS)',
    !!passA &&
      passA.borderRadius !== '999px' &&
      passA.glyphContent !== '"→"' &&
      passA.markContent !== '"PASS"' &&
      !passA.backgroundImage.includes('rgb(51, 50, 59)') &&
      !!passE &&
      passE.color === passA.color,
    {
      r: passA && passA.borderRadius,
      glyph: passA && passA.glyphContent,
      mark: passA && passA.markContent,
      bg: passA && passA.backgroundImage.slice(0, 120),
    }
  );
  // after 交互态实拍断言
  if (INTERACTIVE && V.interactions) {
    const it = V.interactions;
    if (it.hover)
      check(
        vp.id + ': 过 hover 可见变化(transform/filter/bg)',
        it.hover.btns.find((b) => b.action === 'pass').transform !==
          two.btns.find((b) => b.action === 'pass').transform &&
          it.hover.btns.find((b) => b.action === 'pass').filter !== 'none',
        { tr: it.hover.btns.find((b) => b.action === 'pass').transform }
      );
    if (it.focus)
      check(
        vp.id + ': 过 focus-visible 清晰(outline>=2px)',
        it.focus.text === '过' && parseFloat(it.focus.activeOut) >= 2 && it.focus.activeOutStyle !== 'none',
        it.focus
      );
    if (it.pressed)
      check(
        vp.id + ': 过 pressed 有按压变化',
        it.pressed.pass.transform !== 'none' &&
          it.pressed.pass.transform !== two.btns.find((b) => b.action === 'pass').transform &&
          it.pressed.isActive === true,
        it.pressed
      );
    if (it.reduced)
      check(
        vp.id + ': reduced-motion 关动画且过立即可见',
        it.reduced.barInfo.animationName === 'none' &&
          it.reduced.btns.every((b) => b.animationName === 'none') &&
          it.reduced.barInfo.opacity === '1',
        { barAnim: it.reduced.barInfo.animationName, opacity: it.reduced.barInfo.opacity }
      );
  }
}

async function runViewport(browser, vp) {
  console.log('=== ' + vp.id + ' (' + MODE + ')');
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errs.push('console.error: ' + m.text().slice(0, 300));
  });
  await page.setViewport({
    width: vp.w,
    height: vp.h,
    deviceScaleFactor: vp.dpr,
    isMobile: vp.mobile,
    hasTouch: vp.mobile,
  });
  await page.evaluateOnNewDocument(() => {
    try {
      localStorage.setItem('mj_locale', 'zh');
      localStorage.setItem('mj_speed', '2');
      localStorage.removeItem('mj_ui_left');
      localStorage.removeItem('mj_ui_right');
    } catch {}
    const _si = window.setInterval.bind(window);
    window.__r4intervals = [];
    window.setInterval = function (fn, ms, ...a) {
      const id = _si(fn, ms, ...a);
      window.__r4intervals.push(id);
      return id;
    };
    const _st = window.setTimeout.bind(window);
    window.__r4timeouts = [];
    window.setTimeout = function (fn, ms, ...a) {
      const id = _st(fn, ms, ...a);
      window.__r4timeouts.push(id);
      return id;
    };
  });
  await page.goto(BASE + '/game.html?mode=single&seat=0&name=' + encodeURIComponent('R4Action') + '&dbg=1', {
    waitUntil: 'domcontentloaded',
    timeout: 90000,
  });
  await page.waitForFunction(
    () =>
      !!window.__gameState &&
      !!window.__handState &&
      !!window.__sceneRefs?.camera &&
      window.__sceneRefs?._warmupDone === true,
    { timeout: 90000 }
  );
  await driveToPlay(page);
  await sleep(700);
  await page.evaluate(() => {
    for (const id of window.__r4intervals || []) clearInterval(id);
    window.__r4intervals = [];
    for (const id of window.__r4timeouts || []) clearTimeout(id);
    window.__r4timeouts = [];
    const t = document.getElementById('toast');
    if (t) t.classList.remove('show');
  });
  await page.evaluate(async () => {
    const ui = await import('/src/ui.ts');
    ui.hideClaimBar();
  });
  await sleep(150);
  await installHelpers(page);
  const handReady = await waitHandNormal(page, vp);
  const V = { viewport: vp, states: {}, interactions: null, handSettled: handReady };
  result.views[vp.id] = V;
  check(
    vp.id + ': 手牌 bbox 已落定',
    !!handReady && !handReady.error && handReady.top > vp.h * 0.55 && handReady.h < vp.h * 0.25,
    handReady
  );
  try {
    for (const stName of STATES) {
      const wait = stName === 'twoExpired' ? 760 : 420;
      await showState(page, stName, wait);
      const m = await measure(page);
      V.states[stName] = m;
      const expected =
        stName === 'four'
          ? ['胡', '杠', '碰', '过']
          : stName === 'fourSelf'
            ? ['自摸胡', '暗杠1万', '续杠2筒', '过']
            : stName === 'two' || stName === 'twoExpired'
              ? ['碰', '过']
              : stName === 'five'
                ? ['自摸胡', '暗杠1万', '暗杠9筒', '续杠2筒', '过']
                : stName === 'six'
                  ? ['自摸胡', '暗杠1万', '暗杠9筒', '续杠2筒', '续杠3条', '过']
                  : ['继续'];
      auditState(vp, stName, m, expected, stName === 'hint', stName === 'twoExpired');
      if (fullShotWanted(vp, stName)) await shotFull(page, vp, stName);
      await shotCrop(page, vp, stName);
      await hide(page);
    }
    if (INTERACTIVE && (vp.id === '1280x640-dpr2' || vp.id === '2040x1020-dpr125')) {
      const it = {};
      V.interactions = it;
      // hover on pass
      await showState(page, 'two', 420);
      let pt = await page.evaluate(() => window.__r4Pick('pass'));
      await page.mouse.move(pt.x, pt.y);
      await sleep(320);
      await settle(page);
      it.hover = await measure(page);
      if (!NO_SHOTS) {
        await shotFull(page, vp, 'pass-hover');
        await shotCrop(page, vp, 'pass-hover');
      }
      await page.mouse.move(2, 2);
      await sleep(120);
      await hide(page);
      // focus-visible on pass via Tab from the auto-focused first button
      await showState(page, 'two', 260);
      await page.keyboard.press('Tab');
      await sleep(140);
      it.focusM = await measure(page);
      it.focus = await page.evaluate(() => {
        const a = document.activeElement;
        const cs = getComputedStyle(a);
        return {
          text: (a.textContent || '').trim(),
          tag: a.tagName,
          out: cs.outline,
          activeOut: parseFloat(cs.outlineWidth),
          activeOutStyle: cs.outlineStyle,
          outColor: cs.outlineColor,
          offset: cs.outlineOffset,
          shadow: cs.boxShadow.slice(0, 200),
        };
      });
      if (!NO_SHOTS) {
        await shotFull(page, vp, 'pass-focus');
        await shotCrop(page, vp, 'pass-focus');
      }
      await hide(page);
      // pressed on pass
      await showState(page, 'two', 260);
      pt = await page.evaluate(() => window.__r4Pick('pass'));
      await page.mouse.move(pt.x, pt.y);
      await sleep(260);
      await page.mouse.down();
      await sleep(200);
      it.pressed = await page.evaluate(() => {
        const b = document.querySelector('#claimBtns .cb-pass');
        const cs = getComputedStyle(b);
        return {
          pass: {
            transform: cs.transform,
            filter: cs.filter,
            boxShadow: cs.boxShadow.slice(0, 260),
            bg: cs.backgroundImage.slice(0, 200),
          },
          isActive: b.matches(':active'),
          hover: b.matches(':hover'),
        };
      });
      if (!NO_SHOTS) {
        await shotFull(page, vp, 'pass-pressed');
        await shotCrop(page, vp, 'pass-pressed');
      }
      await page.mouse.up();
      await sleep(120);
      await hide(page);
      // reduced motion
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      await sleep(120);
      await showState(page, 'two', 220);
      it.reduced = await measure(page);
      if (!NO_SHOTS) {
        await shotFull(page, vp, 'pass-reduced');
        await shotCrop(page, vp, 'pass-reduced');
      }
      await hide(page);
      await page.emulateMediaFeatures([]);
      await sleep(100);
    }
    if (ASSERT) assertViewport(vp, V);
    check(vp.id + ': 无 pageerror/console.error', errs.length === 0, errs.slice(0, 6));
    V.errors = errs.slice();
  } catch (e) {
    V.error = String((e && e.stack) || e);
    check(vp.id + ': 流程异常', false, V.error.slice(0, 1200));
  } finally {
    try {
      await page.close();
    } catch {}
  }
  writeResult();
  console.log('  done ' + vp.id + ' (checks=' + result.checks.length + ', failed=' + failed + ')');
}

async function main() {
  let server = null;
  if (!process.env.R4_BASE) server = await startServer();
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: EDGE,
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'queju-r4a-br-')),
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--hide-scrollbars',
      '--force-color-profile=srgb',
      '--mute-audio',
    ],
  });
  try {
    const views = VIEWPORTS.filter((v) => !VIEW_FILTER || VIEW_FILTER.has(v.id));
    for (const vp of views) await runViewport(browser, vp);
  } finally {
    try {
      await browser.close();
    } catch {}
    try {
      if (server) server.child.kill();
    } catch {}
  }
  writeResult();
  console.log(
    'SUMMARY ' +
      JSON.stringify({
        mode: MODE,
        tag: TAG,
        total: result.checks.length,
        failed,
        views: Object.keys(result.views),
        out: OUT,
        errors: result.errors.length,
      })
  );
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error('FATAL', (e && e.stack) || e);
  result.errors.push(String((e && e.stack) || e));
  writeResult();
  process.exit(1);
});

// ============================================================
// test/fix-ui-p1-browser.mjs — repair-ui P1 UI 自测浏览器脚本 (非独立验证)
// ------------------------------------------------------------
// 需要先手动启动隔离端口服务端 (MANUAL_TEST=1)：
//   $env:PORT='18175'; $env:NODE_ENV='development'; $env:MANUAL_TEST='1'; node server.ts
// 再运行: node test/fix-ui-p1-browser.mjs  (可用 P1_UI_PORT / P1_UI_BASE 覆盖)
// 覆盖: 大厅 390/360 首屏+触控、焦点环、UI-12 保留选座/冲突提示、en aria/title；
//       manual-pong: 重连可见横幅+立即重试、NEW-003 提示条不抢焦点、P0 限时条不变、
//       UI-03 结算久留/关闭/重看/Esc、UI-06 移动 sheet 焦点/Esc/键盘、UI-07 act-primary；
//       manual-self-win en: UI-08 静态 aria/title、UI-09 英文牌张/统计、UI-15 对比度；
//       replay: UI-10/11 英文列表/详情、Tab/Enter 打开与返回、toast/caption/scope。
// ============================================================
/* global localStorage, sessionStorage, getComputedStyle */
import puppeteer from 'puppeteer';
import WebSocket from 'ws';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.P1_UI_PORT || 18175);
const BASE = process.env.P1_UI_BASE || `http://127.0.0.1:${PORT}`;
const WS_BASE = BASE.replace(/^http/, 'ws');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT = process.env.P1_UI_OUT || path.join(ROOT, 'tmp', 'fix-ui-p1-browser-result.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const startedAt = new Date().toISOString();
const checks = [];
let failures = 0;
const allErrors = [];

function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: detail === undefined ? '' : detail });
  if (ok) console.log('PASS', name);
  else {
    failures++;
    console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail));
  }
}

async function waitFor(fn, timeout = 20000, step = 100, label = '') {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = String((e && e.stack) || e);
    }
    await sleep(step);
  }
  throw new Error('waitFor timeout ' + label + ' last=' + JSON.stringify(last));
}
function makeRoomCode() {
  return 'Q' + Math.random().toString(36).slice(2, 6).toUpperCase();
}

class Bot {
  constructor(room, seat, name) {
    this.room = room;
    this.seat = seat;
    this.name = name;
    this.seq = 0;
    this.last = {};
    this.ws = null;
    this.token = null;
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(WS_BASE + '/?room=' + encodeURIComponent(this.room));
      this.ws.on('open', () => {
        this.send({ type: 'join', seat: this.seat, name: this.name, playerId: 'p1ui-' + this.seat + '-' + Date.now() });
        resolve(this);
      });
      this.ws.on('error', reject);
      this.ws.on('message', (data) => {
        let m;
        try {
          m = JSON.parse(data.toString());
        } catch {
          return;
        }
        this.last[m.type] = m;
        if (m.type === 'welcome' && m.seatToken) this.token = m.seatToken;
        if (this.onMessage) this.onMessage(m);
      });
    });
  }
  send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ ...obj, seq: ++this.seq }));
  }
  close() {
    try {
      this.ws && this.ws.close();
    } catch {}
  }
}

async function findRoomWithDealer0() {
  for (let k = 1; k <= 20; k++) {
    const room = makeRoomCode();
    const bots = [0, 1, 2, 3].map((s) => new Bot(room, s, 'P1UI' + s));
    for (const b of bots) {
      b.onMessage = (m) => {
        if (m.type === 'diceTurn' && m.seat === b.seat) setTimeout(() => b.send({ type: 'rollDice' }), 25);
      };
      await b.connect();
    }
    const t0 = Date.now();
    while (Date.now() - t0 < 25000) {
      const ph = bots[0].last.phase;
      if (ph && ph.phase === 'deal') break;
      await sleep(80);
    }
    const dealer = bots[0].last.phase ? bots[0].last.phase.dealer : undefined;
    if (dealer === 0) {
      const token = bots[0].token;
      bots[0].close();
      console.log('room with dealer=0:', room, 'attempts', k);
      return { room, bots: bots.slice(1), token, attempts: k };
    }
    bots.forEach((b) => b.close());
    await sleep(120);
  }
  throw new Error('no dealer=0 room in 20 attempts');
}

function wireBots(bots) {
  for (const bot of bots) {
    bot.hand = new Map();
    bot.onMessage = (m) => {
      if (m.type === 'deal' && m.toSeat === bot.seat && m.tile) bot.hand.set(m.tile.id, m.tile);
      if (m.type === 'drawBc' && m.bySeat === bot.seat && m.tile) bot.hand.set(m.tile.id, m.tile);
      if (m.type === 'diceTurn' && m.seat === bot.seat) setTimeout(() => bot.send({ type: 'rollDice' }), 30);
      if (m.type === 'claimOffer') setTimeout(() => bot.send({ type: 'claim', action: 'pass' }), 200);
      if (m.type === 'meldBc' && m.seat === bot.seat && !m.upgrade) {
        const n = m.kind === 'ckong' ? m.tiles.length : m.tiles.length - 1;
        for (const t of m.tiles.slice(0, n)) bot.hand.delete(t.id);
      }
      if (m.type === 'turnChange' && m.seat === bot.seat) {
        setTimeout(() => {
          const arr = [...bot.hand.values()];
          let pick = bot.wantDiscard ? arr.find(bot.wantDiscard) : null;
          if (!pick) pick = arr[arr.length - 1] || arr[0];
          if (pick) {
            bot.hand.delete(pick.id);
            bot.send({ type: 'discard', tileId: pick.id });
          }
        }, 320);
      }
    };
  }
}

let browser;
async function launchBrowser() {
  browser = await puppeteer.launch({
    headless: true,
    executablePath: EDGE,
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'queju-p1ui-edge-')),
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
}

async function newUiPage({ locale = 'zh', token = null, w = 1280, h = 800, mobile = false } = {}) {
  const page = await browser.newPage();
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1, isMobile: !!mobile, hasTouch: !!mobile });
  page.__errors = [];
  page.on('pageerror', (e) => {
    page.__errors.push('pageerror: ' + e.message);
    allErrors.push('pageerror: ' + e.message);
  });
  page.on('console', (m) => {
    if (m.type() === 'error') {
      page.__errors.push('console.error: ' + m.text());
      allErrors.push('console.error: ' + m.text());
    }
  });
  await page.evaluateOnNewDocument(
    (cfg) => {
      try {
        localStorage.setItem('mj_locale', cfg.locale);
      } catch {}
      if (cfg.token) {
        try {
          sessionStorage.setItem('mj_seat_token_session', cfg.token);
        } catch {}
      }
      const O = window.WebSocket;
      window.WebSocket = class extends O {
        constructor(...a) {
          super(...a);
          window.__lastWS = this;
        }
      };
    },
    { locale, token }
  );
  return page;
}

async function openLobby({ locale = 'zh', w = 1280, h = 800, mobile = false } = {}) {
  const page = await newUiPage({ locale, w, h, mobile });
  await page.goto(BASE + '/index.html', { waitUntil: 'load', timeout: 60000 });
  await sleep(400);
  return page;
}

async function openGame(room, token, { locale = 'zh', w = 1280, h = 800, mobile = false } = {}) {
  const page = await newUiPage({ locale, token, w, h, mobile });
  await page.goto(BASE + '/game.html?seat=0&name=' + encodeURIComponent('P1UI0') + '&room=' + room + '&dbg=1', {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  return page;
}

async function pageState(page) {
  return await page.evaluate(() => {
    const gs = window.__gameState;
    const hs = window.__handState;
    const bar = document.getElementById('claimBar');
    const ae = document.activeElement;
    const inClaim = !!(ae && ae.closest && ae.closest('#claimBar'));
    return {
      phase: gs?.phase,
      turn: gs?.currentTurn,
      dealer: gs?.dealerSeat,
      hand: hs?.myHand?.length,
      deal: !!document.getElementById('dealCenter')?.classList.contains('show'),
      dealDisabled: document.getElementById('dealBtn')?.disabled,
      testBtn:
        !!document.getElementById('testDealBtn') &&
        getComputedStyle(document.getElementById('testDealBtn')).display !== 'none',
      playRow: !!document.getElementById('playRow')?.classList.contains('show'),
      claimShown: !!bar?.classList.contains('show'),
      claimRole: bar?.getAttribute('role'),
      claimSub: document.getElementById('claimSub')?.textContent,
      claimBtns: [...document.querySelectorAll('#claimBtns button')].map((b) => ({
        text: b.textContent,
        disabled: b.disabled,
        ks: b.getAttribute('aria-keyshortcuts'),
      })),
      claimLive: document.getElementById('claimLive')?.textContent,
      active: ae ? ae.id || ae.tagName : null,
      activeText: ae ? (ae.textContent || '').trim().slice(0, 30) : '',
      inClaim,
      countdownShown: !!document.getElementById('countdownWrap')?.classList.contains('show'),
      countdownText: document.getElementById('countdownText')?.textContent,
      dialogOpen: !!document.querySelector('dialog[open]'),
      toast: document.getElementById('toast')?.textContent,
    };
  });
}

async function testDeal(page, scenario) {
  await waitFor(
    async () => {
      const s = await pageState(page);
      return s.deal && !s.dealDisabled && s.testBtn;
    },
    45000,
    150,
    'dealCenter visible'
  );
  await page.select('#testScenarioSelect', scenario);
  await sleep(120);
  await page.click('#testDealBtn');
}

async function pickAndDiscard(page, pred) {
  const idx = await page.evaluate((src) => {
    // eslint-disable-next-line no-new-func
    const f = new Function('o', 'return (' + src + ')(o)');
    return window.__handState.myHand.findIndex(f);
  }, pred.toString());
  if (idx < 0) throw new Error('tile not found for discard: ' + pred.toString());
  await page.evaluate(() => {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  });
  for (let i = 0; i <= idx; i++) {
    await page.keyboard.press('ArrowRight');
    await sleep(55);
  }
  const echo = await page.evaluate(() => document.getElementById('selectionEcho').textContent);
  await sleep(150);
  await page.keyboard.press('Enter');
  return { idx, echo };
}

async function scenarioLobby() {
  console.log('--- lobby ---');
  for (const [w, h] of [
    [390, 844],
    [360, 800],
  ]) {
    const page = await openLobby({ locale: 'zh', w, h, mobile: true });
    const m = await page.evaluate(() => {
      const r = (sel) => {
        const e = document.querySelector(sel);
        if (!e) return null;
        const b = e.getBoundingClientRect();
        return {
          x: Math.round(b.x),
          y: Math.round(b.y),
          w: Math.round(b.width),
          h: Math.round(b.height),
          bottom: Math.round(b.bottom),
        };
      };
      const vis = (e) => {
        const c = getComputedStyle(e),
          b = e.getBoundingClientRect();
        return c.display !== 'none' && c.visibility !== 'hidden' && b.width > 0 && b.height > 0;
      };
      const inter = [...document.querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex]')]
        .filter(vis)
        .map((e) => ({
          tag: e.tagName,
          id: e.id || '',
          text: (e.textContent || e.value || '').trim().replace(/\s+/g, ' ').slice(0, 24),
          h: Math.round(e.getBoundingClientRect().height),
          w: Math.round(e.getBoundingClientRect().width),
          tab: e.tabIndex,
          dis: !!e.disabled,
        }));
      const ip = document.getElementById('ipnote');
      return {
        inner: [innerWidth, innerHeight],
        scrollHeight: document.documentElement.scrollHeight,
        footer: r('.lobby-foot'),
        ipnote: r('#ipnote'),
        ipnoteDisplay: ip ? getComputedStyle(ip).display : null,
        summaryH: r('.lobby-foot summary')?.h,
        replayH: r('.lobby-foot .hint a')?.h,
        small44: inter.filter((x) => !x.dis && x.h < 44),
        inter,
      };
    });
    check(`UI-14 ${w}x${h} 首屏不滚动 (scrollHeight<=innerHeight)`, m.scrollHeight <= m.inner[1], {
      scrollHeight: m.scrollHeight,
      innerHeight: m.inner[1],
    });
    check(`UI-14 ${w}x${h} 所有可交互项高度>=44`, m.small44.length === 0, m.small44);
    check(`UI-14 ${w}x${h} summary/replay 链接高度>=44`, m.summaryH >= 44 && m.replayH >= 44, {
      summaryH: m.summaryH,
      replayH: m.replayH,
    });
    check(
      `UI-13 ${w}x${h} ipnote 不在 fixed 重叠区 (empty display:none)`,
      m.ipnoteDisplay === 'none' && (!m.ipnote || m.ipnote.h === 0),
      { ipnoteDisplay: m.ipnoteDisplay, ipnote: m.ipnote }
    );
    check(`UI-13 ${w}x${h} footer 在首屏内`, m.footer && m.footer.bottom <= m.inner[1], {
      footer: m.footer,
      inner: m.inner,
    });
    await page.close();
  }

  // UI-07 focus ring + UI-12 guaranteed seat retention on create room
  let page = await openLobby({ locale: 'zh' });
  await page.click('#seats button.seat');
  await sleep(60);
  await page.keyboard.press('Tab');
  await page.keyboard.down('Shift');
  await page.keyboard.press('Tab');
  await page.keyboard.up('Shift');
  const fr = await page.evaluate(() => {
    const e = document.activeElement;
    const cs = getComputedStyle(e);
    return {
      tag: e?.tagName,
      cls: e?.className,
      fv: e?.matches(':focus-visible'),
      outlineWidth: cs.outlineWidth,
      outlineStyle: cs.outlineStyle,
      outlineColor: cs.outlineColor,
      boxShadow: cs.boxShadow,
      me: e?.classList?.contains('me'),
    };
  });
  check(
    'UI-07 选中座位键盘聚焦仍有独立 outline 焦点指示',
    fr.me === true && fr.fv === true && fr.outlineStyle === 'solid' && parseFloat(fr.outlineWidth) >= 2,
    fr
  );
  await page.type('#name', '南家阿明');
  await page.click('#roomCreate');
  await sleep(900);
  const create = await page.evaluate(() => ({
    room: document.querySelector('#roomInput').value,
    me: document.querySelectorAll('#seats .seat.me').length,
    go: document.querySelector('#go').disabled,
    tip: document.querySelector('#tip').textContent,
  }));
  check(
    'UI-12 创建房间后已选座位保留/主按钮可用/提示带新房间码',
    create.me === 1 && create.go === false && create.room.length > 0 && create.tip.includes(create.room),
    create
  );
  await page.close();

  // UI-12 occupied-seat conflict (预占座房间 → 输入房间码)
  const conflictRoom = makeRoomCode();
  const occupant = new Bot(conflictRoom, 0, '占座者');
  await occupant.connect();
  await sleep(150);
  page = await openLobby({ locale: 'zh' });
  await page.type('#name', '南家阿明');
  await page.click('#seats button.seat');
  await sleep(60);
  await page.type('#roomInput', conflictRoom);
  await sleep(850);
  const conflict = await page.evaluate(() => ({
    me: document.querySelectorAll('#seats .seat.me').length,
    go: document.querySelector('#go').disabled,
    tip: document.querySelector('#tip').textContent,
    activeTag: document.activeElement?.tagName,
    activeText: (document.activeElement?.textContent || '').trim(),
    activeInSeats: !!document.activeElement?.closest('#seats'),
  }));
  check(
    'UI-12 占座冲突: 清座 + 明确“南位已被占用”文案 + 焦点移到可选座位',
    conflict.me === 0 &&
      conflict.go === true &&
      conflict.tip.includes('南位已被占用') &&
      conflict.activeInSeats === true &&
      conflict.activeTag === 'BUTTON',
    conflict
  );
  await page.click('#seats button.seat:not([disabled])');
  await sleep(80);
  const reseat = await page.evaluate(() => ({
    me: document.querySelectorAll('#seats .seat.me').length,
    go: document.querySelector('#go').disabled,
    tip: document.querySelector('#tip').textContent,
  }));
  check(
    'UI-12 重选座位后提示恢复联机文案且主按钮可用',
    reseat.me === 1 && reseat.go === false && reseat.tip.includes(conflictRoom),
    reseat
  );
  await page.click('#roomCreate');
  await sleep(900);
  const create2 = await page.evaluate(() => ({
    room: document.querySelector('#roomInput').value,
    me: document.querySelectorAll('#seats .seat.me').length,
    go: document.querySelector('#go').disabled,
    tip: document.querySelector('#tip').textContent,
  }));
  check(
    'UI-12 冲突重选后再创建房间仍保留座位',
    create2.me === 1 && create2.go === false && create2.room !== conflictRoom,
    create2
  );
  occupant.close();
  await page.close();

  // UI-08 English lobby aria/title
  page = await openLobby({ locale: 'en' });
  const en = await page.evaluate(() => {
    const cn = [];
    for (const el of document.querySelectorAll('*'))
      for (const a of ['aria-label', 'title']) {
        const v = el.getAttribute(a);
        if (v && /[\u4e00-\u9fff]/.test(v) && !el.closest('script')) cn.push({ tag: el.tagName, id: el.id, a, v });
      }
    return {
      lang: document.documentElement.lang,
      title: document.title,
      cn,
      nameAria: document.getElementById('name')?.getAttribute('aria-label'),
      seatsAria: document.getElementById('seats')?.getAttribute('aria-label'),
      placeholders: [...document.querySelectorAll('input')].map((i) => i.placeholder),
    };
  });
  check(
    'UI-08 英文大厅 lang/title/aria-label 无中文',
    en.lang === 'en' &&
      en.title === 'QUEJU · Lounge' &&
      en.cn.length === 0 &&
      en.nameAria === 'Your name' &&
      en.seatsAria.startsWith('Pick a seat'),
    en
  );
  await page.close();
}

async function scenarioPongDesktop() {
  console.log('--- manual-pong desktop: UI-04 / NEW-003 / P0 regression / UI-03 / UI-06 / UI-07 ---');
  const R = await findRoomWithDealer0();
  wireBots(R.bots);
  R.bots[0].wantDiscard = (t) => t.type === 'wan' && Number(t.value) === 4;
  const page = await openGame(R.room, R.token, { locale: 'zh', w: 1280, h: 800 });
  try {
    await waitFor(
      async () => {
        const s = await pageState(page);
        return s.deal && s.phase === 'deal';
      },
      45000,
      200,
      'browser joined & deal'
    );

    // ===== UI-04 可见重连横幅 + 立即重试 =====
    await waitFor(
      () => page.evaluate(() => !!(window.__lastWS && window.__lastWS.readyState === 1)),
      5000,
      50,
      'ws open'
    );
    await page.evaluate(() => window.__lastWS.close(4000));
    const banner = await waitFor(
      async () => {
        const b = await page.evaluate(() => {
          const e = document.getElementById('reconnectBanner');
          const r = e.getBoundingClientRect();
          return {
            hidden: e.hidden,
            display: getComputedStyle(e).display,
            text: document.getElementById('reconnectText').textContent,
            role: e.getAttribute('role'),
            live: e.getAttribute('aria-live'),
            h: Math.round(r.height),
            w: Math.round(r.width),
          };
        });
        return !b.hidden && b.h > 0 && b.w > 0 ? b : null;
      },
      2500,
      25,
      'reconnect banner visible'
    );
    check(
      'UI-04 异常断线后出现可见重连横幅(非隐藏 loader), 含倒计时/次数/status 语义',
      /1 秒后重试/.test(banner.text) &&
        /第 1 次/.test(banner.text) &&
        banner.role === 'status' &&
        banner.live === 'polite',
      banner
    );
    await page.evaluate(() => document.getElementById('reconnectRetryBtn').click());
    await waitFor(
      () => page.evaluate(() => document.getElementById('reconnectBanner').hidden === true),
      5000,
      60,
      'banner hidden after immediate retry'
    );
    await waitFor(
      () =>
        page.evaluate(
          () =>
            window.__lastWS &&
            window.__lastWS.readyState === 1 &&
            document.getElementById('dealCenter')?.classList.contains('show')
        ),
      15000,
      120,
      'reconnected dealCenter'
    );
    const afterRetry = await page.evaluate(() => ({
      phase: window.__gameState?.phase,
      dealer: window.__gameState?.dealerSeat,
      bannerHidden: document.getElementById('reconnectBanner').hidden,
      status: document.getElementById('statusText')?.textContent,
    }));
    check(
      'UI-04 立即重试成功重连, 横幅消失, 状态保持 deal/dealer0',
      afterRetry.bannerHidden === true && afterRetry.phase === 'deal' && afterRetry.dealer === 0,
      afterRetry
    );

    // ===== manual-pong: NEW-003 提示条; P0 限时条回归 =====
    await testDeal(page, 'manual-pong');
    await waitFor(
      async () => {
        const s = await pageState(page);
        return s.phase === 'play' && s.turn === 0 && s.playRow && (s.hand || 0) >= 14;
      },
      30000,
      150,
      'manual-pong my turn'
    );
    const hint = await waitFor(
      async () => {
        const s = await pageState(page);
        return s.claimShown && s.claimBtns.length ? s : null;
      },
      5000,
      100,
      'hint-only continue bar'
    );
    check(
      'NEW-003 非限时“继续”条: role=group, 不抢焦点, 无 assertive 播报, 无快捷键',
      hint.claimRole === 'group' &&
        hint.inClaim === false &&
        hint.claimLive === '' &&
        hint.claimBtns.every((b) => !b.ks) &&
        hint.claimBtns.length === 1 &&
        hint.claimBtns[0].text === '继续',
      {
        role: hint.claimRole,
        inClaim: hint.inClaim,
        live: hint.claimLive,
        btns: hint.claimBtns,
        activeText: hint.activeText,
      }
    );
    await page.keyboard.press('1');
    await sleep(60);
    const stillHint = await pageState(page);
    check(
      'NEW-003 非限时提示条不占用数字快捷键 (按1不触发/不收起)',
      stillHint.claimShown === true && stillHint.claimBtns.length === 1,
      { shown: stillHint.claimShown, btns: stillHint.claimBtns }
    );
    await page.evaluate(() => document.querySelector('#claimBtns button')?.click());
    await waitFor(async () => !(await pageState(page)).claimShown, 2000, 60, 'hint bar hidden');

    await pickAndDiscard(page, (t) => t.type === 'wan' && Number(t.value) === 9);
    await waitFor(
      async () => {
        const s = await pageState(page);
        return s.claimShown && /打出/.test(s.claimSub || '');
      },
      20000,
      80,
      'real claim offer'
    );
    const claim = await pageState(page);
    check(
      'P0 UI-02 回归: 限时认领条仍是 alertdialog + 自动聚焦首选 + 数字快捷键',
      claim.claimRole === 'alertdialog' &&
        claim.inClaim === true &&
        claim.activeText === '胡' &&
        claim.claimBtns[0]?.ks === '1',
      {
        role: claim.claimRole,
        inClaim: claim.inClaim,
        activeText: claim.activeText,
        btns: claim.claimBtns,
        sub: claim.claimSub,
      }
    );
    await page.keyboard.press('1');
    await waitFor(() => page.evaluate(() => !!document.querySelector('dialog[open]')), 8000, 60, 'win dialog');

    // ===== UI-03 结算久留/关闭/重看/Esc =====
    const dlg = await page.evaluate(() => {
      const d = document.getElementById('winOverlay');
      return {
        open: d.open,
        active: document.activeElement?.id,
        describedby: d.getAttribute('aria-describedby'),
        closeBtn: !!document.getElementById('winCloseBtn'),
        title: document.getElementById('winTitle')?.textContent,
      };
    });
    check(
      'UI-03 打开焦点在卡内“查看牌桌”按钮 + aria-describedby=winInfo',
      dlg.open === true && dlg.active === 'winCloseBtn' && dlg.describedby === 'winInfo' && dlg.closeBtn === true,
      dlg
    );
    await sleep(4500);
    const stillOpen = await page.evaluate(() => document.getElementById('winOverlay').open);
    check('UI-03 4.5 秒后结算弹窗仍打开 (4s 自动关闭已移除)', stillOpen === true);
    await page.evaluate(() => document.getElementById('winInfo').click());
    await sleep(100);
    const afterInfo = await page.evaluate(() => document.getElementById('winOverlay').open);
    check('UI-03 点击结算内容不会关闭弹窗', afterInfo === true);
    await page.click('#winCloseBtn');
    await sleep(120);
    const closedState = await page.evaluate(() => {
      const d = document.getElementById('winOverlay'),
        rf = document.getElementById('restartFloat'),
        rb = document.getElementById('winReopenBtn');
      const r = rb?.getBoundingClientRect();
      const vis = !!rb && getComputedStyle(rb).display !== 'none' && r.width > 0 && r.height > 0;
      return { open: d.open, restart: rf.classList.contains('show'), reopenVisible: vis, reopenText: rb?.textContent };
    });
    check(
      'UI-03 关闭按钮关闭 → 再来一局 + 上局结算入口可见',
      closedState.open === false && closedState.restart === true && closedState.reopenVisible === true,
      closedState
    );
    await page.evaluate(() => document.getElementById('winReopenBtn').click());
    await sleep(160);
    const reopened = await page.evaluate(() => ({
      open: document.getElementById('winOverlay').open,
      active: document.activeElement?.id,
      infoLen: (document.getElementById('winInfo')?.textContent || '').length,
    }));
    check(
      'UI-03 上局结算可重新打开, 结算明细保留, 焦点回关闭按钮',
      reopened.open === true && reopened.active === 'winCloseBtn' && reopened.infoLen > 0,
      reopened
    );
    await page.keyboard.press('Escape');
    await sleep(160);
    const afterEsc = await page.evaluate(() => ({
      open: document.getElementById('winOverlay').open,
      restart: document.getElementById('restartFloat').classList.contains('show'),
    }));
    check('UI-03 Esc 关闭后重看入口仍保留', afterEsc.open === false && afterEsc.restart === true, afterEsc);

    // ===== UI-07 .act-primary 焦点环 (用键盘模态后聚焦重启按钮) =====
    await page.keyboard.press('Tab');
    const fr = await page.evaluate(() => {
      const b = document.getElementById('restartFloatBtn');
      b.focus();
      const cs = getComputedStyle(b);
      return { fv: b.matches(':focus-visible'), ow: cs.outlineWidth, os: cs.outlineStyle, shadow: cs.boxShadow };
    });
    check(
      'UI-07 .act-primary 焦点环含独立可见 outline (不被 box-shadow 覆盖)',
      fr.fv === true && fr.os === 'solid' && parseFloat(fr.ow) >= 2,
      fr
    );
  } finally {
    await page.close();
    R.bots.forEach((b) => b.close());
  }
}

async function scenarioMobileSheet() {
  console.log('--- mobile sheet UI-06 (single-player mobile page) ---');
  const page = await newUiPage({ locale: 'zh', w: 390, h: 844, mobile: true });
  try {
    await page.goto(BASE + '/game.html?mode=single&seat=0&name=' + encodeURIComponent('P1UI0') + '&dbg=1', {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });
    // 等 initHud() 完成 (renderPlayers 建出 4 行) 后再测 sheet, 避开静态 DOM 提前命中。
    await waitFor(
      () =>
        page.evaluate(
          () =>
            !!window.__gameState &&
            document.querySelectorAll('#playersBox .prow').length === 4 &&
            getComputedStyle(document.getElementById('sheetTabs')).display !== 'none'
        ),
      25000,
      100,
      'mobile single loaded + initHud done'
    );
    check('UI-06 390x844 下 sheet-tabs 可见', true);
    await page.evaluate(() => document.getElementById('sheetTabLeft').click());
    await sleep(150);
    const sLeft = await page.evaluate(() => {
      const q = (id) => document.getElementById(id);
      return {
        open: document.body.classList.contains('ui-sheet-open'),
        activeInLeft: !!document.activeElement?.closest('#leftPanel'),
        activeId: document.activeElement?.id || document.activeElement?.className || '',
        tablist: q('sheetTabs').getAttribute('role'),
        leftRole: q('leftPanel').getAttribute('role'),
        leftLabelledby: q('leftPanel').getAttribute('aria-labelledby'),
        tabRole: q('sheetTabLeft').getAttribute('role'),
        tabSelected: q('sheetTabLeft').getAttribute('aria-selected'),
        rightHidden: q('rightPanel').getAttribute('aria-hidden'),
        rightInert: q('rightPanel').hasAttribute('inert'),
        logHidden: q('logPanel').getAttribute('aria-hidden'),
        backdropHidden: q('sheetBackdrop').hidden,
      };
    });
    check(
      'UI-06 打开左 sheet: tablist/tabpanel 语义 + 焦点进入面板 + 其他面板 aria-hidden/inert',
      sLeft.open === true &&
        sLeft.activeInLeft === true &&
        sLeft.tablist === 'tablist' &&
        sLeft.leftRole === 'tabpanel' &&
        sLeft.leftLabelledby === 'sheetTabLeft' &&
        sLeft.tabRole === 'tab' &&
        sLeft.tabSelected === 'true' &&
        sLeft.rightHidden === 'true' &&
        sLeft.rightInert === true &&
        sLeft.logHidden === 'true' &&
        sLeft.backdropHidden === false,
      sLeft
    );
    await page.keyboard.press('Escape');
    await sleep(150);
    const sClosed = await page.evaluate(() => {
      const q = (id) => document.getElementById(id);
      return {
        open: document.body.classList.contains('ui-sheet-open'),
        activeId: document.activeElement?.id,
        rightHidden: q('rightPanel').getAttribute('aria-hidden'),
        rightInert: q('rightPanel').hasAttribute('inert'),
        leftHidden: q('leftPanel').getAttribute('aria-hidden'),
        leftInert: q('leftPanel').hasAttribute('inert'),
        tabSelected: q('sheetTabLeft').getAttribute('aria-selected'),
      };
    });
    check(
      'UI-06 Esc 关闭 sheet 并把焦点还给触发的 tab, 清除 aria-hidden/inert',
      sClosed.open === false &&
        sClosed.activeId === 'sheetTabLeft' &&
        sClosed.rightHidden === null &&
        sClosed.rightInert === false &&
        sClosed.leftHidden === null &&
        sClosed.leftInert === false &&
        sClosed.tabSelected === 'false',
      sClosed
    );
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await sleep(150);
    const sRight = await page.evaluate(() => ({
      open: document.body.classList.contains('ui-sheet-open'),
      openRight: document.body.classList.contains('sheet-open-right'),
      activeInRight: !!document.activeElement?.closest('#rightPanel'),
      activeId: document.activeElement?.id,
      rightSelected: document.getElementById('sheetTabRight').getAttribute('aria-selected'),
      leftHidden: document.getElementById('leftPanel').getAttribute('aria-hidden'),
    }));
    check(
      'UI-06 键盘 Tab+Enter 打开右 sheet: 焦点进入 rightPanel, 左面板 aria-hidden',
      sRight.open === true &&
        sRight.openRight === true &&
        sRight.activeInRight === true &&
        sRight.rightSelected === 'true' &&
        sRight.leftHidden === 'true',
      sRight
    );
    await page.keyboard.press('Escape');
    await sleep(150);
    const afterEsc2 = await page.evaluate(() => document.activeElement?.id);
    check('UI-06 右 sheet Esc 关闭并归还焦点到 sheetTabRight', afterEsc2 === 'sheetTabRight', afterEsc2);
    await page.evaluate(() => document.getElementById('sheetTabLog').click());
    await sleep(120);
    await page.evaluate(() => document.getElementById('sheetBackdrop').click());
    await sleep(150);
    const afterBackdrop = await page.evaluate(() => ({
      open: document.body.classList.contains('ui-sheet-open'),
      activeId: document.activeElement?.id,
    }));
    check(
      'UI-06 点击遮罩关闭 sheet 并归还焦点',
      afterBackdrop.open === false && afterBackdrop.activeId === 'sheetTabLog',
      afterBackdrop
    );
  } finally {
    await page.close();
  }
}

async function scenarioSelfWinEn() {
  console.log('--- manual-self-win EN: UI-08 / UI-09 / UI-15 ---');
  const R = await findRoomWithDealer0();
  wireBots(R.bots);
  const page = await openGame(R.room, R.token, { locale: 'en', w: 1280, h: 800 });
  try {
    await waitFor(
      async () => {
        const s = await pageState(page);
        return s.deal && s.phase === 'deal';
      },
      45000,
      200,
      'browser joined & deal (en)'
    );
    const scan0 = await page.evaluate(() => {
      const cn = [];
      for (const el of document.querySelectorAll('[aria-label], [title]')) {
        for (const a of ['aria-label', 'title']) {
          const v = el.getAttribute(a);
          if (v && /[\u4e00-\u9fff]/.test(v)) cn.push({ tag: el.tagName, id: el.id, a, v });
        }
      }
      return { lang: document.documentElement.lang, title: document.title, cn };
    });
    check(
      'UI-08 英文牌桌 lang=en / title=QUEJU · Table / 初始 aria-label+title 无中文',
      scan0.lang === 'en' && scan0.title === 'QUEJU · Table' && scan0.cn.length === 0,
      scan0
    );
    await testDeal(page, 'manual-self-win');
    await waitFor(
      async () => {
        const s = await pageState(page);
        return s.claimShown && s.claimBtns.length > 0;
      },
      30000,
      120,
      'selfwin claim bar (en)'
    );
    const claim = await pageState(page);
    check(
      'UI-09 英文自摸提示: 无万/筒/条/中文牌名, 出现 W/D/B 等英文牌张',
      !/[万筒条東南西北中發白]/.test(claim.claimSub || '') &&
        /\d+[WDB]/.test(claim.claimSub || '') &&
        /waits|Discard/.test(claim.claimSub || ''),
      { sub: claim.claimSub, btns: claim.claimBtns.map((b) => b.text) }
    );
    check(
      'P0 UI-02 英文下限时自摸条仍自动聚焦首选按钮 + live 英文 + shortcut',
      claim.claimRole === 'alertdialog' &&
        claim.inClaim === true &&
        claim.claimBtns[0]?.text === 'Self-draw Win' &&
        claim.claimBtns[0]?.ks === '1' &&
        /seconds left/.test(claim.claimLive || ''),
      { activeText: claim.activeText, role: claim.claimRole, live: claim.claimLive }
    );
    const scan1 = await page.evaluate(() => {
      const cn = [];
      for (const el of document.querySelectorAll('[aria-label], [title]'))
        for (const a of ['aria-label', 'title']) {
          const v = el.getAttribute(a);
          if (v && /[\u4e00-\u9fff]/.test(v)) cn.push({ tag: el.tagName, id: el.id, a, v });
        }
      const turnText = document.getElementById('turnText')?.textContent || '';
      const seatText = document.getElementById('seatText')?.textContent || '';
      const log = document.getElementById('logFeed')?.textContent || '';
      return { cn, turnText, seatText, logHasCjk: /[\u4e00-\u9fff]/.test(log) };
    });
    check(
      'UI-08 英文牌桌动态后 aria-label/title 仍无中文; 方位文本英文',
      scan1.cn.length === 0 && /South|West|North|East/.test(scan1.turnText) && !/[\u4e00-\u9fff]/.test(scan1.turnText),
      { cn: scan1.cn.slice(0, 5), turnText: scan1.turnText, seatText: scan1.seatText }
    );

    // 打开余牌统计 tab 读取英文牌名; 注入一个 .stats-cell.gone 计算实际 computed 对比度
    await page.evaluate(() => document.getElementById('tabStats').click());
    await sleep(300);
    const stats = await page.evaluate(() => {
      const tiles = [...document.querySelectorAll('#statsBody .stats-tile')].map((e) => e.textContent);
      const heads = [...document.querySelectorAll('#statsBody .stats-suit')].map((e) => e.textContent);
      const parse = (s) => (s.match(/[\d.]+/g) || []).map(Number);
      const lum = (c) => {
        const a = c.map((v) => {
          v /= 255;
          return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2];
      };
      const ratio = (a, b) => {
        const l1 = lum(parse(getComputedStyle(a).color)),
          l2 = lum(parse(getComputedStyle(b).backgroundColor));
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };
      const cell = document.createElement('span');
      cell.className = 'stats-cell gone';
      const tileEl = document.createElement('span');
      tileEl.className = 'stats-tile';
      tileEl.textContent = '1W';
      const numEl = document.createElement('span');
      numEl.className = 'stats-num';
      numEl.textContent = '0';
      cell.append(tileEl, numEl);
      document.getElementById('statsBody').appendChild(cell);
      const cs = getComputedStyle(cell),
        ts = getComputedStyle(tileEl),
        ns = getComputedStyle(numEl);
      const res = {
        tileTexts: tiles.slice(0, 10),
        heads,
        hasWdb: tiles.some((t) => /^\d+[WDB]$/.test(t)),
        hasHonor: tiles.some((t) => ['E', 'S', 'W', 'N', 'Red', 'Green', 'White'].includes(t)),
        tileCjk: tiles.some((t) => /[\u4e00-\u9fff]/.test(t)),
        goneOpacity: cs.opacity,
        goneBg: cs.backgroundColor,
        tileFont: ts.fontSize,
        tileContrast: Math.round(ratio(tileEl, cell) * 100) / 100,
        numContrast: Math.round(ratio(numEl, cell) * 100) / 100,
        numDecoration: ns.textDecorationLine,
        numColor: ns.color,
      };
      cell.remove();
      return res;
    });
    check(
      'UI-09 英文余牌统计牌名用 1W/1D/1B 与 E/S/W/N/Red/Green/White',
      stats.hasWdb === true && stats.hasHonor === true && stats.tileCjk === false,
      stats
    );
    check(
      'UI-15 绝张格放弃整体 opacity, 牌名 11px, 牌名/数字对比度>=4.5, 数字保留删除线',
      stats.goneOpacity === '1' &&
        stats.tileFont === '11px' &&
        stats.tileContrast >= 4.5 &&
        stats.numContrast >= 4.5 &&
        stats.numDecoration.includes('line-through'),
      stats
    );
    await page.evaluate(() => document.getElementById('tabStatus').click());
    await sleep(100);

    await page.keyboard.press('1');
    await waitFor(() => page.evaluate(() => !!document.querySelector('dialog[open]')), 8000, 60, 'selfwin dialog (en)');
    const post = await page.evaluate(() => ({
      log: document.getElementById('logFeed')?.textContent || '',
      cnAria: (() => {
        const cn = [];
        for (const el of document.querySelectorAll('[aria-label], [title]'))
          for (const a of ['aria-label', 'title']) {
            const v = el.getAttribute(a);
            if (v && /[\u4e00-\u9fff]/.test(v)) cn.push(v);
          }
        return cn;
      })(),
    }));
    check(
      'UI-09/UI-08 英文结算后日志/无障碍名不含中文, 日志含 wins',
      post.cnAria.length === 0 && !/[\u4e00-\u9fff]/.test(post.log) && /wins/i.test(post.log),
      { cnAria: post.cnAria.slice(0, 5), logTail: post.log.slice(-160) }
    );
  } finally {
    await page.close();
    R.bots.forEach((b) => b.close());
  }
}

async function getLatestRecordId() {
  for (let i = 0; i < 20; i++) {
    try {
      const r = await fetch(BASE + '/api/records?limit=200');
      if (r.ok) {
        const j = await r.json();
        if (j.records && j.records.length) return j.records[0].id;
      }
    } catch {}
    await sleep(300);
  }
  throw new Error('no record id available from /api/records');
}

async function scenarioReplay() {
  console.log('--- replay EN + keyboard ---');
  await getLatestRecordId();
  const page = await newUiPage({ locale: 'en', w: 1280, h: 800 });
  await page.goto(BASE + '/replay.html', { waitUntil: 'load', timeout: 60000 });
  await waitFor(
    () => page.evaluate(() => !!document.querySelector('#view table tbody tr')),
    12000,
    120,
    'replay list loaded'
  );
  const list = await page.evaluate(() => {
    const ths = [...document.querySelectorAll('#view thead th')];
    const link = document.querySelector('#view a.row-link');
    return {
      lang: document.documentElement.lang,
      title: document.title,
      h1: document.querySelector('h1')?.textContent,
      sub: document.querySelector('p.sub')?.textContent,
      headers: ths.map((e) => e.textContent),
      scopes: ths.map((e) => e.getAttribute('scope')),
      caption: document.querySelector('#view caption')?.textContent,
      rowLink: link ? { tag: link.tagName, href: link.getAttribute('href'), text: link.textContent } : null,
      shareAria: document.querySelector('#view .share-icon')?.getAttribute('aria-label'),
    };
  });
  check(
    'UI-10 英文回放列表: lang=en, document.title/h1/表头/caption 英文, caption/scope 完整',
    list.lang === 'en' &&
      list.title === 'QUEJU · Replays' &&
      list.h1 === 'QUEJU · Replays' &&
      list.headers.join('|') === 'Time|Room|Result|Fan|Scores|Share' &&
      list.caption === 'Replay list' &&
      list.scopes.every((s) => s === 'col'),
    list
  );
  check(
    'UI-11 回放行主体是真链接 (a.row-link), 分享 aria 英文',
    list.rowLink?.tag === 'A' && /^#record=/.test(list.rowLink.href) && list.shareAria === 'Copy replay link',
    { link: list.rowLink, shareAria: list.shareAria }
  );
  await page.keyboard.press('Tab');
  await sleep(80);
  const foc1 = await page.evaluate(() => ({
    tag: document.activeElement?.tagName,
    cls: document.activeElement?.className || '',
    text: document.activeElement?.textContent || '',
  }));
  check('UI-11 Tab 可聚焦回放行链接', foc1.tag === 'A' && String(foc1.cls).includes('row-link'), foc1);
  await page.keyboard.press('Enter');
  await waitFor(
    () =>
      page.evaluate(() => !!document.querySelector('.detail-actions') && !!document.querySelector('#view .card h2')),
    12000,
    80,
    'replay detail loaded via keyboard'
  );
  const det = await page.evaluate(() => ({
    backTag: document.querySelector('.back-link')?.tagName,
    backText: document.querySelector('.back-link')?.textContent,
    title: document.querySelector('#view .card h2')?.textContent,
    bodyText: document.getElementById('view')?.innerText || '',
  }));
  check(
    'UI-11 Enter 可打开详情, 返回列表是真 button 且英文',
    det.backTag === 'BUTTON' && det.backText === '← Back to list' && /wins|Draw/.test(det.title || ''),
    { backTag: det.backTag, backText: det.backText, title: det.title }
  );
  check(
    'UI-10 回放详情英文 UI (Total/Hand/fan 且无中文残留)',
    /Total/.test(det.bodyText) &&
      /Hand/.test(det.bodyText) &&
      /fan/.test(det.bodyText) &&
      !/[\u4e00-\u9fff]/.test(det.bodyText),
    { title: det.title, body: det.bodyText.slice(0, 260) }
  );
  await page.keyboard.press('Tab');
  await sleep(50);
  const f1 = await page.evaluate(() => document.activeElement?.className || document.activeElement?.tagName || '');
  await page.keyboard.press('Tab');
  await sleep(50);
  const f2 = await page.evaluate(() => document.activeElement?.textContent || '');
  await page.keyboard.press('Enter');
  const toastSeen = await waitFor(
    async () =>
      await page.evaluate(() => {
        const t = document.querySelector('.toast');
        return t ? { text: t.textContent, role: t.getAttribute('role'), live: t.getAttribute('aria-live') } : null;
      }),
    3000,
    60,
    'replay toast after copy'
  );
  check(
    'UI-11 键盘可到达复制链接并触发 toast(role=status/aria-live=polite)',
    String(f1).includes('back-link') &&
      /Copy link/.test(String(f2)) &&
      toastSeen.role === 'status' &&
      toastSeen.live === 'polite',
    { f1, f2, toastSeen }
  );
  await page.keyboard.down('Shift');
  await page.keyboard.press('Tab');
  await page.keyboard.up('Shift');
  await sleep(50);
  const fback = await page.evaluate(() => ({
    cls: document.activeElement?.className || '',
    text: document.activeElement?.textContent || '',
  }));
  await page.keyboard.press('Enter');
  await waitFor(
    () => page.evaluate(() => !!document.querySelector('#view table tbody tr')),
    12000,
    100,
    'back to replay list via keyboard'
  );
  check('UI-11 键盘 Shift+Tab 到返回按钮并 Enter 回到列表', String(fback.cls).includes('back-link') && !!fback.text, {
    fback,
  });
  await page.close();
}

try {
  await launchBrowser();
  await scenarioLobby();
  await scenarioPongDesktop();
  await scenarioMobileSheet();
  await scenarioSelfWinEn();
  await scenarioReplay();
} catch (e) {
  failures++;
  console.log('FATAL', String((e && e.stack) || e));
  checks.push({ name: 'FATAL', ok: false, detail: String((e && e.stack) || e) });
} finally {
  try {
    await browser?.close();
  } catch {}
  const finishedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ startedAt, finishedAt, checks, failures, consoleErrors: allErrors }, null, 2));
  console.log(
    'SUMMARY',
    JSON.stringify({ total: checks.length, failed: failures, output: OUT, consoleErrors: allErrors.length })
  );
  if (allErrors.length) console.log('CONSOLE_ERRORS', JSON.stringify(allErrors.slice(0, 10)));
}
process.exit(failures ? 1 : 0);

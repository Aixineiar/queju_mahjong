// ============================================================
// test/fix-feedback-browser.mjs — fix-feedback 真实浏览器验收 (task-25)
// ------------------------------------------------------------
// 自起隔离端口 (默认 18331) 的 MANUAL_TEST=1 服务端 + Edge headless + 3 个 WS bot:
//   · self-win / point-win 结算 (层级/点炮归属/手牌/番型/总分/本局分差/关闭重开)
//   · 1280×800, 1366×768, 375×667, 812×375: 对话框不出屏、关闭按钮可点、长番型可滚
//   · 碰/明杠/暗杠 认领按钮强调 + MELD_BC 后 callout (语义/不拦点击/自动清理)
//   · 动态 import 触发: 续杠/流局/队列/清理/prefers-reduced-motion/EN
// 输出: tmp/fix-feedback/result.json + tmp/fix-feedback/shots/after-*.png
// ============================================================
import puppeteer from 'puppeteer';
import WebSocket from 'ws';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.FB_PORT || 18331);
const BASE = 'http://127.0.0.1:' + PORT;
const OUT_DIR = path.join(ROOT, 'tmp', 'fix-feedback');
const SHOT_DIR = path.join(OUT_DIR, 'shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EDGE =
  process.env.EDGE_PATH ||
  [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ].find((p) => fs.existsSync(p));
if (!EDGE) throw new Error('no Edge/Chrome executable found');

const checks = [];
const evidence = { startedAt: new Date().toISOString(), port: PORT };
let failed = 0;
function check(name, ok, detail) {
  const d = detail === undefined ? '' : typeof detail === 'string' ? detail : JSON.stringify(detail);
  checks.push({ name, ok: !!ok, detail: d });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' | ' + d));
  if (!ok) failed++;
}

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

async function startServer() {
  if (!(await portFree(PORT))) throw new Error('port ' + PORT + ' is not free');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'queju-feedback-'));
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
  child.stdout.on('data', (d) => {
    log += d.toString();
  });
  child.stderr.on('data', (d) => {
    log += d.toString();
  });
  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    try {
      const r = await fetch(BASE + '/health');
      if (r.ok) return { child, tmp, log: () => log };
    } catch {}
    await sleep(120);
  }
  try {
    child.kill();
  } catch {}
  throw new Error('server not ready: ' + log.slice(-1500));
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
    this.hand = new Map();
    this.wantDiscard = null;
    this.onMessage = null;
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket('ws://127.0.0.1:' + PORT + '/?room=' + encodeURIComponent(this.room));
      this.ws.on('open', () => {
        this.send({
          type: 'join',
          seat: this.seat,
          name: this.name,
          playerId: 'fb-bot-' + this.seat + '-' + Date.now(),
        });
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

function wireBots(bots) {
  for (const bot of bots) {
    bot.hand = new Map();
    bot.onMessage = (m) => {
      if (m.type === 'deal' && m.toSeat === bot.seat && m.tile && m.tile.id !== undefined)
        bot.hand.set(m.tile.id, m.tile);
      if (m.type === 'drawBc' && m.bySeat === bot.seat && m.tile && m.tile.id !== undefined)
        bot.hand.set(m.tile.id, m.tile);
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
        }, 300);
      }
    };
  }
}

const NAMES_ZH = ['东家你', '南家小明', '西家阿青', '北家老周'];
const NAMES_EN = ['You', 'Alice', 'Bob', 'Carol'];

async function findRoomWithDealer0(names = NAMES_ZH) {
  for (let k = 1; k <= 24; k++) {
    const room = 'F' + Math.random().toString(36).slice(2, 6).toUpperCase();
    const bots = [0, 1, 2, 3].map((s) => new Bot(room, s, names[s]));
    for (const b of bots)
      b.onMessage = (m) => {
        if (m.type === 'diceTurn' && m.seat === b.seat) setTimeout(() => b.send({ type: 'rollDice' }), 25);
      };
    await Promise.all(bots.map((b) => b.connect()));
    const t0 = Date.now();
    let ph = null;
    while (Date.now() - t0 < 20000) {
      ph = bots[0].last.phase;
      if (ph && ph.phase === 'deal') break;
      await sleep(80);
    }
    if (ph && ph.dealer === 0) {
      const token = bots[0].token;
      bots[0].close();
      wireBots(bots.slice(1));
      await sleep(200);
      return { room, token, bots: bots.slice(1), attempts: k };
    }
    bots.forEach((b) => b.close());
    await sleep(100);
  }
  throw new Error('no dealer=0 room in 24 attempts');
}

let browser;
let server;
const state = { evidence };

async function waitFor(fn, timeout = 20000, step = 80, label = '') {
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
  throw new Error('waitFor timeout [' + label + '] last=' + JSON.stringify(last).slice(0, 500));
}

async function newGamePage(R, opts = {}) {
  const page = await browser.newPage();
  await page.setViewport({
    width: opts.w || 1280,
    height: opts.h || 800,
    deviceScaleFactor: 1,
    isMobile: !!opts.mobile,
    hasTouch: !!opts.mobile,
  });
  page.__errors = [];
  page.on('pageerror', (e) => page.__errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') page.__errors.push('console.error: ' + m.text());
  });
  await page.evaluateOnNewDocument(
    (cfg) => {
      try {
        sessionStorage.setItem('mj_seat_token_session', cfg.token);
        localStorage.setItem('mj_locale', cfg.locale);
      } catch {}
      window.__byType = {};
      window.__recv = [];
      window.__sentLog = [];
      const O = window.WebSocket;
      window.WebSocket = class extends O {
        constructor(...a) {
          super(...a);
          window.__lastWS = this;
          this.addEventListener('message', (ev) => {
            try {
              const mm = JSON.parse(ev.data);
              window.__byType[mm.type] = mm;
              window.__recv.push(mm.type);
              if (window.__recv.length > 400) window.__recv.shift();
            } catch {}
          });
        }
        send(data) {
          try {
            window.__sentLog.push({ t: Math.round(performance.now()), data: String(data).slice(0, 160) });
          } catch {}
          return super.send(data);
        }
      };
    },
    { token: R.token, locale: opts.locale || 'zh' }
  );
  await page.goto(
    BASE + '/game.html?seat=0&name=' + encodeURIComponent(opts.name || '东家你') + '&room=' + R.room + '&dbg=1',
    { waitUntil: 'domcontentloaded', timeout: 60000 }
  );
  await waitFor(
    () =>
      page.evaluate(
        () =>
          window.__gameState?.phase === 'deal' &&
          document.getElementById('dealCenter')?.classList.contains('show') &&
          !document.getElementById('testDealBtn')?.disabled
      ),
    40000,
    150,
    'deal visible'
  );
  return page;
}

async function testDeal(page, scenario) {
  await waitFor(
    () =>
      page.evaluate(() => window.__gameState?.phase === 'deal' && !document.getElementById('testDealBtn')?.disabled),
    20000,
    100,
    'deal ready'
  );
  await page.select('#testScenarioSelect', scenario);
  await sleep(100);
  const sel = await page.evaluate(() => document.getElementById('testScenarioSelect')?.value);
  if (sel !== scenario) throw new Error('scenario select mismatch: ' + sel);
  await page.evaluate(() => document.getElementById('testDealBtn')?.click());
}

async function dismissSelfIfAny(page) {
  const st = await page.evaluate(() => {
    const bar = document.getElementById('claimBar');
    if (!bar || !bar.classList.contains('show')) return 'none';
    const bs = [...document.querySelectorAll('#claimBtns button')];
    const pass = bs.find((b) => b.classList.contains('cb-pass'));
    if (pass && (bs.length === 1 || bs.some((b) => /自摸胡|Self-draw/.test(b.textContent || '')))) {
      const names = bs.map((b) => b.textContent + ':' + b.className).join('|');
      pass.click();
      return 'dismissed:' + names;
    }
    return 'keep:' + bs.map((b) => b.textContent).join('/');
  });
  if (st.startsWith('dismissed'))
    await waitFor(
      () => page.evaluate(() => !document.getElementById('claimBar')?.classList.contains('show')),
      3000,
      40,
      'claim bar hidden after dismiss'
    );
  return st;
}

async function waitMyTurn(page) {
  await waitFor(
    () =>
      page.evaluate(
        () =>
          window.__gameState?.phase === 'play' &&
          window.__gameState?.currentTurn === 0 &&
          window.__handState?.myHand?.length === 14
      ),
    20000,
    80,
    'my turn'
  );
}

async function discardTile(page, type, value) {
  const idx = await page.evaluate(
    (ty, va) => window.__handState.myHand.findIndex((t) => t.type === ty && String(t.value) === String(va)),
    type,
    value
  );
  if (idx < 0) throw new Error('tile not found ' + type + value);
  for (let i = 0; i <= idx; i++) {
    await page.keyboard.press('ArrowRight');
    await sleep(40);
  }
  await sleep(120);
  await page.keyboard.press('Enter');
  return idx;
}

async function shot(page, name) {
  const file = path.join(SHOT_DIR, name);
  await page.screenshot({ path: file, type: 'png' });
  console.log('SHOT', name);
  return file;
}

async function dialogMetrics(page) {
  return await page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const r = (e) => {
      const b = e?.getBoundingClientRect();
      return b
        ? {
            x: Math.round(b.x),
            y: Math.round(b.y),
            w: Math.round(b.width),
            h: Math.round(b.height),
            top: Math.round(b.top),
            bottom: Math.round(b.bottom),
            left: Math.round(b.left),
            right: Math.round(b.right),
          }
        : null;
    };
    const card = q('#winCard'),
      info = q('#winInfo'),
      btn = q('#winCloseBtn'),
      dlg = q('#winOverlay'),
      title = q('#winTitle');
    const br = r(btn),
      dr = r(dlg),
      cr = r(card),
      ir = r(info);
    const hit = btn && br ? document.elementFromPoint(br.left + br.w / 2, br.top + br.h / 2) : null;
    const cs = info ? getComputedStyle(info) : null;
    return {
      vw: innerWidth,
      vh: innerHeight,
      dlg: dr,
      card: cr,
      info: ir,
      title: r(title),
      btn: br,
      infoOverflowY: cs?.overflowY,
      infoScrollH: info?.scrollHeight,
      infoClientH: info?.clientHeight,
      infoScrollable: !!info && info.scrollHeight > info.clientHeight + 1,
      infoScrollTop: info?.scrollTop ?? null,
      btnInViewport: !!br && br.top >= 0 && br.bottom <= innerHeight && br.left >= 0 && br.right <= innerWidth,
      btnHitSelf: !!hit && (hit === btn || btn.contains(hit)),
      cardInViewport: !!cr && cr.top >= 0 && cr.bottom <= innerHeight && cr.left >= 0 && cr.right <= innerWidth,
      docHScroll: document.documentElement.scrollWidth > innerWidth + 1,
    };
  });
}

function parseSigned(text) {
  const m = /([+-])?\s*(\d+)/.exec(String(text || ''));
  if (!m) return 0;
  return (m[1] === '-' ? -1 : 1) * Number(m[2]);
}

async function collectWinDom(page) {
  return await page.evaluate(() => {
    const txt = (s) => (document.querySelector(s)?.textContent || '').trim();
    const all = (s) => [...document.querySelectorAll(s)];
    const info = document.getElementById('winInfo');
    const card = document.getElementById('winCard');
    const dlg = document.getElementById('winOverlay');
    const hand = all('#winInfo .fb-hand-tile');
    const cells = all('#winInfo .wsCell');
    const r = (e) => {
      const b = e.getBoundingClientRect();
      return {
        top: Math.round(b.top),
        bottom: Math.round(b.bottom),
        left: Math.round(b.left),
        right: Math.round(b.right),
        width: Math.round(b.width),
        height: Math.round(b.height),
      };
    };
    return {
      open: !!dlg?.open,
      activeId: document.activeElement?.id || document.activeElement?.tagName,
      describedby: dlg?.getAttribute('aria-describedby'),
      method: info?.dataset.fbMethod || null,
      seatAttr: info?.dataset.fbSeat ?? null,
      fromAttr: info?.dataset.fbFromSeat ?? null,
      selfAttr: info?.dataset.fbSelfdraw ?? null,
      cardMethod: card?.dataset.fbMethod || null,
      cardSeat: card?.dataset.fbSeat ?? null,
      cardFrom: card?.dataset.fbFromSeat ?? null,
      cardSelf: card?.dataset.fbSelfdraw ?? null,
      fbWinCount: all('#winInfo .fb-win').length,
      rootMethod: document.querySelector('#winInfo .fb-win')?.dataset.method || null,
      kicker: txt('#winInfo .fb-kicker'),
      seatChip: txt('#winInfo .fb-seat-chip'),
      winnerName: txt('#winInfo .fb-winner-name'),
      badge: txt('#winInfo .fb-method-badge'),
      note: txt('#winInfo .fb-method-note'),
      winningTileChip: txt('#winInfo .fb-win-tile'),
      sealGlyph: txt('#winInfo .fb-seal-glyph'),
      sealAriaHidden: document.querySelector('#winInfo .fb-seal')?.getAttribute('aria-hidden'),
      duelCount: all('#winInfo .fb-duel').length,
      duelText: txt('#winInfo .fb-duel'),
      duelFrom: document.querySelector('#winInfo .fb-duel')?.dataset.fromSeat ?? null,
      duelTo: document.querySelector('#winInfo .fb-duel')?.dataset.toSeat ?? null,
      duelSeats: all('#winInfo .fb-duel-seat').map((e) => e.textContent),
      duelRoles: all('#winInfo .fb-duel-role').map((e) => e.textContent),
      duelArrow: txt('#winInfo .fb-duel-arrow'),
      handCount: hand.length,
      handWinning: hand.filter((e) => e.classList.contains('is-winning')).map((e) => e.textContent),
      fanRows: all('#winInfo .winFanRow').length,
      fanTotal: txt('#winInfo .winFanTotal b'),
      scoreCells: cells.length,
      winnerCells: cells.filter((e) => e.classList.contains('is-winner')).map((e) => e.dataset.seat),
      shooterCells: cells.filter((e) => e.classList.contains('is-shooter')).map((e) => e.dataset.seat),
      tags: all('#winInfo .ws-tag').map((e) => e.textContent),
      deltas: cells.map((c) => ({
        seat: c.dataset.seat,
        total: c.querySelector('.delta')?.textContent || '',
        sub: c.querySelector('.ws-sub')?.textContent || '',
        aria: c.getAttribute('aria-label') || '',
      })),
      nextNote: txt('#winInfo .winNote'),
      infoText: (info?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 600),
      closeBtn: (() => {
        const b = document.getElementById('winCloseBtn');
        if (!b) return null;
        const rr = r(b);
        return {
          text: b.textContent.trim(),
          ...rr,
          visible: getComputedStyle(b).display !== 'none' && rr.width > 0 && rr.height > 0,
        };
      })(),
      innerH: innerHeight,
      innerW: innerWidth,
      revealClass: card?.classList.contains('fb-reveal') || false,
      fbLayerExists: !!document.getElementById('feedbackLayer'),
    };
  });
}

async function waitCalloutGone(page) {
  await waitFor(
    () =>
      page.evaluate(
        () => !document.querySelector('#feedbackLayer .fb-meld') && !document.getElementById('feedbackLayer')
      ),
    9000,
    80,
    'callout cleared'
  );
}

async function closeRoom(R, page) {
  try {
    await page.close();
  } catch {}
  try {
    R.bots.forEach((b) => b.close());
  } catch {}
  await sleep(80);
}

// ============================================================
// 场景
// ============================================================
async function scenarioSelfWin() {
  console.log('\n=== scenario: manual-self-win ===');
  const R = await findRoomWithDealer0();
  const page = await newGamePage(R);
  try {
    await testDeal(page, 'manual-self-win');
    await waitFor(
      () =>
        page.evaluate(
          () =>
            document.getElementById('claimBar')?.classList.contains('show') &&
            document.querySelectorAll('#claimBtns button').length > 0
        ),
      20000,
      60,
      'self options'
    );
    const claim = await page.evaluate(() =>
      [...document.querySelectorAll('#claimBtns button')].map((b) => ({ text: b.textContent.trim(), cls: b.className }))
    );
    check(
      'selfwin: 自摸选项按钮含 cb-win(自摸胡)+cb-pass(过)',
      claim.some((b) => b.cls.includes('cb-win') && /自摸胡/.test(b.text)) &&
        claim.some((b) => b.cls.includes('cb-pass')),
      claim
    );
    await shot(page, 'after-selfwin-claim.png');
    await page.evaluate(() => document.querySelector('#claimBtns button.cb-win')?.click());
    await waitFor(
      () => page.evaluate(() => document.getElementById('winOverlay')?.open === true),
      15000,
      40,
      'win dialog'
    );
    await sleep(800);
    await shot(page, 'after-selfwin.png');
    const d = await collectWinDom(page);
    state.winSelf = d;
    check('selfwin: 结算结构 .fb-win[data-method=selfdraw]', d.rootMethod === 'selfdraw' && d.method === 'selfdraw', {
      rootMethod: d.rootMethod,
      method: d.method,
    });
    check(
      'selfwin: 赢家座位+名 (南 / 东家你) + kicker 含 本局赢家',
      d.seatChip === '南' && d.winnerName === '东家你' && d.kicker.includes('本局赢家'),
      { seat: d.seatChip, name: d.winnerName, kicker: d.kicker }
    );
    check('selfwin: 方法徽标=自摸 + 三家付番', d.badge === '自摸' && d.note.includes('三家付番'), {
      badge: d.badge,
      note: d.note,
    });
    check('selfwin: 无点炮关系 (duelCount=0)', d.duelCount === 0, d.duelCount);
    check('selfwin: 赢家手牌 14 张', d.handCount === 14, d.handCount);
    check('selfwin: 8 项番型 + 合计 13 番', d.fanRows === 8 && d.fanTotal === '13 番', {
      rows: d.fanRows,
      total: d.fanTotal,
    });
    check(
      'selfwin: 4 家总分; 赢家=0 带资格标签; 本局分差零和',
      d.scoreCells === 4 &&
        d.winnerCells.join() === '0' &&
        d.tags.includes('赢家') &&
        d.deltas.every((x) => x.sub.includes('本局')) &&
        d.deltas.map((x) => parseSigned(x.sub)).reduce((a, b) => a + b, 0) === 0,
      d.deltas
    );
    check(
      'selfwin: 分差 +39 / -13 / -13 / -13',
      d.deltas.map((x) => parseSigned(x.sub)).join(',') === '39,-13,-13,-13',
      d.deltas.map((x) => x.sub)
    );
    check(
      'selfwin: data-fb-* 同步 (#winInfo/#winCard): selfdraw/0/-1/1',
      d.seatAttr === '0' &&
        d.fromAttr === '-1' &&
        d.selfAttr === '1' &&
        d.cardMethod === 'selfdraw' &&
        d.cardSeat === '0' &&
        d.cardFrom === '-1' &&
        d.cardSelf === '1',
      [d.seatAttr, d.fromAttr, d.selfAttr, d.cardMethod, d.cardSeat]
    );
    check('selfwin: 装饰印章 aria-hidden + 可见字形“和”', d.sealAriaHidden === 'true' && d.sealGlyph === '和', {
      aria: d.sealAriaHidden,
      glyph: d.sealGlyph,
    });
    check(
      'selfwin: 焦点在 winCloseBtn + aria-describedby=winInfo + dialog open',
      d.open && d.activeId === 'winCloseBtn' && d.describedby === 'winInfo',
      { open: d.open, active: d.activeId, desc: d.describedby }
    );
    check(
      'selfwin: close 按钮在 1280×800 视口内且未被遮挡/裁切',
      d.closeBtn?.visible && d.closeBtn.bottom <= d.innerH && d.closeBtn.top >= 0,
      d.closeBtn
    );

    // ---- 常见桌面尺寸 ----
    const m800 = await dialogMetrics(page);
    state.metrics800 = m800;
    check(
      'selfwin@1280×800: 卡片不出屏, 关闭按钮命中自己',
      m800.cardInViewport && m800.btnInViewport && m800.btnHitSelf,
      m800
    );
    check(
      'selfwin@1280×800: 关键总分可见 (不靠滚动也能看到 wsCell)',
      await page.evaluate(() => {
        const b = document.querySelector('#winInfo .winScores')?.getBoundingClientRect();
        const i = document.getElementById('winInfo')?.getBoundingClientRect();
        return !!b && !!i && b.bottom <= i.bottom + 1;
      }),
      { scrollable: m800.infoScrollable, scrollH: m800.infoScrollH, clientH: m800.infoClientH }
    );
    await page.setViewport({ width: 1366, height: 768, deviceScaleFactor: 1 });
    await sleep(250);
    const m768 = await dialogMetrics(page);
    state.metrics768 = m768;
    await shot(page, 'after-selfwin-1366x768.png');
    check(
      'selfwin@1366×768: 卡片不出屏 + 关闭按钮在视口内可点',
      m768.cardInViewport && m768.btnInViewport && m768.btnHitSelf,
      m768
    );
    check(
      'selfwin@1366×768: 总分网格在首屏可见 (无需滚动)',
      await page.evaluate(() => {
        const b = document.querySelector('#winInfo .winScores')?.getBoundingClientRect();
        const i = document.getElementById('winInfo')?.getBoundingClientRect();
        return !!b && !!i && b.bottom <= i.bottom + 1;
      }),
      { scrollable: m768.infoScrollable, scrollH: m768.infoScrollH, clientH: m768.infoClientH }
    );

    // ---- 关闭 / 重开 (1280×800) ----
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    await sleep(200);
    await page.click('#winCloseBtn');
    await sleep(160);
    const closed = await page.evaluate(() => ({
      open: document.getElementById('winOverlay')?.open,
      restart: document.getElementById('restartFloat')?.classList.contains('show'),
      reopen: !!document.getElementById('winReopenBtn'),
    }));
    check(
      '关闭按钮关闭 → restartFloat+重看入口出现',
      closed.open === false && closed.restart === true && closed.reopen === true,
      closed
    );
    await page.evaluate(() => document.getElementById('winReopenBtn')?.click());
    await sleep(200);
    const re = await collectWinDom(page);
    check(
      '重开: 仍只有一个 .fb-win, 内容(番型/手牌)保留, 焦点回 winCloseBtn',
      re.open && re.fbWinCount === 1 && re.fanRows === 8 && re.handCount === 14 && re.activeId === 'winCloseBtn',
      { open: re.open, count: re.fbWinCount, rows: re.fanRows, hand: re.handCount, active: re.activeId }
    );
    await page.keyboard.press('Escape');
    await sleep(160);
    check(
      'Esc 关闭后重看入口仍在',
      await page.evaluate(
        () =>
          document.getElementById('winOverlay')?.open === false &&
          document.getElementById('restartFloat')?.classList.contains('show')
      )
    );
    await page.evaluate(() => document.getElementById('winReopenBtn')?.click());
    await sleep(1000);

    // ---- 375×667 竖屏: 可滚可关 ----
    await page.setViewport({ width: 375, height: 667, deviceScaleFactor: 1 });
    await sleep(300);
    const m375 = await dialogMetrics(page);
    await shot(page, 'after-selfwin-375x667.png');
    const scoresIn375 = await page.evaluate(() => {
      const b = document.querySelector('#winInfo .winScores')?.getBoundingClientRect();
      const i = document.getElementById('winInfo')?.getBoundingClientRect();
      const c = document.getElementById('winCard')?.getBoundingClientRect();
      return {
        scoresTop: Math.round(b?.top || 0),
        scoresBottom: Math.round(b?.bottom || 0),
        infoBottom: Math.round(i?.bottom || 0),
        cardBottom: Math.round(c?.bottom || 0),
        infoTop: Math.round(i?.top || 0),
        cardTop: Math.round(c?.top || 0),
      };
    });
    state.metrics375 = m375;
    state.scoresIn375 = scoresIn375;
    check(
      '375×667: 卡片与关闭按钮都在视口内 (可关) + 按钮命中自己',
      m375.cardInViewport && m375.btnInViewport && m375.btnHitSelf,
      m375
    );
    check(
      '375×667: 内容溢出时 #winInfo 可滚动 (overflow-y auto; scrollHeight>clientHeight)',
      m375.infoOverflowY === 'auto' && m375.infoScrollable,
      { overflowY: m375.infoOverflowY, sh: m375.infoScrollH, ch: m375.infoClientH }
    );
    await page.evaluate(() => {
      const i = document.getElementById('winInfo');
      i.scrollTop = i.scrollHeight;
    });
    await sleep(150);
    const m375b = await dialogMetrics(page);
    await shot(page, 'after-selfwin-375x667-bottom.png');
    check(
      '375×667: 滚到底后 scrollTop>0, 关闭按钮仍在原位/视口内可点',
      m375b.infoScrollTop > 0 && m375b.btnInViewport && m375b.btnHitSelf,
      { st: m375b.infoScrollTop, btn: m375b.btn }
    );
    const ow = await page.evaluate(() => ({
      infoScrollW: document.getElementById('winInfo').scrollWidth,
      infoClientW: document.getElementById('winInfo').clientWidth,
      docScrollW: document.documentElement.scrollWidth,
      innerW: innerWidth,
      docHScroll: document.documentElement.scrollWidth > innerWidth + 1,
    }));
    check(
      '375×667: 无横向溢出 (scrollWidth<=innerWidth+1)',
      ow.docHScroll === false && ow.infoScrollW <= ow.innerW + 1,
      ow
    );

    // 长番型: 克隆 24 行 (模拟 30 项+) → 仍可滚, 关闭按钮不裁切
    await page.evaluate(() => {
      const table = document.querySelector('#winInfo .winFan');
      const rows = [...table.querySelectorAll('.winFanRow')];
      for (let k = 0; k < 24; k++) {
        const copy = rows[k % rows.length].cloneNode(true);
        copy.querySelector('.fname').textContent = copy.querySelector('.fname').textContent + '·' + (k + 1);
        table.insertBefore(copy, table.querySelector('.winFanTotal'));
      }
      document.getElementById('winInfo').scrollTop = 0;
    });
    await sleep(150);
    const mLong = await dialogMetrics(page);
    await page.evaluate(() => {
      const i = document.getElementById('winInfo');
      i.scrollTop = i.scrollHeight;
    });
    await sleep(120);
    const mLongB = await dialogMetrics(page);
    await shot(page, 'after-selfwin-375x667-long.png');
    check(
      '375×667 长番型(32行): 高度增/可滚到底, 关闭按钮始终可见可点',
      mLong.infoScrollH > m375.infoScrollH + 100 &&
        mLongB.infoScrollTop > 0 &&
        mLongB.btnInViewport &&
        mLongB.btnHitSelf &&
        mLongB.btn.bottom === m375b.btn.bottom,
      { before: m375.infoScrollH, after: mLong.infoScrollH, st: mLongB.infoScrollTop, btnBottom: mLongB.btn.bottom }
    );

    // ---- 812×375 矮横屏 ----
    await page.setViewport({ width: 812, height: 375, deviceScaleFactor: 1 });
    await sleep(300);
    const mLand = await dialogMetrics(page);
    await shot(page, 'after-selfwin-812x375.png');
    state.metrics812 = mLand;
    check(
      '812×375 矮横屏: 卡片不出屏 + 关闭按钮在视口内可点 + 内容可滚',
      mLand.cardInViewport &&
        mLand.btnInViewport &&
        mLand.btnHitSelf &&
        mLand.infoOverflowY === 'auto' &&
        mLand.infoScrollable,
      mLand
    );
    await page.evaluate(() => {
      const i = document.getElementById('winInfo');
      i.scrollTop = i.scrollHeight;
    });
    await sleep(120);
    const mLandB = await dialogMetrics(page);
    check(
      '812×375: 滚到底仍可点关闭 (按钮位置不变)',
      mLandB.infoScrollTop > 0 && mLandB.btnInViewport && mLandB.btnHitSelf && mLandB.btn.bottom === mLand.btn.bottom,
      mLandB
    );

    // ---- prefers-reduced-motion: 动画关闭但内容全可见 ----
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await sleep(200);
    const rm = await page.evaluate(() => {
      const card = document.getElementById('winCard');
      const seal = document.querySelector('#winInfo .fb-seal');
      const hero = document.querySelector('#winInfo .fb-hero-copy');
      return {
        cardAnim: getComputedStyle(card).animationName,
        sealAnim: getComputedStyle(seal).animationName,
        heroAnim: getComputedStyle(hero).animationName,
        heroOpacity: getComputedStyle(hero).opacity,
        sealOpacity: getComputedStyle(seal).opacity,
        cardOpacity: getComputedStyle(card).opacity,
        rowOpacity: getComputedStyle(document.querySelector('#winInfo .winFanRow')).opacity,
      };
    });
    check(
      'prefers-reduced-motion: 结算关键帧动画被关闭且内容立即可见 (opacity=1)',
      rm.cardAnim === 'none' &&
        rm.sealAnim === 'none' &&
        rm.heroAnim === 'none' &&
        rm.heroOpacity === '1' &&
        rm.sealOpacity === '1' &&
        rm.cardOpacity === '1' &&
        rm.rowOpacity === '1',
      rm
    );
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    check('selfwin: 无 pageerror / console.error', page.__errors.length === 0, page.__errors.slice(0, 5));
    await closeRoom(R, page);
  } catch (e) {
    state.selfError = String((e && e.stack) || e);
    check('selfwin: 流程无异常', false, String((e && e.message) || e));
    try {
      state.selfErrors = page.__errors.slice(0, 8);
    } catch {}
    try {
      await closeRoom(R, page);
    } catch {}
  }
}

// 在页面内装 MutationObserver: 认领条一出现就按 mode 自动点击 + 记录每次认领 (避开 Node<->页面 evaluate 延迟造成 8s 窗口擦肩)
async function installAutoClaim(page, mode) {
  await page.evaluate((mode) => {
    window.__offerLog = [];
    window.__autoClaim = mode;
    const btnHost = document.getElementById('claimBtns');
    const bar = document.getElementById('claimBar');
    const norm = (s) => s.replace(/[（(]\s*\d+\s*s\s*[）)]\s*$/, '');
    const record = () => {
      if (!bar.classList.contains('show')) return;
      const bs = [...btnHost.querySelectorAll('button')].map((b) => ({
        text: b.textContent.trim(),
        cls: b.className,
        disabled: b.disabled,
      }));
      if (!bs.length) return;
      const sub = document.getElementById('claimSub')?.textContent || '';
      const key = norm(sub);
      let entry = window.__offerLog[window.__offerLog.length - 1];
      if (!entry || entry.key !== key) {
        entry = { t: performance.now(), sub, key, bs, clicked: false };
        window.__offerLog.push(entry);
      }
      const m = window.__autoClaim;
      if (!m || entry.clicked) return;
      let btn = null;
      if (m === 'win') btn = btnHost.querySelector('button.cb-win');
      else if (m === 'pong')
        btn = [...btnHost.querySelectorAll('button.cb-pong')].find((b) => b.textContent.trim() === '碰');
      else if (m === 'kong')
        btn = [...btnHost.querySelectorAll('button.cb-kong')].find((b) => b.textContent.trim() === '杠');
      else if (m === 'ckong') btn = btnHost.querySelector('button.cb-ckong');
      if (btn && !btn.disabled && btn.isConnected && btn.getClientRects().length) {
        entry.clicked = true;
        entry.clickAt = performance.now();
        btn.click();
      }
    };
    window.__claimRecord = record;
    new MutationObserver(record).observe(btnHost, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    new MutationObserver(record).observe(bar, { attributes: true, attributeFilter: ['class'] });
  }, mode);
}

// 页面内记录 callout (生成即记录文本/语义/指针穿透/层属性), 便于 Node 轮询慢时仍能断言
async function installCalloutRecorder(page) {
  await page.evaluate(async () => {
    const mod = await import('/src/ui/feedback-ui.ts');
    window.__fbmod = mod;
    mod.FEEDBACK_TIMING.holdMs = 3000; // 仅本次截图取证延长 hold (默认 1250); 用后自动清理不变
    window.__calloutLog = [];
    const scan = () => {
      const n = document.querySelector('#feedbackLayer .fb-meld');
      if (!n) return;
      const arr = window.__calloutLog;
      if (arr.length && arr[arr.length - 1].node === n) return;
      const layer = document.getElementById('feedbackLayer');
      const r = n.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const cs = getComputedStyle(n);
      arr.push({
        node: n,
        t: performance.now(),
        kind: n.dataset.kind,
        word: n.querySelector('.fb-meld-word')?.textContent || '',
        tile: n.querySelector('.fb-meld-tile')?.textContent || '',
        kicker: n.querySelector('.fb-meld-kicker')?.textContent || '',
        detail: n.querySelector('.fb-meld-detail')?.textContent || '',
        text: (n.textContent || '').replace(/\s+/g, ' ').trim(),
        count: document.querySelectorAll('#feedbackLayer .fb-meld').length,
        layerAriaHidden: layer?.getAttribute('aria-hidden') || null,
        layerPointer: layer ? getComputedStyle(layer).pointerEvents : null,
        nodePointer: cs.pointerEvents,
        hitInLayer: !!(hit && hit.closest && hit.closest('#feedbackLayer')),
        opacity: cs.opacity,
        animationName: cs.animationName,
      });
    };
    new MutationObserver(scan).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'data-state'],
    });
    window.__scanCallout = scan;
    scan();
  });
}

// SWIFT-SHADER 下 1280×800 的 3D 帧可能卡住主线程数秒, 让 8s 认领窗口在客户端处理 CLAIM_OFFER 前就过期。
// 仅自动化断言阶段冻结 rAF (此后不再出 3D 动画帧, 但 WS/DOM/计时器照常), 截图/交互仍走真实页面。
async function freezeRender(page) {
  await page.evaluate(() => {
    if (window.__rafFrozen) return;
    window.__rafFrozen = true;
    window.requestAnimationFrame = () => 0;
  });
}

async function runPointWinScenario(locale) {
  const en = locale === 'en';
  const names = en ? NAMES_EN : NAMES_ZH;
  const tag = en ? 'pointwin-EN' : 'pointwin';
  console.log('\n=== scenario: manual-point-win (' + tag + ') ===');
  const R = await findRoomWithDealer0(names);
  R.bots[0].wantDiscard = (t) => t.type === 'wan' && String(t.value) === '5';
  const page = await newGamePage(R, { locale, name: names[0] });
  try {
    await testDeal(page, 'manual-point-win');
    await waitMyTurn(page);
    const hint = await dismissSelfIfAny(page);
    check(tag + ': 发牌后自摸选项已过 (自摸胡/过)', hint.startsWith('dismissed'), hint);
    await freezeRender(page);
    // 页面内 MutationObserver: 5万认领条出现的第一时间自动点 胡 (规避 Node evaluate 慢导致 8s 窗口过期)
    await installAutoClaim(page, 'win');
    await discardTile(page, 'wan', 6);
    await waitFor(
      () => page.evaluate(() => document.getElementById('winOverlay')?.open === true),
      25000,
      80,
      'win dialog'
    );
    const offers = await page.evaluate(() =>
      window.__offerLog.map((e) => ({ sub: e.sub, clicked: e.clicked, bs: e.bs }))
    );
    state['offer_' + tag] = offers;
    console.log('OFFERS', tag, JSON.stringify(offers));
    console.log(
      'SENT',
      tag,
      JSON.stringify(await page.evaluate(() => window.__sentLog.filter((x) => /claim|discard/i.test(x.data)).slice(-8)))
    );
    const offer = offers.find((e) => e.clicked);
    if (!offer) throw new Error('no auto-clicked offer: ' + JSON.stringify(offers).slice(0, 400));
    const winTxt = en ? 'Win' : '胡';
    const pongTxt = en ? 'Pung' : '碰';
    check(
      tag + ': 认领条含 胡:cb-win / 碰:cb-pong / 过:cb-pass (出现即点)',
      offer.bs.some((b) => b.text === winTxt && b.cls === 'cb-win') &&
        offer.bs.some((b) => b.text === pongTxt && b.cls === 'cb-pong') &&
        offer.bs.some((b) => b.cls === 'cb-pass'),
      offer.bs
    );
    check(
      tag + ': 认领副标题为点炮者的牌 (西/西家 5万)',
      en ? /West/.test(offer.sub) && /5W/.test(offer.sub) : /西/.test(offer.sub) && /5万/.test(offer.sub),
      offer.sub
    );
    await sleep(800);
    await shot(page, 'after-' + tag + '.png');
    const d = await collectWinDom(page);
    state['win_' + tag] = d;
    if (en) {
      check(
        'pointwin-EN: 英文文案 (Winner / Win on discard / Shooter / Dealt in / →)',
        d.rootMethod === 'point' &&
          d.kicker.startsWith('Winner') &&
          d.badge === 'Win on discard' &&
          d.note === 'Shooter pays' &&
          d.duelRoles.join('|') === 'Shooter|Winner' &&
          d.duelArrow.includes('Dealt in') &&
          d.duelArrow.includes('→'),
        { kicker: d.kicker, badge: d.badge, note: d.note, roles: d.duelRoles, arrow: d.duelArrow }
      );
      check(
        'pointwin-EN: 新文案无中文硬编码 (玩家/牌名用英文测试名)',
        !/[\u4e00-\u9fff]/.test(
          [d.kicker, d.heroText || '', d.badge, d.note, d.duelText, d.duelArrow, d.tags.join(''), d.infoText].join(' ')
        ),
        d.infoText.slice(0, 300)
      );
      check(
        'pointwin-EN: 点炮关系 (Alice→You) 与和牌张 5W 仍完整',
        d.duelCount === 1 &&
          d.duelFrom === '1' &&
          d.duelTo === '0' &&
          d.duelText.includes('Alice') &&
          d.duelText.includes('You') &&
          d.handWinning.length === 1 &&
          /5/.test(d.handWinning[0]),
        { duel: d.duelText, winTile: d.handWinning }
      );
    } else {
      check(
        'pointwin: data-fb-method=point, 赢家 0, 点炮 1',
        d.rootMethod === 'point' &&
          d.method === 'point' &&
          d.seatAttr === '0' &&
          d.fromAttr === '1' &&
          d.selfAttr === '0' &&
          d.cardMethod === 'point' &&
          d.cardFrom === '1',
        { m: d.method, seat: d.seatAttr, from: d.fromAttr }
      );
      check(
        'pointwin: 赢家座位+名 (南 / 东家你) 与方法徽标 点炮胡 + 点炮者付番',
        d.seatChip === '南' && d.winnerName === '东家你' && d.badge === '点炮胡' && d.note.includes('点炮者付番'),
        { seat: d.seatChip, name: d.winnerName, badge: d.badge, note: d.note }
      );
      check(
        'pointwin: 点炮关系 .fb-duel: 点炮者(西·南家小明) → 胡牌者(南·东家你), data 1→0',
        d.duelCount === 1 &&
          d.duelFrom === '1' &&
          d.duelTo === '0' &&
          d.duelSeats.join('|') === '西|南' &&
          d.duelRoles.join('|') === '点炮者|胡牌者' &&
          d.duelText.includes('南家小明') &&
          d.duelText.includes('东家你') &&
          d.duelArrow.includes('点炮') &&
          d.duelArrow.includes('→'),
        { seats: d.duelSeats, roles: d.duelRoles, text: d.duelText, arrow: d.duelArrow }
      );
      check(
        'pointwin: 和牌张=5万 (chip + 手牌 14 张且唯一 is-winning=5万)',
        d.winningTileChip.includes('5万') &&
          d.winningTileChip.includes('和牌张') &&
          d.handCount === 14 &&
          d.handWinning.length === 1 &&
          d.handWinning[0].startsWith('5万'),
        { chip: d.winningTileChip, n: d.handCount, win: d.handWinning }
      );
      check(
        'pointwin: 总分: 赢家0(+12)/点炮1(-12) 带文字标签 赢家/点炮; 分差零和',
        d.scoreCells === 4 &&
          d.winnerCells.join() === '0' &&
          d.shooterCells.join() === '1' &&
          d.tags.includes('赢家') &&
          d.tags.includes('点炮') &&
          d.deltas.map((x) => parseSigned(x.sub)).reduce((a, b) => a + b, 0) === 0,
        { cells: d.scoreCells, win: d.winnerCells, shoot: d.shooterCells, tags: d.tags, deltas: d.deltas }
      );
      check('pointwin: 番型 7 行 / 合计 12 番', d.fanRows === 7 && d.fanTotal === '12 番', {
        rows: d.fanRows,
        total: d.fanTotal,
      });
      check(
        'pointwin: 关闭按钮在视口内; 焦点/aria 不倒退',
        d.open &&
          d.activeId === 'winCloseBtn' &&
          d.describedby === 'winInfo' &&
          d.closeBtn.visible &&
          d.closeBtn.bottom <= d.innerH,
        { active: d.activeId, close: d.closeBtn }
      );
      const m = await dialogMetrics(page);
      state.metricsPoint = m;
      check(
        'pointwin@1280×800: 卡片不出屏 + 总分在首屏可见 + 关闭按钮命中自己',
        m.cardInViewport &&
          m.btnInViewport &&
          m.btnHitSelf &&
          (await page.evaluate(() => {
            const b = document.querySelector('#winInfo .winScores')?.getBoundingClientRect();
            const i = document.getElementById('winInfo')?.getBoundingClientRect();
            return !!b && !!i && b.bottom <= i.bottom + 1;
          })),
        m
      );
    }
    check(tag + ': 无 pageerror / console.error', page.__errors.length === 0, page.__errors.slice(0, 5));
    await closeRoom(R, page);
  } catch (e) {
    state['error_' + tag] = String((e && e.stack) || e);
    check(tag + ': 流程无异常', false, String((e && e.message) || e));
    try {
      state['errors_' + tag] = page.__errors.slice(0, 8);
    } catch {}
    try {
      await closeRoom(R, page);
    } catch {}
  }
}

async function runMeldScenario(scenario, label, opts = {}) {
  console.log('\n=== scenario: manual-' + scenario + ' (' + label + ') ===');
  const R = await findRoomWithDealer0();
  if (opts.discard) R.bots[0].wantDiscard = (t) => t.type === 'wan' && String(t.value) === String(opts.wantValue || 4);
  const page = await newGamePage(R);
  try {
    const autoMode =
      scenario === 'pong' ? 'pong' : scenario === 'kong' ? 'kong' : scenario === 'ckong' ? 'ckong' : null;
    if (autoMode) await installAutoClaim(page, autoMode);
    await installCalloutRecorder(page);
    if (!opts.discard) await freezeRender(page); // ckong: 发牌前冻结 3D 帧; 其余场景在过掉自摸提示后冻结
    await testDeal(page, 'manual-' + scenario);
    if (opts.discard) {
      await waitMyTurn(page);
      const hint = await dismissSelfIfAny(page);
      state['hint_' + label] = hint;
      await freezeRender(page);
      await discardTile(page, 'wan', opts.discard);
    }
    // 页面内 observer 已在认领条出现瞬间点下目标按钮; 这里只等日志落盘
    await waitFor(
      () => page.evaluate(() => window.__offerLog.some((e) => e.clicked)),
      25000,
      100,
      'auto clicked ' + label
    );
    const offers = await page.evaluate(() =>
      window.__offerLog.map((e) => ({ sub: e.sub, clicked: e.clicked, bs: e.bs }))
    );
    state['offer_' + label] = offers;
    console.log('MELD_OFFERS', label, JSON.stringify(offers));
    console.log(
      'MELD_DEBUG',
      label,
      JSON.stringify(await page.evaluate(() => ({ recv: window.__recv.slice(-18), sent: window.__sentLog.slice(-5) })))
    );
    const offer = offers.find((e) => e.clicked);
    const target = offer && offer.bs.find((b) => b.text.includes(opts.buttonText) && b.cls.includes(opts.buttonClass));
    check(
      label + ': 认领按钮 ' + opts.buttonText + ' 带 ' + opts.buttonClass + ' 强调类 (出现即点)',
      !!target,
      offer || offers
    );
    // 等页面内 callout 记录 (生成即同步记录, 已延长 hold 便于截图)
    await waitFor(() => page.evaluate(() => window.__calloutLog.length > 0), 10000, 100, 'callout log ' + label);
    await shot(page, 'after-' + label + '.png');
    const c = await page.evaluate(() => {
      const e = window.__calloutLog[0];
      const o = {};
      for (const k of Object.keys(e)) if (k !== 'node') o[k] = e[k];
      o.exists = true;
      return o;
    });
    state['callout_' + label] = c;
    const mSub = /^(.+?)\s*打出\s*(.+?)（\d+s）/.exec(offer?.sub || '');
    const wantTile = opts.expectTile || (mSub ? mSub[2].trim() : '');
    const wantFrom = mSub ? mSub[1].trim() : '';
    const wantDetail = opts.expectDetail || (wantFrom ? [wantFrom, '打出'] : []);
    check(
      label + ': callout data-kind=' + opts.expectKind + ', 文字含 ' + opts.expectWord + ' + 牌名(' + wantTile + ')',
      c.kind === opts.expectKind && c.word === opts.expectWord && !!wantTile && c.tile === wantTile,
      { kind: c.kind, word: c.word, tile: c.tile, wantTile, text: c.text }
    );
    check(
      label + ': callout 说明 (谁+来源) 与语义',
      c.kicker.includes('南') && c.kicker.includes('东家你') && wantDetail.every((s) => c.detail.includes(s)),
      { kicker: c.kicker, detail: c.detail, wantDetail }
    );
    check(
      label + ': #feedbackLayer aria-hidden + pointer-events:none; callout 自身不拦点击 (elementFromPoint 命中下层)',
      c.layerAriaHidden === 'true' && c.layerPointer === 'none' && c.nodePointer === 'none' && c.hitInLayer === false,
      { aria: c.layerAriaHidden, lp: c.layerPointer, np: c.nodePointer, hit: c.hitInLayer, hitTag: c.hitTag }
    );
    check(label + ': 单槽 (仅 1 个 .fb-meld)', c.count === 1, c.count);
    // 自动清理
    await waitCalloutGone(page);
    check(
      label + ': 自动过期后无残留 (#feedbackLayer/.fb-meld 清理)',
      await page.evaluate(() => !document.getElementById('feedbackLayer')),
      true
    );
    state['meld_' + label] = await page.evaluate(() => ({
      melds: window.__handState?.meldGroups?.[0]?.map((g) => g.kind) || [],
      toast: document.getElementById('toast')?.textContent,
    }));
    check(
      label + ': MELD_BC 生效 (meldGroups 含 ' + opts.expectKind + ')',
      (state['meld_' + label].melds || []).includes(opts.expectKind),
      state['meld_' + label]
    );
    check(label + ': 无 pageerror', page.__errors.length === 0, page.__errors.slice(0, 5));

    if (opts.after) await opts.after(page, R, label);
    await closeRoom(R, page);
  } catch (e) {
    state['error_' + label] = String((e && e.stack) || e);
    check(label + ': 流程无异常', false, String((e && e.message) || e));
    try {
      state['errors_' + label] = page.__errors.slice(0, 8);
    } catch {}
    try {
      await closeRoom(R, page);
    } catch {}
  }
}

async function reducedMotionCallout(page) {
  console.log('\n=== reduced motion: callout + 队列 ===');
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await sleep(150);
  const first = await page.evaluate(async () => {
    const mod = await import('/src/ui/feedback-ui.ts');
    window.__fbmod = mod;
    mod.FEEDBACK_TIMING.holdMs = 500;
    mod.FEEDBACK_TIMING.leaveMs = 120;
    mod.showMeldCallout({ seat: 2, kind: 'ckong', mySeat: 0, seatName: '西家阿青', tile: '9筒' });
    mod.showMeldCallout({ seat: 3, kind: 'kong', upgrade: true, mySeat: 0, seatName: '北家老周', tile: '1万' });
    mod.showMeldCallout({ seat: 1, kind: 'pong', mySeat: 0, seatName: '南家小明', tile: '3万' });
    mod.showMeldCallout({ seat: 1, kind: 'pong', mySeat: 0, seatName: '南家小明', tile: '2万' });
    const nodes = [...document.querySelectorAll('#feedbackLayer .fb-meld')];
    const n = nodes[0];
    const cs = n ? getComputedStyle(n) : null;
    return {
      activeCount: nodes.length,
      kind: n?.dataset.kind,
      word: n?.querySelector('.fb-meld-word')?.textContent,
      detail: n?.querySelector('.fb-meld-detail')?.textContent,
      opacity: cs?.opacity,
      anim: cs?.animationName,
      transform: cs?.transform,
      layerCount: document.querySelectorAll('#feedbackLayer').length,
    };
  });
  state.reducedFirst = first;
  check(
    'reduced-motion: 新增 callout 无关键帧动画 (animationName=none), 立即 opacity=1 / 无位移, 仅 1 个活跃',
    first.opacity === '1' &&
      first.anim === 'none' &&
      first.transform === 'none' &&
      first.activeCount === 1 &&
      first.kind === 'ckong',
    first
  );
  // 第一条 (ckong) hold=500ms 后应自动切到下一条 (enqueue 的 kong → 队列会丢旧留新, 只保留最新两条)
  let mid = null;
  const tq = Date.now();
  while (Date.now() - tq < 3000) {
    mid = await page.evaluate(() => ({
      active: [...document.querySelectorAll('#feedbackLayer .fb-meld')].map((n) => ({
        kind: n.dataset.kind,
        word: n.querySelector('.fb-meld-word')?.textContent,
        state: n.dataset.state,
      })),
      count: document.querySelectorAll('#feedbackLayer .fb-meld').length,
    }));
    if (mid.count === 1 && mid.active[0]?.kind !== 'ckong') break;
    await sleep(40);
  }
  state.reducedMid = mid;
  check(
    '队列: 第一条结束后按序播下一条 (仍单槽, 不堆叠)',
    mid && mid.count === 1 && mid.active[0]?.kind === 'pong',
    mid
  );
  await waitCalloutGone(page);
  const end = await page.evaluate(() => ({
    nodes: document.querySelectorAll('#feedbackLayer .fb-meld').length,
    layer: !!document.getElementById('feedbackLayer'),
  }));
  check('队列: 全部播完后清理干净 (无 .fb-meld / #feedbackLayer)', end.nodes === 0 && end.layer === false, end);

  // addKong 文案区分
  const extra = await page.evaluate(async () => {
    const mod = window.__fbmod || (await import('/src/ui/feedback-ui.ts'));
    mod.FEEDBACK_TIMING.holdMs = 5000;
    mod.FEEDBACK_TIMING.leaveMs = 120;
    mod.showMeldCallout({ seat: 0, kind: 'addKong', upgrade: true, mySeat: 0, seatName: '东家你', tile: '7万' });
    await new Promise((r) => setTimeout(r, 60));
    const n = document.querySelector('#feedbackLayer .fb-meld');
    return {
      kind: n?.dataset.kind,
      word: n?.querySelector('.fb-meld-word')?.textContent,
      tile: n?.querySelector('.fb-meld-tile')?.textContent,
      detail: n?.querySelector('.fb-meld-detail')?.textContent,
      count: document.querySelectorAll('#feedbackLayer .fb-meld').length,
    };
  });
  state.addKong = extra;
  check(
    '续杠: kind=addKong, 文字=续杠, 有独立说明; 与明杠/暗杠区分',
    extra.kind === 'addKong' &&
      extra.word === '续杠' &&
      extra.tile === '7万' &&
      !!extra.detail &&
      extra.detail.includes('补杠'),
    extra
  );
  await page.evaluate(() => window.__fbmod?.clearMeldCallouts());
  const afterClear = await page.evaluate(() => ({
    nodes: document.querySelectorAll('#feedbackLayer .fb-meld').length,
    layer: !!document.getElementById('feedbackLayer'),
  }));
  check('clearMeldCallouts(): 立即清空并移除 layer', afterClear.nodes === 0 && afterClear.layer === false, afterClear);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
}

async function drawSynthetic() {
  console.log('\n=== synthetic: draw report (dynamic import) ===');
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  try {
    await page.goto(BASE + '/game.html?mode=single&seat=0&name=DrawTest&dbg=1', {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });
    await sleep(1200);
    const out = await page.evaluate(async () => {
      const mod = await import('/src/ui/feedback-ui.ts');
      const host = document.createElement('div');
      host.id = 'fbDrawHost';
      host.style.width = '420px';
      document.body.appendChild(host);
      mod.renderWinReport(host, {
        draw: true,
        selfDraw: false,
        winnerSeat: -1,
        fromSeat: -1,
        mySeat: 0,
        scores: [1, -2, 2, -1],
        prevScores: [0, 0, 0, 0],
        fan: 0,
        breakdown: [],
        winningTile: '',
        tenpai: [true, false, true, false],
        nextDealer: 0,
        repeatDealer: true,
        names: ['南家', '西家', '北家', '东家'],
        handTiles: null,
      });
      const q = (s) => host.querySelector(s);
      const r = {
        rootMethod: q('.fb-win')?.dataset.method,
        hero: q('.fb-hero')?.textContent.replace(/\s+/g, ' ').trim(),
        seal: q('.fb-seal-glyph')?.textContent,
        duel: !!q('.fb-duel'),
        cells: host.querySelectorAll('.wsCell').length,
        winnerCells: host.querySelectorAll('.wsCell.is-winner').length,
        tenpai: [...host.querySelectorAll('.fb-tenpai-chip')].map((e) => e.textContent),
        hand: host.querySelectorAll('.fb-hand-tile').length,
        infoAttrs: [host.dataset.fbMethod, host.dataset.fbSeat, host.dataset.fbFromSeat, host.dataset.fbSelfdraw],
        text: host.textContent.replace(/\s+/g, ' ').trim().slice(0, 300),
      };
      host.remove();
      return r;
    });
    state.draw = out;
    check(
      '流局: method=draw, 无赢家/点炮, 听牌 4 章, 总分与分差保留, 无手牌',
      out.rootMethod === 'draw' &&
        out.seal === '流' &&
        out.duel === false &&
        out.cells === 4 &&
        out.winnerCells === 0 &&
        out.tenpai.length === 4 &&
        out.hand === 0 &&
        out.infoAttrs.join(',') === 'draw,-1,-1,0',
      out
    );
    check('流局: hero 文案为 流局 + 牌墙已空提示', /流局/.test(out.hero) && /牌墙已空/.test(out.hero), out.hero);
  } catch (e) {
    state.drawError = String((e && e.stack) || e);
    check('流局 synthetic: 无异常', false, String((e && e.message) || e));
  } finally {
    await page.close();
  }
}

// ============================================================
// main
// ============================================================
async function main() {
  server = await startServer();
  browser = await puppeteer.launch({
    headless: true,
    executablePath: EDGE,
    args: [
      '--no-sandbox',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--hide-scrollbars',
      '--force-color-profile=srgb',
      '--mute-audio',
    ],
    defaultViewport: { width: 1280, height: 800 },
  });
  const only = (process.env.FB_ONLY || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  const want = (k) => only.length === 0 || only.includes(k);
  try {
    if (want('selfwin')) await scenarioSelfWin();
    if (want('pointwin')) await runPointWinScenario('zh');
    if (want('pointwin-en')) await runPointWinScenario('en');
    if (want('pong'))
      await runMeldScenario('pong', 'pong', {
        discard: 9,
        buttonClass: 'cb-pong',
        buttonText: '碰',
        expectKind: 'pong',
        expectWord: '碰',
        expectTile: '4万',
        expectDetail: ['西', '打出'],
        after: reducedMotionCallout,
      });
    if (want('kong'))
      await runMeldScenario('kong', 'kong', {
        discard: 9,
        buttonClass: 'cb-kong',
        buttonText: '杠',
        expectKind: 'kong',
        expectWord: '明杠',
        expectTile: null,
        expectDetail: null,
      });
    if (want('ckong'))
      await runMeldScenario('ckong', 'ckong', {
        buttonClass: 'cb-ckong',
        buttonText: '暗杠',
        expectKind: 'ckong',
        expectWord: '暗杠',
        expectTile: '4万',
        expectDetail: ['四张归位'],
      });
    if (want('draw')) await drawSynthetic();
  } catch (e) {
    state.fatal = String((e && e.stack) || e);
    check('main: 无未捕获异常', false, String((e && e.message) || e));
  } finally {
    try {
      await browser.close();
    } catch {}
    try {
      server.child.kill();
    } catch {}
    try {
      fs.rmSync(server.tmp, { recursive: true, force: true });
    } catch {}
    evidence.finishedAt = new Date().toISOString();
    evidence.summary = { total: checks.length, passed: checks.length - failed, failed };
    evidence.checks = checks;
    const _stateCopy = {};
    for (const _k of Object.keys(state)) if (_k !== 'evidence') _stateCopy[_k] = state[_k];
    evidence.state = _stateCopy;
    fs.writeFileSync(path.join(OUT_DIR, process.env.FB_RESULT || 'result.json'), JSON.stringify(evidence, null, 2));
    console.log('\nSUMMARY ' + JSON.stringify(evidence.summary));
    if (failed > 0) process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error('FATAL', (e && e.stack) || e);
  process.exitCode = 1;
});

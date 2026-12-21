// ============================================================
// test/fix-ui-p2-ui16-browser.mjs — UI-16 布局浏览器断言 (Edge, 真实计算样式)
// ------------------------------------------------------------
// 先启服务: $env:PORT='18176'; $env:NODE_ENV='development'; $env:MANUAL_TEST='1'; node server.ts
// 然后:     node test/fix-ui-p2-ui16-browser.mjs
// 用单机模式走到我的出牌回合, 量 1280x800 / 1024x768 / 1400x900 的左对局面板:
// 底注完整、4 行玩家完整、无滚动裁切、与战况日志不重叠; 另模拟填满日志高度复测。
// 截图写入 tmp/fix-ui-p2-ui16/ (1280x800 为主证据)。
// ============================================================
/* global getComputedStyle, localStorage */
import puppeteer from 'puppeteer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.P2_UI_PORT || 18176);
const BASE = process.env.P2_UI_BASE || 'http://127.0.0.1:' + PORT;
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT_DIR = path.join(ROOT, 'tmp', 'fix-ui-p2-ui16');
fs.mkdirSync(OUT_DIR, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
let failed = 0;
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: detail === undefined ? '' : detail });
  if (ok) console.log('PASS', name);
  else {
    failed++;
    console.log('FAIL', name, JSON.stringify(detail));
  }
}

async function main() {
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: EDGE,
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'queju-p2ui16-')),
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
  const errors = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.evaluateOnNewDocument(() => {
      try {
        localStorage.setItem('mj_locale', 'zh');
      } catch {}
    });
    await page.goto(BASE + '/game.html?mode=single&seat=0&name=UI16Probe&dbg=1', {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });
    // 单机走到「我的出牌回合」: 底注 + 4 行玩家 + 倒计时都出现的布局状态 (UI-16 场景)
    const t0 = Date.now();
    let st = null;
    while (Date.now() - t0 < 45000) {
      st = await page.evaluate(() => {
        const g = window.__gameState;
        const vis = (id) => {
          const e = document.getElementById(id);
          return !!e && getComputedStyle(e).display !== 'none' && !e.hidden;
        };
        return {
          phase: g?.phase,
          turn: g?.currentTurn,
          my: g?.MY_SEAT,
          roll: vis('diceCenter') && !document.getElementById('rollBtn')?.disabled,
          deal: vis('dealCenter') && !document.getElementById('dealBtn')?.disabled,
          playRow: document.getElementById('playRow')?.classList.contains('show'),
          hand: window.__handState?.myHand?.length,
        };
      });
      if (st.playRow && st.phase === 'play' && st.turn === 0) break;
      if (st.roll) {
        try {
          await page.click('#rollBtn');
        } catch {}
        await sleep(250);
        continue;
      }
      if (st.deal) {
        try {
          await page.click('#dealBtn');
        } catch {}
        await sleep(250);
        continue;
      }
      await sleep(200);
    }
    if (!(st.playRow && st.phase === 'play' && st.turn === 0))
      throw new Error('single-player did not reach my turn: ' + JSON.stringify(st));
    await sleep(300);

    const measure = async () =>
      page.evaluate(() => {
        const rect = (e) => {
          if (!e) return null;
          const b = e.getBoundingClientRect();
          return {
            x: +b.x.toFixed(1),
            y: +b.y.toFixed(1),
            w: +b.width.toFixed(1),
            h: +b.height.toFixed(1),
            top: +b.top.toFixed(1),
            bottom: +b.bottom.toFixed(1),
          };
        };
        const panel = document.getElementById('leftPanel');
        const body = document.getElementById('leftBody');
        const note = panel.querySelector('.panel-note');
        const players = document.getElementById('playersBox');
        const log = document.getElementById('logPanel');
        const pb = panel.getBoundingClientRect(),
          bb = body.getBoundingClientRect(),
          nb = note.getBoundingClientRect(),
          lb = log.getBoundingClientRect();
        const ns = getComputedStyle(note);
        const noteVisible = ns.display !== 'none' && !note.hidden && nb.height > 0 && ns.visibility !== 'hidden';
        const rows = [...players.children].map((r) => {
          const b = r.getBoundingClientRect();
          return {
            top: +b.top.toFixed(1),
            bottom: +b.bottom.toFixed(1),
            h: +b.height.toFixed(1),
            text: r.innerText.replace(/\s+/g, ' ').slice(0, 80),
          };
        });
        return {
          vp: [innerWidth, innerHeight],
          panel: rect(panel),
          body: rect(body),
          note: rect(note),
          noteVisible,
          noteText: note.textContent,
          noteInsidePanel:
            !noteVisible || (nb.top >= pb.top - 0.5 && nb.bottom <= pb.bottom + 0.5 && nb.bottom <= bb.bottom + 0.5),
          bodyScrollHeight: body.scrollHeight,
          bodyClientHeight: body.clientHeight,
          bodyScrollTop: body.scrollTop,
          panelMaxHeight: getComputedStyle(panel).maxHeight,
          log: rect(log),
          logMaxHeight: getComputedStyle(log).maxHeight,
          gapPanelLog: +(lb.top - pb.bottom).toFixed(1),
          worstCaseLogTop: innerHeight - 230 - 150,
          worstCaseGap: +(innerHeight - 230 - 150 - pb.bottom).toFixed(1),
          rows,
          rowCount: rows.length,
          rowsAllInsideBody: rows.every((r) => r.bottom <= bb.bottom + 0.5),
          rowsAllInsidePanel: rows.every((r) => r.bottom <= pb.bottom + 0.5),
        };
      });

    const shot = async (name) => {
      await page.screenshot({ path: path.join(OUT_DIR, name) });
    };
    const out = {};

    // ===== 1280x800: 底注必须完整显示, 4 行玩家完整 =====
    let m = await measure();
    out['1280x800'] = m;
    await shot('ui16-1280x800.png');
    check(
      'UI-16 1280x800 底注可见且完整在面板/可视区内 (无半行裁切)',
      m.noteVisible === true && m.noteInsidePanel === true && m.note.bottom <= 800,
      { panel: m.panel, note: m.note }
    );
    check(
      'UI-16 1280x800 4 行玩家完整可见且面板无纵向滚动裁切',
      m.rowCount === 4 &&
        m.rowsAllInsideBody === true &&
        m.bodyScrollHeight <= m.bodyClientHeight + 1 &&
        m.bodyScrollTop === 0,
      { rows: m.rows, bodyScrollHeight: m.bodyScrollHeight, bodyClientHeight: m.bodyClientHeight }
    );
    check('UI-16 1280x800 与战况日志不重叠 (含日志满高 150px 的最坏情形)', m.gapPanelLog > 0 && m.worstCaseGap > 0, {
      gapPanelLog: m.gapPanelLog,
      worstCaseGap: m.worstCaseGap,
      panel: m.panel,
      log: m.log,
    });

    // ===== 1024x768: 允许“整个隐藏”底注, 但不能半行剪裁/盖日志; 4 行完整 =====
    await page.setViewport({ width: 1024, height: 768, deviceScaleFactor: 1 });
    await sleep(300);
    m = await measure();
    out['1024x768'] = m;
    await shot('ui16-1024x768.png');
    check(
      'UI-16 1024x768 底注整个隐藏(不是半行裁切), 4 行玩家完整且无滚动',
      m.noteVisible === false &&
        m.rowCount === 4 &&
        m.rowsAllInsideBody === true &&
        m.bodyScrollHeight <= m.bodyClientHeight + 1,
      { note: m.note, rows: m.rows, bodyScrollHeight: m.bodyScrollHeight, bodyClientHeight: m.bodyClientHeight }
    );
    check('UI-16 1024x768 与战况日志不重叠 (含日志满高最坏情形)', m.gapPanelLog > 0 && m.worstCaseGap > 0, {
      gapPanelLog: m.gapPanelLog,
      worstCaseGap: m.worstCaseGap,
    });

    // ===== 1400x900: 不回归, 底注完整显示 + 4 行完整 =====
    await page.setViewport({ width: 1400, height: 900, deviceScaleFactor: 1 });
    await sleep(300);
    m = await measure();
    out['1400x900'] = m;
    await shot('ui16-1400x900.png');
    check(
      'UI-16 1400x900 底注完整显示、4 行玩家完整、无滚动',
      m.noteVisible === true &&
        m.noteInsidePanel === true &&
        m.rowCount === 4 &&
        m.rowsAllInsideBody === true &&
        m.bodyScrollHeight <= m.bodyClientHeight + 1,
      { note: m.note, rows: m.rows }
    );
    check('UI-16 1400x900 与战况日志不重叠', m.gapPanelLog > 0 && m.worstCaseGap > 0, {
      gapPanelLog: m.gapPanelLog,
      worstCaseGap: m.worstCaseGap,
    });

    // ===== 用 20 条假日志把战况面板顶到 max-height:150px, 再量 1280x800 =====
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    await sleep(250);
    await page.evaluate(() => {
      const f = document.getElementById('logFeed');
      for (let i = 0; i < 20; i++) {
        const d = document.createElement('div');
        d.className = 'log-item';
        d.textContent = '布局测试日志条目 ' + i;
        f.appendChild(d);
      }
    });
    await sleep(150);
    m = await measure();
    out['1280x800-full-log'] = m;
    await shot('ui16-1280x800-full-log.png');
    check(
      'UI-16 1280x800 日志撑满 150px 时仍不重叠底注/玩家 (gap>0)',
      m.log.h <= 151 &&
        m.noteVisible === true &&
        m.noteInsidePanel === true &&
        m.bodyScrollHeight <= m.bodyClientHeight + 1 &&
        m.gapPanelLog > 0,
      {
        log: m.log,
        gapPanelLog: m.gapPanelLog,
        note: m.note,
        bodyScrollHeight: m.bodyScrollHeight,
        bodyClientHeight: m.bodyClientHeight,
      }
    );

    check('UI-16 浏览器过程无 pageerror', errors.length === 0, errors.slice(0, 5));
    fs.writeFileSync(
      path.join(OUT_DIR, 'result.json'),
      JSON.stringify({ checks, failed, measurements: out, errors }, null, 2)
    );
    console.log('SUMMARY', JSON.stringify({ total: checks.length, failed, outDir: OUT_DIR, errors: errors.length }));
  } finally {
    await browser.close();
  }
}

try {
  await main();
} catch (e) {
  console.log('FATAL', String((e && e.stack) || e));
  failed++;
}
process.exit(failed ? 1 : 0);

// ============================================================
// test/fix-hud-browser.mjs — 第二轮 HUD 真实浏览器验收 (Edge/Puppeteer)
// ------------------------------------------------------------
// 先启隔离端口服务端 (MANUAL_TEST=1, 开发静态直出 public/):
//   $env:PORT='18191'; $env:NODE_ENV='development'; $env:MANUAL_TEST='1'; node server.ts
// 再运行: node test/fix-hud-browser.mjs
// 覆盖:
//   A. 单机 5 视口 1920x1080 / 1440x900 / 1280x800 / 375x667 / 812x375:
//      到我的出牌回合 → 战况记录贴底且不压手牌/不压行动坞/不出屏;
//      日志灌满 20 条仍同高; 展开/收起 + 键盘 Enter; 余牌统计 tab; HUD 折叠;
//      375x667 三个 sheet tabs + 场况 sheet 不再被裁切 (操作按钮全可见)。
//   B. 真实多人房间 manual-self-win: 自摸胡 → 结算弹窗打开 → 左栏赢家横幅/行徽标;
//      关闭弹窗后仍明示; 重看再关仍在; 全员再来一局 → 新局清除。
//   C. 状态级: 点炮/流局文案, 缺席 data-fb-* 时只显示名字+方位 (不出现 undefined);
//      手机 375 的结果胶囊可见; 新局清除。
// 截图: tmp/fix-hud/browser/ (可用 HUD_SHOTS 覆盖), 结果: tmp/fix-hud/browser-result.json
// ============================================================
import puppeteer from 'puppeteer';
import WebSocket from 'ws';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.HUD_PORT || 18191);
const BASE = process.env.HUD_BASE || 'http://127.0.0.1:' + PORT;
const WS_BASE = BASE.replace(/^http/, 'ws');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const SHOTS = process.env.HUD_SHOTS || path.join(ROOT, 'tmp', 'fix-hud', 'browser');
const OUT = process.env.HUD_OUT || path.join(ROOT, 'tmp', 'fix-hud', 'browser-result.json');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
let failed = 0;
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: detail === undefined ? '' : detail });
  if (ok) console.log('PASS', name);
  else {
    failed++;
    console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 1200));
  }
}
async function waitFor(fn, timeout = 30000, step = 150, label = '') {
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
  throw new Error('waitFor timeout ' + label + ' last=' + JSON.stringify(last).slice(0, 500));
}

// ---------- 浏览器内测量: 矩形 / 手牌投影 / 重叠 ----------
async function measure(page) {
  return await page.evaluate(() => {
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
    const shown = (e) => {
      if (!e) return false;
      const c = getComputedStyle(e);
      const b = e.getBoundingClientRect();
      return c.display !== 'none' && c.visibility !== 'hidden' && !e.hidden && b.width > 0 && b.height > 0;
    };
    const get = (id) => document.getElementById(id);
    // 手牌屏幕外接框: 逐牌把 geometry.boundingBox 8 角点投影到屏幕 (用 debug 暴露的 camera, 与渲染器同一个)
    let hand = null;
    try {
      const cam = window.__sceneRefs && window.__sceneRefs.camera;
      const hs = window.__handState;
      if (cam && hs && hs.myHand && hs.myHand.length) {
        let minX = Infinity,
          minY = Infinity,
          maxX = -Infinity,
          maxY = -Infinity,
          n = 0;
        for (const o of hs.myHand) {
          const mesh = o.mesh;
          if (!mesh) continue;
          const geo = mesh.geometry;
          if (!geo.boundingBox) geo.computeBoundingBox();
          const bb = geo.boundingBox;
          if (!bb) continue;
          {
            let any = false;
            for (const x of [bb.min.x, bb.max.x])
              for (const y of [bb.min.y, bb.max.y])
                for (const z of [bb.min.z, bb.max.z]) {
                  const v = mesh.position.clone();
                  v.set(x, y, z);
                  v.applyMatrix4(mesh.matrixWorld);
                  v.project(cam);
                  const sx = ((v.x + 1) / 2) * innerWidth;
                  const sy = ((1 - v.y) / 2) * innerHeight;
                  if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;
                  any = true;
                  if (sx < minX) minX = sx;
                  if (sx > maxX) maxX = sx;
                  if (sy < minY) minY = sy;
                  if (sy > maxY) maxY = sy;
                }
            if (any) n++;
          }
        }
        if (n)
          hand = {
            x: +minX.toFixed(1),
            y: +minY.toFixed(1),
            w: +(maxX - minX).toFixed(1),
            h: +(maxY - minY).toFixed(1),
            top: +minY.toFixed(1),
            bottom: +maxY.toFixed(1),
            left: +minX.toFixed(1),
            right: +maxX.toFixed(1),
            tiles: n,
          };
      }
    } catch (e) {
      hand = { error: String(e) };
    }
    // 行动坞当前可见的实际控件 (dock 本体 pointer-events:none; 只比较可见子块)
    const dockKids = ['claimBar', 'diceCenter', 'dealCenter', 'restartFloat', 'playRow', 'dockIdle']
      .map((id) => get(id))
      .filter((e) => shown(e))
      .map((e) => ({ id: e.id, rect: R(e) }));
    const logPanel = get('logPanel');
    const logFeed = get('logFeed');
    const lastLog = logFeed && logFeed.lastElementChild ? logFeed.lastElementChild.getBoundingClientRect() : null;
    const fr = logFeed ? logFeed.getBoundingClientRect() : null;
    return {
      vp: [innerWidth, innerHeight],
      docScroll: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
      docBodyScroll: [document.body.scrollWidth, document.body.scrollHeight],
      bodyClass: document.body.className,
      nodes: {
        topbar: R(document.querySelector('.topbar')),
        leftPanel: R(get('leftPanel')),
        leftBody: R(get('leftBody')),
        rightPanel: R(get('rightPanel')),
        rightBody: R(get('rightBody')),
        logPanel: R(logPanel),
        logHead: R(logPanel && logPanel.querySelector('.panel-head')),
        logFeed: R(logFeed),
        logToggle: R(get('logToggle')),
        dock: R(get('dock')),
        playRow: R(get('playRow')),
        sheetTabs: R(get('sheetTabs')),
        winnerBanner: R(get('winnerBanner')),
        winnerPill: R(get('winnerPill')),
        statusPane: R(get('statusPane')),
        statsPane: R(get('statsPane')),
      },
      shown: {
        logPanel: shown(logPanel),
        logToggle: shown(get('logToggle')),
        sheetTabs: shown(get('sheetTabs')),
        winnerBanner: shown(get('winnerBanner')),
        winnerPill: shown(get('winnerPill')),
        rightPanel: shown(get('rightPanel')),
        leftPanel: shown(get('leftPanel')),
        playRow: shown(get('playRow')),
        dockIdle: shown(get('dockIdle')),
      },
      hand,
      dockKids,
      log:
        logPanel && logFeed
          ? {
              items: logFeed.childElementCount,
              panelClass: logPanel.className,
              feedClass: logFeed.className,
              panelMaxHeight: getComputedStyle(logPanel).maxHeight,
              feedOverflowY: getComputedStyle(logFeed).overflowY,
              feedClientH: logFeed.clientHeight,
              feedScrollH: logFeed.scrollHeight,
              feedScrollTop: logFeed.scrollTop,
              lastItemVisible: !!(
                lastLog &&
                fr &&
                lastLog.height > 0 &&
                lastLog.top >= fr.top - 1.5 &&
                lastLog.bottom <= fr.bottom + 1.5
              ),
              lastText: logFeed.lastElementChild ? logFeed.lastElementChild.textContent : '',
              toggleExpanded: get('logToggle') ? get('logToggle').getAttribute('aria-expanded') : null,
              toggleText: (get('logToggle') && get('logToggle').querySelector('.tg-txt')
                ? get('logToggle').querySelector('.tg-txt').textContent
                : ''
              ).trim(),
            }
          : null,
      logDom: logFeed
        ? [...logFeed.children].slice(-3).map((e) => ({ cls: e.className, text: e.textContent.slice(0, 80) }))
        : [],
      active: document.activeElement ? document.activeElement.id || document.activeElement.tagName : null,
    };
  });
}

const overlaps = (a, b) =>
  !!a && !!b && a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;

async function reachPlay(page, timeout = 150000) {
  const t0 = Date.now();
  let st = null;
  while (Date.now() - t0 < timeout) {
    st = await page.evaluate(() => {
      const g = window.__gameState;
      const vis = (id) => {
        const e = document.getElementById(id);
        return !!e && getComputedStyle(e).display !== 'none' && !e.hidden;
      };
      return {
        phase: g && g.phase,
        turn: g && g.currentTurn,
        roll: vis('diceCenter') && !document.getElementById('rollBtn').disabled,
        deal: vis('dealCenter') && !document.getElementById('dealBtn').disabled,
        playRow: document.getElementById('playRow').classList.contains('show'),
        hand: window.__handState && window.__handState.myHand.length,
      };
    });
    if (st.playRow && st.phase === 'play' && st.turn === 0) return st;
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
    await sleep(220);
  }
  throw new Error('did not reach my turn: ' + JSON.stringify(st));
}

// ============================================================
// A. 5 视口布局
// ============================================================
const VIEWPORTS = [
  { name: '1920x1080', width: 1920, height: 1080 },
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1280x800', width: 1280, height: 800 },
  { name: '375x667', width: 375, height: 667, mobile: true },
  { name: '812x375', width: 812, height: 375 },
];

async function layoutPhase(browser, errors, measurements) {
  console.log('=== A. 5 视口布局 ===');
  for (const vp of VIEWPORTS) {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(vp.name + ' pageerror: ' + String(e).slice(0, 300)));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(vp.name + ' console.error: ' + m.text().slice(0, 300));
    });
    await page.setViewport({
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 1,
      isMobile: !!vp.mobile,
      hasTouch: !!vp.mobile,
    });
    await page.evaluateOnNewDocument(() => {
      try {
        localStorage.setItem('mj_locale', 'zh');
        // 同一浏览器 context 共享 localStorage: 清掉上一视口点折叠钮写下的 mj_ui_left/right, 保证每个视口是默认折叠态
        localStorage.removeItem('mj_ui_left');
        localStorage.removeItem('mj_ui_right');
      } catch {}
    });
    await page.goto(BASE + '/game.html?mode=single&seat=0&name=HudProbe&dbg=1', {
      waitUntil: 'domcontentloaded',
      timeout: 90000,
    });
    await page.waitForFunction(() => !!window.__gameState, { timeout: 90000 });
    await reachPlay(page);
    await sleep(700);

    const m = await measure(page);
    measurements[vp.name + ':play'] = m;
    await page.screenshot({ path: path.join(SHOTS, vp.name + '.png') });

    // ---- 认领条 (最长内容: 碰/杠/胡/过 + 听牌提示副标题): 不压手牌, 不与出牌行堆叠 ----
    // 放在到我的回合后最先做: 合成认领条只能短暂存活 (对局推进的权威消息会把它收起)
    const preClaim = await page.evaluate(() => ({
      prShow: document.getElementById('playRow').classList.contains('show'),
      phase: window.__gameState.phase,
      turn: window.__gameState.currentTurn,
    }));
    await page.evaluate(async () => {
      const ui = await import('/src/ui.ts');
      const longSub = '西 打出 5万 · 打1万听1万、2万、4万、5万/打2万听2万、3万、5万/打3万听3万、4万、5万 · 可操作';
      ui.showClaimBar(
        [
          { label: '碰', cls: 'pong' },
          { label: '杠', cls: 'kong' },
          { label: '胡', cls: 'win' },
          { label: '过', cls: 'pass' },
        ],
        longSub,
        8000
      );
    });
    await sleep(250);
    const cm = await measure(page);
    measurements[vp.name + ':claim'] = cm;
    await page.screenshot({ path: path.join(SHOTS, vp.name + '-claim.png') });
    const cr = await page.evaluate(() => {
      const e = document.getElementById('claimBar');
      const r = e.getBoundingClientRect();
      const pr = document.getElementById('playRow');
      const sub = document.getElementById('claimSub');
      return {
        shown: e.classList.contains('show'),
        h: +r.height.toFixed(1),
        top: +r.top.toFixed(1),
        bottom: +r.bottom.toFixed(1),
        left: +r.left.toFixed(1),
        right: +r.right.toFixed(1),
        playRowDisplay: getComputedStyle(pr).display,
        playRowShowClass: pr.classList.contains('show'),
        claimOpen: document.body.classList.contains('claim-open'),
        btns: [...document.querySelectorAll('#claimBtns button')].map((b) => ({
          t: b.textContent,
          h: Math.round(b.getBoundingClientRect().height),
        })),
        subH: +sub.getBoundingClientRect().height.toFixed(1),
      };
    });
    check(
      vp.name + ': 认领条 (最长 4 按钮+听牌副标题) 可见且不压手牌',
      cr.shown && !!cm.hand && !overlaps(cr, cm.hand),
      { claim: cr, hand: cm.hand }
    );
    if (preClaim.prShow)
      check(
        vp.name + ': 认领条出现时出牌行让位 (不同时堆叠)',
        cr.playRowShowClass === true && cr.playRowDisplay === 'none' && cr.claimOpen === true,
        { cr, preClaim }
      );
    else
      check(
        vp.name + ': 认领条 (非我回合) 显示后 claim-open=' + cr.claimOpen,
        cr.shown === true && cr.playRowDisplay === 'none',
        { cr, preClaim }
      );
    check(
      vp.name + ': 认领条在视口内 (贴底, 不出屏)',
      cr.bottom <= cm.vp[1] && cr.top >= 0 && cr.left >= 0 && cr.right <= cm.vp[0],
      cr
    );
    const aftClaim = await page.evaluate(async () => {
      const ui = await import('/src/ui.ts');
      ui.hideClaimBar();
      await new Promise((r) => setTimeout(r, 80));
      const pr = document.getElementById('playRow');
      return {
        display: getComputedStyle(pr).display,
        showClass: pr.classList.contains('show'),
        claimShown: document.getElementById('claimBar').classList.contains('show'),
        claimOpen: document.body.classList.contains('claim-open'),
      };
    });
    check(
      vp.name + ': 收起认领条后出牌行恢复',
      aftClaim.display !== 'none' &&
        aftClaim.showClass === true &&
        aftClaim.claimShown === false &&
        aftClaim.claimOpen === false,
      { aftClaim, preClaim }
    );
    await sleep(120);

    const overflow =
      m.docScroll[0] > m.vp[0] + 1 ||
      m.docScroll[1] > m.vp[1] + 1 ||
      m.docBodyScroll[0] > m.vp[0] + 1 ||
      m.docBodyScroll[1] > m.vp[1] + 1;
    check(vp.name + ': 页面无横向/纵向滚动溢出', !overflow, {
      docScroll: m.docScroll,
      docBodyScroll: m.docBodyScroll,
      vp: m.vp,
    });

    if (!vp.mobile) {
      // 桌面 (含 812x375 矮横屏): 战况记录贴底、可见、不压手牌/不压行动坞
      const lg = m.nodes.logPanel;
      const hand = m.hand && !m.hand.error ? m.hand : null;
      const bottomGap = lg ? +(m.vp[1] - lg.bottom).toFixed(1) : null;
      check(
        vp.name + ': 战况记录在屏幕底部 (底边距 4~12px)',
        m.shown.logPanel && bottomGap !== null && bottomGap >= 3 && bottomGap <= 12,
        { log: lg, bottomGap }
      );
      check(vp.name + ': 贴底战况条不压手牌 (与手牌投影无交叠)', !!hand && lg && !overlaps(lg, hand), {
        log: lg,
        hand,
      });
      const badDock = m.dockKids.filter((k) => overlaps(lg, k.rect));
      check(vp.name + ': 贴底战况条不压行动坞 (当前可见控件)', m.dockKids.length > 0 && badDock.length === 0, {
        dockKids: m.dockKids,
        badDock,
      });
      check(vp.name + ': 贴底战况条高度受控 (收起态 ≤ 62px)', lg && lg.h <= 62, { h: lg && lg.h, log: m.log });
      check(vp.name + ': 收起态最后一条日志可见', m.log && m.log.lastItemVisible === true, { log: m.log });
      // 战况在其他面板/手牌之外: 还在屏内
      check(
        vp.name + ': 战况记录完整在视口内',
        lg && lg.top >= 0 && lg.bottom <= m.vp[1] && lg.left >= 0 && lg.right <= m.vp[0],
        { log: lg }
      );

      // 灌满 20 条日志 → 面板高度不变, 仍不压牌/坞
      await page.evaluate(() => {
        const f = document.getElementById('logFeed');
        for (let i = 0; i < 20; i++) {
          const d = document.createElement('div');
          d.className = 'log-item';
          d.innerHTML = '';
          d.textContent = '布局测试日志条目 ' + i;
          f.appendChild(d);
        }
        f.scrollTop = f.scrollHeight;
      });
      await sleep(150);
      const mf = await measure(page);
      measurements[vp.name + ':full-log'] = mf;
      await page.screenshot({ path: path.join(SHOTS, vp.name + '-full-log.png') });
      check(
        vp.name + ': 20 条日志灌满后贴底条高度不被打爆 (≤62px) 且最后一条可见',
        mf.nodes.logPanel && mf.nodes.logPanel.h <= 62 && mf.log.lastItemVisible === true,
        { log: mf.nodes.logPanel, state: mf.log }
      );
      check(
        vp.name + ': 20 条日志后仍不压手牌/行动坞',
        !overlaps(mf.nodes.logPanel, mf.hand) && mf.dockKids.every((k) => !overlaps(mf.nodes.logPanel, k.rect)),
        { log: mf.nodes.logPanel }
      );

      if (vp.name !== '812x375') {
        // 展开按钮: click → 变高/aria-expanded=true/文本收起 → 截图; 再点收起
        const collapsedH = mf.nodes.logPanel.h;
        await page.click('#logToggle');
        await sleep(200);
        const me = await measure(page);
        measurements[vp.name + ':expanded'] = me;
        await page.screenshot({ path: path.join(SHOTS, vp.name + '-expanded.png') });
        check(
          vp.name + ': 展开钮 click → aria-expanded=true/文案切换/面板变高',
          me.log.toggleExpanded === 'true' &&
            me.log.toggleText === '收起' &&
            me.nodes.logPanel.h > collapsedH + 8 &&
            me.log.panelClass.includes('expanded'),
          { toggleExpanded: me.log.toggleExpanded, toggleText: me.log.toggleText, h: me.nodes.logPanel.h, collapsedH }
        );
        check(
          vp.name + ': 展开态仍在屏幕内 (不溢出视口)',
          me.nodes.logPanel.top >= 0 &&
            me.nodes.logPanel.bottom <= me.vp[1] &&
            me.nodes.logPanel.left >= 0 &&
            me.nodes.logPanel.right <= me.vp[0],
          { log: me.nodes.logPanel }
        );
        check(vp.name + ': 展开态日志最后一条仍在可视区', me.log.lastItemVisible === true, me.log);
        await page.click('#logToggle');
        await sleep(200);
        const mc = await measure(page);
        check(
          vp.name + ': 再点收起 → aria-expanded=false/高度还原',
          mc.log.toggleExpanded === 'false' && mc.nodes.logPanel.h <= collapsedH + 1,
          { toggleExpanded: mc.log.toggleExpanded, h: mc.nodes.logPanel.h, collapsedH }
        );
        // 键盘 Enter 也能展开/收起
        await page.focus('#logToggle');
        await page.keyboard.press('Enter');
        await sleep(150);
        const mk = await measure(page);
        check(
          vp.name + ': 键盘 Enter 可展开 (焦点仍在 logToggle)',
          mk.log.toggleExpanded === 'true' && mk.active === 'logToggle',
          { active: mk.active, toggleExpanded: mk.log.toggleExpanded }
        );
        await page.keyboard.press('Enter');
        await sleep(150);
      }
      // 余牌统计 tab 与操作入口 (桌面右栏展开时)
      const rightShown = vp.name !== '812x375';
      if (rightShown) {
        const btns = await page.evaluate(() =>
          ['sortSuitBtn', 'autoSortBtn', 'speedBtn', 'soundBtn', 'btnHelp', 'btnSettings'].map((id) => {
            const e = document.getElementById(id);
            const r = e.getBoundingClientRect();
            return {
              id,
              vis: getComputedStyle(e).display !== 'none' && r.width > 0 && r.height > 0,
              w: Math.round(r.width),
              h: Math.round(r.height),
            };
          })
        );
        check(
          vp.name + ': 6 个操作入口全部可见',
          btns.every((b) => b.vis),
          btns
        );
        await page.click('#tabStats');
        await sleep(150);
        const tab = await page.evaluate(() => ({
          statusHidden: document.getElementById('statusPane').hidden,
          statsHidden: document.getElementById('statsPane').hidden,
          statsCells: document.querySelectorAll('#statsBody .stats-cell').length,
          selected: document.getElementById('tabStats').getAttribute('aria-selected'),
        }));
        check(
          vp.name + ': 余牌统计 tab 可切换 (统计格渲染)',
          tab.statusHidden === true && tab.statsHidden === false && tab.statsCells > 0 && tab.selected === 'true',
          tab
        );
        await page.click('#tabStatus');
        await sleep(100);
      } else {
        // 812x375: 右侧默认是 46px 图标抽屉; 点开看操作入口
        const rc = await page.evaluate(() => document.body.classList.contains('right-collapsed'));
        check('812x375: 右侧默认折叠成贴边图标抽屉', rc === true);
        await page.click('#rightToggle');
        await sleep(250);
        const visBtns = await page.evaluate(() =>
          ['sortSuitBtn', 'autoSortBtn', 'speedBtn', 'soundBtn', 'btnHelp', 'btnSettings'].filter((id) => {
            const e = document.getElementById(id);
            const r = e.getBoundingClientRect();
            return getComputedStyle(e).display !== 'none' && r.width > 0 && r.height > 0;
          })
        );
        check('812x375: 展开右栏后 6 个操作入口可见', visBtns.length === 6, { visBtns });
        const st = await page.evaluate(() => {
          const r = document.getElementById('rightPanel').getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, right: r.right };
        });
        check('812x375: 展开后右栏仍在视口内', st.top >= 0 && st.bottom <= 375 && st.right <= 812, st);
        await page.click('#rightToggle');
        await sleep(200);
      }
      if (vp.name === '1280x800') {
        // HUD 折叠: 左右都收起再展开, 战况条位置不变。
        // 注: 无头 Edge 不产帧 → 260ms 的 width transition 时间线不走 (currentTime 恒 0);
        // 仅在此断言里禁掉 .panel 过渡, 直接量折叠后的最终宽度 (折叠规则本身是 CSS)。
        const noTrans = await page.addStyleTag({ content: '.panel { transition: none !important; }' });
        const before = m.nodes.logPanel;
        await page.click('#leftToggle');
        await sleep(120);
        const cl = await page.evaluate(() => ({
          leftCollapsed: document.body.classList.contains('left-collapsed'),
          lw: document.getElementById('leftPanel').getBoundingClientRect().width,
          exp: document.getElementById('leftToggle').getAttribute('aria-expanded'),
        }));
        check(
          '1280x800: 左栏 HUD 可折叠 (46px, aria-expanded=false)',
          cl.leftCollapsed && cl.lw <= 48 && cl.exp === 'false',
          cl
        );
        await page.click('#leftToggle');
        await sleep(120);
        await page.click('#rightToggle');
        await sleep(120);
        const cr = await page.evaluate(() => ({
          rc: document.body.classList.contains('right-collapsed'),
          rw: document.getElementById('rightPanel').getBoundingClientRect().width,
          exp: document.getElementById('rightToggle').getAttribute('aria-expanded'),
        }));
        check('1280x800: 右栏 HUD 可折叠 (46px, aria-expanded=false)', cr.rc && cr.rw <= 48 && cr.exp === 'false', cr);
        await page.click('#rightToggle');
        await sleep(120);
        const after = await measure(page);
        check(
          '1280x800: 折叠/恢复后战况条位置不变',
          Math.abs(after.nodes.logPanel.top - before.top) < 1 && after.nodes.logPanel.h <= 62,
          { before, after: after.nodes.logPanel }
        );
        await noTrans.evaluate((el) => el.remove());
      }
    } else {
      // 375x667: 默认 sheet 收起; 三 tabs 可见; 逐 sheet 打开并量
      check(
        '375x667: 三个移动 sheet tabs 可见',
        m.shown.sheetTabs &&
          (await page.evaluate(
            () =>
              [...document.querySelectorAll('#sheetTabs button')].filter((b) => b.getBoundingClientRect().width > 0)
                .length
          )) === 3
      );
      check('375x667: 默认状态 logPanel 作为 sheet 收起 (不可见)', m.shown.logPanel === false, { shown: m.shown });
      for (const [sheet, btn, shot] of [
        ['right', 'sheetTabRight', 'sheet-right'],
        ['log', 'sheetTabLog', 'sheet-log'],
        ['left', 'sheetTabLeft', 'sheet-left'],
      ]) {
        await page.click('#' + btn);
        await sleep(450);
        const ms = await measure(page);
        measurements[vp.name + ':' + shot] = ms;
        await page.screenshot({ path: path.join(SHOTS, vp.name + '-' + shot + '.png') });
        const key = sheet === 'right' ? 'rightPanel' : sheet === 'log' ? 'logPanel' : 'leftPanel';
        const pr = ms.nodes[key];
        check(
          '375x667: ' + sheet + ' sheet 打开后在屏内 (不被裁切)',
          !!pr && pr.top >= 0 && pr.bottom <= ms.vp[1] && pr.left >= 0 && pr.right <= ms.vp[0],
          { panel: pr, vp: ms.vp }
        );
        if (sheet === 'right') {
          const fit = await page.evaluate(() => {
            const b = document.getElementById('rightBody');
            const ids = ['sortSuitBtn', 'autoSortBtn', 'speedBtn', 'soundBtn', 'btnHelp', 'btnSettings'];
            const btns = ids.map((id) => {
              const e = document.getElementById(id);
              const r = e.getBoundingClientRect();
              const b2 = b.getBoundingClientRect();
              return {
                id,
                inside: r.top >= b2.top - 1 && r.bottom <= b2.bottom + 1 && r.width > 0,
                h: Math.round(r.height),
              };
            });
            return {
              scrollH: b.scrollHeight,
              clientH: b.clientHeight,
              btns,
              tabStats: document.getElementById('tabStats').getBoundingClientRect().height,
            };
          });
          check(
            '375x667: 场况 sheet 去掉最近弃牌后无需滚动即可看到 6 个操作入口',
            fit.scrollH <= fit.clientH + 1 && fit.btns.every((x) => x.inside),
            fit
          );
          // 余牌统计 tab 在 sheet 中仍可切换
          await page.click('#tabStats');
          await sleep(200);
          const ts = await page.evaluate(() => ({
            sh: document.getElementById('statusPane').hidden,
            cells: document.querySelectorAll('#statsBody .stats-cell').length,
          }));
          check('375x667: 余牌统计 tab 在 sheet 中可切换', ts.sh === true && ts.cells > 0, ts);
          await page.click('#tabStatus');
          await sleep(100);
          await page.screenshot({ path: path.join(SHOTS, vp.name + '-' + shot + '.png') });
        }
        check('375x667: ' + sheet + ' sheet 打开时无横向溢出', ms.docScroll[0] <= ms.vp[0] + 1, {
          docScroll: ms.docScroll,
        });
        await page.keyboard.press('Escape');
        await sleep(350);
      }
      const closed = await measure(page);
      check(
        '375x667: Esc 关闭 sheet 后恢复默认态 (无 sheet 打开)',
        closed.shown.logPanel === false && !closed.bodyClass.includes('ui-sheet-open'),
        { bodyClass: closed.bodyClass }
      );
    }
    await page.close();
  }
}

// ============================================================
// B. 真实自摸胡 → 赢家明示 → 重看/关闭 → 再来一局清除
// ============================================================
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
        this.send({ type: 'join', seat: this.seat, name: this.name, playerId: 'hud-' + this.seat + '-' + Date.now() });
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
function makeRoomCode() {
  return 'H' + Math.random().toString(36).slice(2, 6).toUpperCase();
}
async function findRoomWithDealer0() {
  for (let k = 1; k <= 20; k++) {
    const room = makeRoomCode();
    const bots = [0, 1, 2, 3].map((s) => new Bot(room, s, 'HudP' + s));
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
          const pick = arr[arr.length - 1] || arr[0];
          if (pick) {
            bot.hand.delete(pick.id);
            bot.send({ type: 'discard', tileId: pick.id });
          }
        }, 320);
      }
    };
  }
}

async function winnerPhase(browser, errors, measurements) {
  console.log('=== B. 真实自摸胡 → 赢家明示 → 再来一局 ===');
  const R = await findRoomWithDealer0();
  wireBots(R.bots);
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push('winner pageerror: ' + String(e).slice(0, 300)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('winner console.error: ' + m.text().slice(0, 300));
  });
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await page.evaluateOnNewDocument((token) => {
    try {
      localStorage.setItem('mj_locale', 'zh');
      sessionStorage.setItem('mj_seat_token_session', token);
    } catch {}
  }, R.token);
  try {
    await page.goto(BASE + '/game.html?seat=0&name=HudP0&room=' + R.room + '&dbg=1', {
      waitUntil: 'domcontentloaded',
      timeout: 90000,
    });
    await page.waitForFunction(() => !!window.__gameState, { timeout: 90000 });
    await waitFor(
      () =>
        page.evaluate(
          () => document.getElementById('dealCenter').classList.contains('show') && window.__gameState.phase === 'deal'
        ),
      45000,
      200,
      'deal center (dealer 0)'
    );
    await page.select('#testScenarioSelect', 'manual-self-win');
    await sleep(120);
    await page.click('#testDealBtn');
    await waitFor(
      () =>
        page.evaluate(
          () =>
            document.getElementById('claimBar').classList.contains('show') &&
            document.querySelectorAll('#claimBtns button').length > 0
        ),
      30000,
      120,
      'self-win claim bar'
    );
    const claimBtn = await page.evaluate(() =>
      [...document.querySelectorAll('#claimBtns button')].map((b) => b.textContent)
    );
    console.log('claim buttons:', JSON.stringify(claimBtn));
    await page.keyboard.press('1');
    await waitFor(
      () => page.evaluate(() => document.getElementById('winOverlay').open === true),
      15000,
      80,
      'win dialog'
    );

    // ---- 弹窗打开时: 左栏已写明赢家 ----
    const w1 = await page.evaluate(() => {
      const banner = document.getElementById('winnerBanner');
      const rows = [...document.querySelectorAll('#playersBox .prow')];
      const card = document.getElementById('winCard');
      const info = document.getElementById('winInfo');
      const ds = Object.assign({}, card ? card.dataset : {}, info ? info.dataset : {});
      return {
        bannerHidden: banner.hidden,
        bannerText: banner.textContent.trim(),
        bannerRole: banner.getAttribute('role'),
        bannerLive: banner.getAttribute('aria-live'),
        body: document.body.className,
        winnerRows: rows
          .map((r, i) => ({
            i,
            cls: r.className,
            tagWin: r.querySelector('.tag-win')
              ? { hidden: r.querySelector('.tag-win').hidden, text: r.querySelector('.tag-win').textContent }
              : null,
            aria: r.getAttribute('aria-label'),
          }))
          .filter((r) => r.cls.includes('winner') || (r.tagWin && !r.tagWin.hidden)),
        allAria: rows.map((r) => r.getAttribute('aria-label')),
        ds,
        dialogOpen: document.getElementById('winOverlay').open,
        title: document.getElementById('winTitle').textContent,
      };
    });
    measurements['winner:dialog-open'] = w1;
    await page.screenshot({ path: path.join(SHOTS, 'winner-dialog-open-1280x800.png') });
    check(
      '赢家: 结算弹窗打开时左栏横幅已可见 (role=status, aria-live=polite)',
      w1.bannerHidden === false && w1.bannerRole === 'status' && w1.bannerLive === 'polite',
      w1
    );
    check(
      '赢家: 横幅写明 名字 + 方位 (+ 自摸)',
      /HudP0/.test(w1.bannerText) && /南/.test(w1.bannerText) && (/自摸/.test(w1.bannerText) || !w1.ds.fbMethod),
      { text: w1.bannerText, ds: w1.ds }
    );
    check(
      '赢家: 仅赢家玩家行有「赢家」文字徽标 + winner class + aria-label 含赢家',
      w1.winnerRows.length === 1 &&
        w1.winnerRows[0].i === 0 &&
        w1.winnerRows[0].tagWin &&
        w1.winnerRows[0].tagWin.text === '赢家' &&
        w1.winnerRows[0].tagWin.hidden === false &&
        /赢家/.test(w1.allAria[0]) &&
        !/赢家/.test(w1.allAria[1] || ''),
      w1.winnerRows
    );
    check('赢家: 左栏出现 game-ended 状态 (供样式放大左栏)', /\bgame-ended\b/.test(w1.body), w1.body);

    // ---- 关闭结算: 横幅继续可见 ----
    await page.click('#winCloseBtn');
    await sleep(300);
    const w2 = await measure(page);
    const w2extra = await page.evaluate(() => ({
      dialogOpen: document.getElementById('winOverlay').open,
      restartShown: document.getElementById('restartFloat').classList.contains('show'),
      text: document.getElementById('winnerBanner').textContent.trim(),
      bannerHidden: document.getElementById('winnerBanner').hidden,
    }));
    measurements['winner:dialog-closed'] = { ...w2, extra: w2extra };
    await page.screenshot({ path: path.join(SHOTS, 'winner-dialog-closed-1280x800.png') });
    check(
      '赢家: 关闭结算弹窗后左栏横幅仍可见且文本不变',
      w2extra.dialogOpen === false &&
        w2extra.restartShown === true &&
        w2extra.bannerHidden === false &&
        w2extra.text === w1.bannerText,
      w2extra
    );
    const lw = w2.nodes.leftPanel;
    const lgw = w2.nodes.logPanel;
    check(
      '赢家: 结算后左栏长高也不与贴底战况/手牌重叠',
      !!lw && !!lgw && lw.bottom <= lgw.top - 2 && !overlaps(lgw, w2.hand) && w2.docScroll[1] <= w2.vp[1] + 1,
      { left: lw, log: lgw, hand: w2.hand }
    );

    // ---- 赢家手牌摊开 (tipOver) 后在 1440x900 / 1920x1080 复量: 战况条与左栏都不得压手牌 ----
    for (const [ww, hh, nm] of [
      [1440, 900, '1440x900'],
      [1920, 1080, '1920x1080'],
    ]) {
      await page.setViewport({ width: ww, height: hh, deviceScaleFactor: 1 });
      await sleep(350);
      const wm = await measure(page);
      measurements['winner:at-' + nm] = wm;
      await page.screenshot({ path: path.join(SHOTS, 'winner-dialog-closed-' + nm + '.png') });
      check(
        '赢家 ' + nm + ': 战况条不压摊开手牌, 左栏(含赢家横幅)也不压手牌/战况条',
        !!wm.hand &&
          !overlaps(wm.nodes.logPanel, wm.hand) &&
          !overlaps(wm.nodes.leftPanel, wm.hand) &&
          wm.nodes.leftPanel.bottom <= wm.nodes.logPanel.top - 2 &&
          wm.docScroll[1] <= wm.vp[1] + 1,
        { left: wm.nodes.leftPanel, log: wm.nodes.logPanel, hand: wm.hand }
      );
    }
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    await sleep(300);

    // ---- 重看 → Esc 关闭 → 仍可见 ----
    await page.click('#winReopenBtn');
    await sleep(200);
    const re = await page.evaluate(() => ({
      open: document.getElementById('winOverlay').open,
      text: document.getElementById('winnerBanner').textContent.trim(),
    }));
    await page.keyboard.press('Escape');
    await sleep(250);
    const af = await page.evaluate(() => ({
      open: document.getElementById('winOverlay').open,
      text: document.getElementById('winnerBanner').textContent.trim(),
      hidden: document.getElementById('winnerBanner').hidden,
    }));
    check(
      '赢家: 上局结算可重看, Esc 关闭后横幅仍写明赢家',
      re.open === true &&
        re.text === w1.bannerText &&
        af.open === false &&
        af.hidden === false &&
        af.text === w1.bannerText,
      { re, af }
    );

    // ---- 全员再来一局 → 新局清除 ----
    for (const b of R.bots) b.send({ type: 'restart' });
    await page.click('#restartFloatBtn');
    await sleep(200);
    await page.click('#restartFloatBtn');
    await waitFor(
      () =>
        page.evaluate(
          () =>
            window.__gameState.gameEnded === false &&
            (window.__gameState.phase === 'dice' || window.__gameState.phase === 'deal')
        ),
      25000,
      150,
      'new round started'
    );
    await sleep(500);
    const w3 = await page.evaluate(() => ({
      phase: window.__gameState.phase,
      ended: window.__gameState.gameEnded,
      body: document.body.className,
      bannerHidden: document.getElementById('winnerBanner').hidden,
      bannerText: document.getElementById('winnerBanner').textContent.trim(),
      winners: [...document.querySelectorAll('#playersBox .prow.winner')].length,
      tagWinShown: [...document.querySelectorAll('#playersBox .tag-win')].filter((t) => !t.hidden).length,
      ariaHasWin: [...document.querySelectorAll('#playersBox .prow')].some((r) =>
        /赢家/.test(r.getAttribute('aria-label') || '')
      ),
    }));
    measurements['winner:new-round'] = w3;
    await page.screenshot({ path: path.join(SHOTS, 'winner-new-round-1280x800.png') });
    check(
      '赢家: 再来一局开始后清除 (横幅隐藏/行徽标清空/aria 不再写赢家/game-ended 移除)',
      w3.ended === false &&
        w3.bannerHidden === true &&
        w3.bannerText === '' &&
        w3.winners === 0 &&
        w3.tagWinShown === 0 &&
        w3.ariaHasWin === false &&
        !/\bgame-ended\b/.test(w3.body),
      w3
    );

    // ---- C. 状态级: 点炮 / 流局 / 无 data-fb-* 回退 / 手机胶囊 ----
    console.log('=== C. 点炮/流局/回退/手机胶囊 (状态级) ===');
    const c1 = await page.evaluate(async () => {
      const ui = await import('/src/ui.ts');
      const gs = window.__gameState;
      for (const s of [0, 1, 2, 3]) gs.playerInfo[s].name = ['甲', '乙', '丙', '丁'][s];
      const card = document.getElementById('winCard');
      const info = document.getElementById('winInfo');
      for (const el of [card, info]) {
        delete el.dataset.fbMethod;
        delete el.dataset.fbSeat;
        delete el.dataset.fbFromSeat;
        delete el.dataset.fbSelfdraw;
      }
      gs.gameEnded = true;
      gs.winnerSeat = 1;
      ui.showWinOverlay();
      const first = document.getElementById('winnerBanner').textContent.trim();
      document.getElementById('winCloseBtn').click();
      // 带 data-fb-*: 点炮（东位点炮）
      card.dataset.fbMethod = 'point';
      card.dataset.fbSeat = '1';
      card.dataset.fbFromSeat = '3';
      gs.winnerSeat = 1;
      ui.showWinOverlay();
      const point = document.getElementById('winnerBanner').textContent.trim();
      document.getElementById('winCloseBtn').click();
      // 流局
      card.dataset.fbMethod = 'draw';
      card.dataset.fbSeat = '-1';
      gs.winnerSeat = -1;
      ui.showWinOverlay();
      const draw = document.getElementById('winnerBanner').textContent.trim();
      const drawState = {
        winners: document.querySelectorAll('#playersBox .prow.winner').length,
        tagWinShown: [...document.querySelectorAll('#playersBox .tag-win')].filter((t) => !t.hidden).length,
      };
      document.getElementById('winCloseBtn').click();
      // 新局清除
      gs.gameEnded = false;
      ui.renderPlayers();
      const cleared =
        document.getElementById('winnerBanner').hidden === true &&
        document.getElementById('winnerBanner').textContent === '' &&
        !document.body.classList.contains('game-ended');
      return { first, point, draw, drawState, cleared };
    });
    measurements['winner:state-cases'] = c1;
    check(
      '赢家回退: 缺 data-fb-* 时只写 名字+方位 (不出现 undefined/NaN)',
      /乙/.test(c1.first) && /西家/.test(c1.first) && !/undefined|NaN/.test(c1.first) && !/自摸|点炮/.test(c1.first),
      c1.first
    );
    check(
      '赢家: 点炮带出「东位点炮」',
      /乙/.test(c1.point) && /西家/.test(c1.point) && /东/.test(c1.point) && /点炮/.test(c1.point),
      c1.point
    );
    check(
      '赢家: 流局写明 本局流局/无人胡牌, 且没有赢家行徽标',
      /流局/.test(c1.draw) && /无人胡牌/.test(c1.draw) && c1.drawState.winners === 0 && c1.drawState.tagWinShown === 0,
      { draw: c1.draw, state: c1.drawState }
    );
    check('赢家: 状态清除 (gameEnded=false + renderPlayers) 后横幅隐藏', c1.cleared === true, c1.cleared);

    // 手机 375: 赢家胶囊在左栏 sheet 收起时仍可见。
    // 注: Puppeteer 改 isMobile/hasTouch 会重载页面 → 等它重新 boot 完 (gameState + HUD loader 隐藏)。
    await page.setViewport({ width: 375, height: 667, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await page.waitForFunction(() => !!window.__gameState, { timeout: 90000 });
    await page
      .waitForFunction(
        () => !!document.getElementById('loader') && document.getElementById('loader').classList.contains('hide'),
        { timeout: 45000 }
      )
      .catch(() => {});
    await sleep(500);
    // 等重连 toast (role=status, 1.6s) 消失再截图, 它只是瞬时提示, 不该挡住结果胶囊
    await page
      .waitForFunction(() => !document.getElementById('toast').classList.contains('show'), { timeout: 8000 })
      .catch(() => {});
    await page.evaluate(async () => {
      const ui = await import('/src/ui.ts');
      const gs = window.__gameState;
      const card = document.getElementById('winCard');
      if (document.getElementById('winOverlay').open) document.getElementById('winCloseBtn').click();
      card.dataset.fbMethod = 'selfdraw';
      card.dataset.fbSeat = '0';
      gs.gameEnded = true;
      gs.winnerSeat = 0;
      ui.showWinOverlay();
      document.getElementById('winCloseBtn').click();
    });
    await sleep(400);
    await page.evaluate(() => document.getElementById('toast').classList.remove('show'));
    await sleep(120);
    const mob = await measure(page);
    const mobExtra = await page.evaluate(() => ({
      pill: document.getElementById('winnerPill').textContent.trim(),
      pillHidden: document.getElementById('winnerPill').hidden,
      pillDisplay: getComputedStyle(document.getElementById('winnerPill')).display,
    }));
    measurements['winner:mobile-375'] = { ...mob, extra: mobExtra };
    await page.screenshot({ path: path.join(SHOTS, 'winner-mobile-375x667.png') });
    check(
      '375x667 赢家: 左栏 sheet 收起时顶部结果胶囊仍可见并写明赢家',
      mob.shown.winnerPill === true &&
        /HudP0|甲/.test(mobExtra.pill) &&
        /南家/.test(mobExtra.pill) &&
        /自摸/.test(mobExtra.pill) &&
        mob.nodes.winnerPill.bottom <= mob.vp[1],
      { rect: mob.nodes.winnerPill, ...mobExtra }
    );
    check('375x667 赢家: 胶囊不压手牌 (无重叠)', !overlaps(mob.nodes.winnerPill, mob.hand), {
      pill: mob.nodes.winnerPill,
      hand: mob.hand,
    });
  } finally {
    await page.close();
    R.bots.forEach((b) => b.close());
  }
}

// ============================================================
async function main() {
  const errors = [];
  const measurements = {};
  const browser = await puppeteer.launch({
    headless: true,
    executablePath: EDGE,
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'queju-hud-')),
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
  // HUD_ONLY=layout|winner 可单独跑某一段 (调试/复跑用; 默认两段都跑)
  const only = process.env.HUD_ONLY || '';
  try {
    if (!only || only === 'layout') await layoutPhase(browser, errors, measurements);
    if (!only || only === 'winner') await winnerPhase(browser, errors, measurements);
  } finally {
    await browser.close();
  }
  check('浏览器全过程 0 pageerror / 0 console.error', errors.length === 0, errors.slice(0, 8));
  fs.writeFileSync(
    OUT,
    JSON.stringify({ at: new Date().toISOString(), checks, failed, errors, measurements }, null, 2)
  );
  console.log(
    'SUMMARY',
    JSON.stringify({ total: checks.length, failed, shots: SHOTS, out: OUT, errors: errors.length })
  );
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error('FATAL', (e && e.stack) || e);
  process.exit(1);
});

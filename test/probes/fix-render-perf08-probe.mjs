// ============================================================
// test/fix-render-perf08-probe.mjs — PERF-08 空闲按需/降帧 + 活跃不冻结实测探针 (task-17)
// ------------------------------------------------------------
// 用法:
//   node test/fix-render-perf08-probe.mjs --dist tmp/render-dist --out docs/fix-2026-12-20-round1/evidence/render/p1-perf08/after --mode all --tag after-sw
//   node test/fix-render-perf08-probe.mjs --dist tmp/render-dist --out ... --mode all --hw --tag after-hw
// 依赖: 已构建的 dist (?dbg=1 的 __renderStats/__resetBoard 等调试暴露) + Edge + Puppeteer。
// 只读探针: 自起临时静态服务器 (createServeStatic, 无 WS), 不写 dist/。
// 测法: 在页面内包装 renderer.render 统计每次调用的 renderer.info.render.calls/triangles 与耗时,
//       同时读取 main.ts ?dbg=1 暴露的 window.__renderStats() 计数 (frames/renders/active/idle/forced/skipped)。
// 注意: SwiftShader 的帧耗时/FPS 不代表真机性能; 结构计数与 render 次数可信。
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf('--' + name);
  if (i < 0) return def;
  const v = args[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
const DIST = path.resolve(ROOT, String(arg('dist', 'tmp/render-dist')));
const OUT = path.resolve(ROOT, String(arg('out', 'tmp/perf08-evidence')));
const MODE = String(arg('mode', 'all')); // idle | single | all
const HW = !!arg('hw', false);
const TAG = String(arg('tag', HW ? 'hw' : 'sw'));
const IDLE_MS = Number(arg('idle-ms', '3000'));
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
fs.mkdirSync(OUT, { recursive: true });
process.env.NODE_ENV = 'production';
const { createServeStatic } = await import(pathToFileURL(path.join(ROOT, 'server', 'static.ts')).href);
const serve = createServeStatic({
  publicDir: path.join(ROOT, 'public'),
  distDir: DIST,
  nodeModulesDir: path.join(ROOT, 'node_modules'),
  libDir: path.join(ROOT, 'lib'),
  testMode: true,
  manualTest: true,
});
const server = http.createServer((req, res) => serve(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
const require = createRequire(path.join(ROOT, 'package.json'));
const puppeteer = require('puppeteer');
const browser = await puppeteer.launch({
  headless: true,
  executablePath: CHROME,
  userDataDir: fs.mkdtempSync(path.join(process.env.TEMP || '.', 'queju-perf08-probe-')),
  args: HW
    ? [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--ignore-gpu-blocklist',
        '--hide-scrollbars',
        '--disable-lcd-text',
        '--force-color-profile=srgb',
      ]
    : [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--hide-scrollbars',
        '--disable-lcd-text',
        '--force-color-profile=srgb',
      ],
});
const report = { tag: TAG, mode: MODE, hw: HW, dist: DIST, idleMs: IDLE_MS, env: {}, cases: {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openPage(query) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900, deviceScaleFactor: 1 });
  const logs = [];
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error' || m.type() === 'warning' || /\[boot\]|pageerror/i.test(t))
      logs.push({ kind: m.type(), text: t.slice(0, 300) });
  });
  page.on('pageerror', (e) => logs.push({ kind: 'pageerror', text: String(e.message).slice(0, 300) }));
  await page.goto(`http://127.0.0.1:${PORT}/game.html?seat=0&name=Perf08${query}&dbg=1`, {
    waitUntil: 'domcontentloaded',
    timeout: 90000,
  });
  await page.waitForFunction(
    () => window.__sceneRefs && window.__sceneRefs.renderer && window.__sceneRefs._warmupDone === true,
    { timeout: 120000, polling: 200 }
  );
  return { page, logs };
}

async function installProbe(page) {
  await page.evaluate(() => {
    const r = window.__sceneRefs;
    if (!window.__p08) {
      const info = r.renderer.info;
      info.autoReset = false;
      const cur = r.renderer.render.bind(r.renderer);
      window.__p08 = { renders: 0, calls: 0, tris: 0, renderMs: 0, depth: 0, t0: 0, wrapped: true };
      // 只在最外层 renderer.render 计入 (内部 RenderPass/ShaderPass 会再次调 renderer.render; 用 depth 防止重置计数)
      r.renderer.render = function (...args) {
        const p = window.__p08;
        if (p.depth === 0) {
          info.reset();
          p.t0 = performance.now();
        }
        p.depth++;
        let ret;
        try {
          ret = cur(...args);
        } finally {
          p.depth--;
          if (p.depth === 0) {
            p.renders++;
            p.calls += info.render.calls;
            p.tris += info.render.triangles;
            p.renderMs += performance.now() - p.t0;
          }
        }
        return ret;
      };
    }
    window.__p08.renders = 0;
    window.__p08.calls = 0;
    window.__p08.tris = 0;
    window.__p08.renderMs = 0;
    const s = window.__renderStats(true);
    window.__p08StartLoop = s;
    window.__p08StartT = performance.now();
  });
}

async function readProbe(page, extra = {}) {
  return page.evaluate((extra) => {
    const p = window.__p08;
    const loop = window.__renderStats();
    const el = performance.now() - window.__p08StartT;
    const r = window.__sceneRefs;
    const g = window.__gameState;
    return {
      elapsedMs: Math.round(el),
      frames: loop.frames,
      framesPerSec: +(loop.frames / (el / 1000)).toFixed(1),
      renders: loop.renders,
      rendersPerSec: +(loop.renders / (el / 1000)).toFixed(1),
      activeRenders: loop.activeRenders,
      idleRenders: loop.idleRenders,
      forcedRenders: loop.forcedRenders,
      skipped: loop.skipped,
      lastReason: loop.lastReason,
      idleIntervalMs: loop.idleIntervalMs,
      renderCalls: p.renders ? p.calls : 0,
      renderTriangles: p.renders ? p.tris : 0,
      avgCallsPerRender: p.renders ? +(p.calls / p.renders).toFixed(1) : 0,
      renderMsTotal: +p.renderMs.toFixed(1),
      renderMsPerRender: p.renders ? +(p.renderMs / p.renders).toFixed(2) : 0,
      wrapRenders: p.renders,
      warmupDone: r._warmupDone,
      phase: g ? g.phase : null,
      boardAnimEndTime: g ? g.boardAnimEndTime : null,
      gameEnded: g ? g.gameEnded : null,
      ...extra,
    };
  }, extra);
}

if (MODE === 'all' || MODE === 'idle') {
  // ---------- A. 空闲等待页 (无单机模式, 无 WS): 初始/空闲/输入/强制位/动画/回到空闲 ----------
  const { page, logs } = await openPage('');
  report.env.gl = await page.evaluate(() => {
    const gl = window.__sceneRefs.renderer.getContext();
    const e = gl.getExtension('WEBGL_debug_renderer_info');
    return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  });
  // 等初始 _controlsIdle<30 的 30 帧窗口过去 (SW 下每帧很慢, 需要按帧数而非固定毫秒等; HW 下瞬间通过)
  let stableWaitOk = true;
  try {
    await page.waitForFunction(() => typeof window.__renderStats === 'function' && window.__renderStats().frames > 35, {
      timeout: 180000,
      polling: 500,
    });
  } catch {
    stableWaitOk = false;
  }
  report.cases.idleStableWait = { stableWaitOk, statsAfterWait: await page.evaluate(() => window.__renderStats()) };
  await sleep(500);
  // A1 空闲
  await installProbe(page);
  await sleep(IDLE_MS);
  report.cases.idle3s = await readProbe(page);
  // A2 输入活跃 (pointermove) → 立即全速窗口
  await sleep(300);
  await installProbe(page);
  await page.mouse.move(700, 450);
  await page.mouse.move(710, 455);
  await sleep(500);
  report.cases.inputPointerMove = await readProbe(page, { note: 'input active window ~450ms after pointermove' });
  await sleep(800);
  // A3 resize 强制渲染
  await installProbe(page);
  await page.setViewport({ width: 1300, height: 800, deviceScaleFactor: 1 });
  await sleep(450);
  report.cases.resize = await readProbe(page, {
    canvas: await page.evaluate(() => [
      window.__sceneRefs.renderer.domElement.width,
      window.__sceneRefs.renderer.domElement.height,
      innerWidth,
      innerHeight,
    ]),
  });
  await page.setViewport({ width: 1400, height: 900, deviceScaleFactor: 1 });
  await sleep(700);
  // A4 visibilitychange (模拟恢复可见分支) → requestRender 强制位
  await installProbe(page);
  await page.evaluate(() => document.dispatchEvent(new window.Event('visibilitychange')));
  await sleep(350);
  report.cases.visibilityEvent = await readProbe(page, {
    note: 'synthetic visibilitychange (document.hidden=false) → requestRender forced',
  });
  await sleep(500);
  // A5 动画不冻结: resetBoard(true) 重整动画 (~2.8s)
  await installProbe(page);
  const tAnim0 = Date.now();
  await page.evaluate(() => window.__resetBoard(true));
  await sleep(1100);
  report.cases.resetAnimMid = await readProbe(page, { note: 'during resetBoard(true) animation (~1.1s in)' });
  let resetOk = true;
  try {
    await page.waitForFunction(
      () => {
        const r = window.__sceneRefs,
          g = window.__gameState;
        return (
          g &&
          g.boardAnimEndTime === 0 &&
          r.wallMesh &&
          r.wallGroup &&
          r.wallRecords &&
          r.wallRecords.length === 136 &&
          r.wallRecords.every((x) => !x.taken) &&
          r.wallMesh.parent === r.wallGroup
        );
      },
      { timeout: 25000, polling: 100 }
    );
  } catch {
    resetOk = false;
  }
  report.cases.resetAnimEnd = await readProbe(page, {
    waitOk: resetOk,
    animTotalMs: Date.now() - tAnim0,
    wallAttached: await page.evaluate(() => {
      const r = window.__sceneRefs;
      let p = r.wallMesh;
      let depth = 0;
      while (p && depth < 8) {
        if (p === r.scene) return true;
        p = p.parent;
        depth++;
      }
      return false;
    }),
    wallGroups: await page.evaluate(() => window.__sceneRefs.wallMesh.geometry.groups.length),
    records: await page.evaluate(() => window.__sceneRefs.wallRecords.length),
  });
  await sleep(700);
  // A6 动画后回到空闲 20fps
  await installProbe(page);
  await sleep(2000);
  report.cases.idleAfterAnim = await readProbe(page);
  report.cases.idleLogs = logs.slice(0, 8);
  await page.close();
}

if (MODE === 'all' || MODE === 'single') {
  // ---------- B. 单机模式: 发牌/骰子动画活跃期全速 → play 空闲 20fps → 点击选牌即时反馈 ----------
  const { page, logs } = await openPage('&mode=single');
  // 等单机进入骰子阶段再开始计数 (夹具启动前 1-2 秒多是等待态, 不代表动画活跃期)
  try {
    await page.waitForFunction(
      () => window.__gameState && (window.__gameState.phase === 'dice' || window.__gameState.phase === 'deal'),
      { timeout: 30000, polling: 100 }
    );
  } catch {
    /* 若已跳过 dice/deal, 后续仍测到 play */
  }
  await installProbe(page);
  await sleep(1200);
  report.cases.singleDiceActive = await readProbe(page, { note: 'dice/deal phase active window' });
  let reachedPlay = true;
  try {
    await page.waitForFunction(() => window.__gameState && window.__gameState.phase === 'play', {
      timeout: 140000,
      polling: 300,
    });
  } catch {
    reachedPlay = false;
  }
  report.cases.singleToPlay = await readProbe(page, { reachedPlay });
  // 等轮到自家回合 (AI 行动期间有动画属正常全速, 不算纯空闲) 再测 play 空闲 3s
  let myTurnReached = false;
  try {
    await page.waitForFunction(
      () =>
        window.__gameState &&
        window.__gameState.phase === 'play' &&
        window.__gameState.currentTurn === window.__gameState.MY_SEAT,
      { timeout: 90000, polling: 300 }
    );
    myTurnReached = true;
  } catch {
    /* 超时则按当前状态测 */
  }
  await sleep(1600);
  await installProbe(page);
  await sleep(IDLE_MS);
  report.cases.playIdle3s = await readProbe(page, {
    myTurnReached,
    currentTurn: await page.evaluate(() => window.__gameState.currentTurn),
  });
  // 点击选牌: 手牌几何投影坐标; 验证 emissive 变化 + 渲染计数/强制帧
  const clickInfo = await page.evaluate(() => {
    const hs = window.__handState,
      r = window.__sceneRefs;
    const o =
      hs.myHand.find((x) => x.mesh && Array.isArray(x.mesh.material) && x.mesh.material.length === 3) || hs.myHand[0];
    if (!o) return null;
    const wp = o.mesh.position.clone();
    o.mesh.getWorldPosition(wp);
    const p = wp.clone().project(r.camera);
    return {
      x: (p.x * 0.5 + 0.5) * innerWidth,
      y: (-p.y * 0.5 + 0.5) * innerHeight,
      type: o.type,
      value: o.value,
      handBefore: hs.myHand.length,
    };
  });
  let selectResult = null;
  if (clickInfo) {
    const emisBefore = await page.evaluate(() =>
      window.__handState.myHand.map((o) => o.mesh.material[1]?.emissive?.getHexString?.() || '')
    );
    await installProbe(page);
    await page.mouse.click(clickInfo.x, clickInfo.y);
    await sleep(500);
    const p = await readProbe(page);
    const emisAfter = await page.evaluate(() =>
      window.__handState.myHand.map((o) => o.mesh.material[1]?.emissive?.getHexString?.() || '')
    );
    const changed = emisAfter
      .map((e, i) => ({ e, before: emisBefore[i] }))
      .filter((x) => x.before !== undefined && x.before !== x.e);
    selectResult = {
      clickInfo,
      after: p,
      changed,
      handAfter: await page.evaluate(() => window.__handState.myHand.length),
    };
    const shot = await page.evaluate(() => {
      const r = window.__sceneRefs;
      r.renderer.render(r.scene, r.camera);
      return r.renderer.domElement.toDataURL('image/png');
    });
    fs.writeFileSync(path.join(OUT, `${TAG}-play-selected.png`), Buffer.from(shot.split(',')[1], 'base64'));
  }
  report.cases.playSelect = selectResult;
  // 相机拖拽: 空闲后 pointer drag 应让 camera 变化且期间全速渲染
  const camBefore = await page.evaluate(() => window.__sceneRefs.camera.position.toArray());
  await installProbe(page);
  await page.mouse.move(700, 300);
  await page.mouse.down();
  for (let i = 0; i < 8; i++) {
    await page.mouse.move(700 + i * 12, 300 + i * 4);
    await sleep(16);
  }
  await page.mouse.up();
  await sleep(350);
  report.cases.cameraDrag = await readProbe(page, {
    camBefore,
    camAfter: await page.evaluate(() => window.__sceneRefs.camera.position.toArray()),
    note: 'OrbitControls drag: camera moves + active render during drag/damping',
  });
  report.cases.singleLogs = logs.slice(0, 8).filter((l) => l.kind === 'pageerror' || l.kind === 'error');
  await page.close();
}

fs.writeFileSync(path.join(OUT, `${TAG}-perf08.json`), JSON.stringify(report, null, 2));
const brief = (c) =>
  c && {
    renders: c.renders,
    frames: c.frames,
    rendersPerSec: c.rendersPerSec,
    framesPerSec: c.framesPerSec,
    activeRenders: c.activeRenders,
    idleRenders: c.idleRenders,
    forcedRenders: c.forcedRenders,
    skipped: c.skipped,
    avgCallsPerRender: c.avgCallsPerRender,
    renderCalls: c.renderCalls,
    renderMsTotal: c.renderMsTotal,
    lastReason: c.lastReason,
  };
console.log(
  JSON.stringify(
    {
      tag: TAG,
      env: report.env,
      idle3s: brief(report.cases.idle3s),
      inputPointerMove: brief(report.cases.inputPointerMove),
      resize: { ...brief(report.cases.resize), canvas: report.cases.resize && report.cases.resize.canvas },
      visibilityEvent: brief(report.cases.visibilityEvent),
      resetAnimMid: brief(report.cases.resetAnimMid),
      resetAnimEnd: report.cases.resetAnimEnd && {
        waitOk: report.cases.resetAnimEnd.waitOk,
        animTotalMs: report.cases.resetAnimEnd.animTotalMs,
        wallAttached: report.cases.resetAnimEnd.wallAttached,
        wallGroups: report.cases.resetAnimEnd.wallGroups,
        records: report.cases.resetAnimEnd.records,
        renders: report.cases.resetAnimEnd.renders,
        activeRenders: report.cases.resetAnimEnd.activeRenders,
        skipped: report.cases.resetAnimEnd.skipped,
      },
      idleAfterAnim: brief(report.cases.idleAfterAnim),
      singleDiceActive: brief(report.cases.singleDiceActive),
      singleToPlay: report.cases.singleToPlay && {
        reachedPlay: report.cases.singleToPlay.reachedPlay,
        frames: report.cases.singleToPlay.frames,
        renders: report.cases.singleToPlay.renders,
        skipped: report.cases.singleToPlay.skipped,
        phase: report.cases.singleToPlay.phase,
      },
      playIdle3s: brief(report.cases.playIdle3s),
      playSelect: report.cases.playSelect && {
        changed: report.cases.playSelect.changed,
        after: brief(report.cases.playSelect.after),
        handAfter: report.cases.playSelect.handAfter,
      },
      cameraDrag: report.cases.cameraDrag && {
        ...brief(report.cases.cameraDrag),
        moved: JSON.stringify(report.cases.cameraDrag.camBefore) !== JSON.stringify(report.cases.cameraDrag.camAfter),
      },
    },
    null,
    1
  )
);
await browser.close();
server.close();

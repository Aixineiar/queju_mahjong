#!/usr/bin/env node
// ============================================================
// scripts/archive/fix-platform-cold-start.mjs — PERF-06 首次 3D 页冷启动度量探针
// ------------------------------------------------------------
// 每次运行都 launch 一个全新 Puppeteer 浏览器进程 (全新临时 profile, 冷 shader/资源缓存),
// 访问生产构建 (NODE_ENV=production 起的隔离测试服务端) 的 game.html?seat=&name=&dbg=1&perf=1,
// 采集:
//   - Navigation Timing: responseEnd / domContentLoadedEventEnd / loadEventEnd
//   - Paint Timing: first-paint / first-contentful-paint (FCP)
//   - 页面内探针 (evaluateOnNewDocument): 场景真实就绪 (renderer.info.render.frame>0)、
//     loader 加 hide、canvas 挂载、错误弹窗打开、Long Task 列表 (buffered PerformanceObserver)
//   - 控制台 [perf] 日志: initScene total / compile + 预渲染 / 各阶段耗时
// 不修改生产代码行为; 仅测试 harness 注入只读观察探针。
//
// 用法:
//   node scripts/archive/fix-platform-cold-start.mjs --label=before --runs=3
//   (或 --label=after --runs=5; 需先 npm run build; dist/game.html 必须存在)
// 产物: test-results/platform-gates/p1-evidence/cold-start-<label>.json (或 --out=...)
// 退出码: 0 完成; 1 浏览器/服务端/场景就绪失败; 2 配置/构建缺失
// 注意: 仅代表本机 headless Edge + 当前 GPU/磁盘缓存条件; 真机/低端 GPU/移动设备未验证。
// ============================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  ROOT,
  launchGateBrowser,
  softwareGlRequested,
  strictBrowserRequired,
} from '../gates/platform-gates-common.mjs';
import { requireChromeOrSkip } from '../lib/chrome-launcher.mjs';

function parseArgs(argv) {
  const out = {};
  for (const a of argv) {
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq < 0) out[a.slice(2)] = '1';
    else out[a.slice(2, eq)] = a.slice(eq + 1);
  }
  return out;
}
const args = parseArgs(process.argv.slice(2));
const LABEL = String(args.label || 'run').replace(/[^a-zA-Z0-9_-]/g, '');
const RUNS = Number(args.runs || 3);
if (!Number.isInteger(RUNS) || RUNS < 1 || RUNS > 20) {
  console.error('[cold-start] --runs 必须为 1..20 的整数');
  process.exit(2);
}
const OUT_FILE = path.resolve(
  args.out || path.join(ROOT, 'test-results', 'platform-gates', 'p1-evidence', `cold-start-${LABEL}.json`)
);
if (!fs.existsSync(path.join(ROOT, 'dist', 'game.html'))) {
  console.error('[cold-start] dist/game.html 不存在，请先 npm run build');
  process.exit(2);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('无法分配空闲端口'))));
    });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitForHealth(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return true;
    } catch {
      /* ignore */
    }
    await sleep(150);
  }
  return false;
}
function median(values) {
  const a = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : Math.round(((a[mid - 1] + a[mid]) / 2) * 10) / 10;
}
function min(values) {
  const a = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  return a.length ? Math.min(...a) : null;
}
function max(values) {
  const a = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  return a.length ? Math.max(...a) : null;
}
function parsePerfLines(lines) {
  const pickNum = (re) => {
    for (const l of lines) {
      const m = re.exec(l);
      if (m) return Number(m[1]);
    }
    return null;
  };
  return {
    rendererInit: pickNum(/WebGLRenderer init: ([0-9.]+)ms/),
    tileFactoryInit: pickNum(/TileFactory\.init: ([0-9.]+)ms/),
    buildTable: pickNum(/buildTable: ([0-9.]+)ms/),
    buildWalls: pickNum(/buildWalls: ([0-9.]+)ms/),
    buildLights: pickNum(/buildLights: ([0-9.]+)ms/),
    buildEnvironment: pickNum(/buildEnvironment: ([0-9.]+)ms/),
    setupRenderPipeline: pickNum(/setupRenderPipeline: ([0-9.]+)ms/),
    compileAndPrewarm: pickNum(/compile \+ 预渲染[^:]*: ([0-9.]+)ms/),
    initSceneTotal: pickNum(/initScene total: ([0-9.]+)ms/),
  };
}

const port = await getFreePort();
const origin = `http://127.0.0.1:${port}`;
const outDir = path.dirname(OUT_FILE);
fs.mkdirSync(outDir, { recursive: true });
const serverLog = path.join(outDir, `cold-start-${LABEL}-server.log`);
const logFd = fs.openSync(serverLog, 'w');
const recordsDir = path.join(outDir, 'records');
fs.mkdirSync(recordsDir, { recursive: true });
const server = spawn(process.execPath, ['server.ts'], {
  cwd: ROOT,
  env: { ...process.env, NODE_ENV: 'production', PORT: String(port), GAME_RECORDS_DIR: recordsDir, LOG_LEVEL: 'error' },
  stdio: ['ignore', logFd, logFd],
});

const chrome = await requireChromeOrSkip({ requireChrome: strictBrowserRequired() });
const software = softwareGlRequested(process.env);
const runs = [];
let gpu = null;
let browserVersion = '';
try {
  if (!(await waitForHealth(port, 25000))) {
    throw new Error(`隔离生产服务端未在 25s 内就绪，见 ${serverLog}`);
  }
  const puppeteer = (await import('puppeteer')).default;
  for (let i = 0; i < RUNS; i++) {
    const url = `${origin}/game.html?seat=${i % 4}&name=ColdProbe${i}&dbg=1&perf=1`;
    const browser = await launchGateBrowser(puppeteer, chrome, {
      software,
      extraArgs: ['--enable-precise-memory-info'],
    });
    try {
      const page = await browser.newPage();
      if (!browserVersion) browserVersion = await browser.version();
      await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
      const perfLines = [];
      const pageErrors = [];
      page.on('console', (msg) => {
        const t = msg.text();
        if (t.includes('[perf]')) perfLines.push(t.replace(/^\[perf\]\s*/, ''));
      });
      page.on('pageerror', (err) => pageErrors.push(String(err && err.message ? err.message : err)));
      await page.evaluateOnNewDocument(() => {
        const probe = {
          startedAt: +performance.now().toFixed(1),
          longTasks: [],
          firstRafAt: null,
          sceneCanvasAt: null,
          sceneReadyAt: null,
          frameFirstValue: null,
          loopRenderingAt: null,
          frameCountAtEnd: null,
          loaderHiddenAt: null,
          errorOverlayAt: null,
          heapAtReady: null,
        };
        window.__coldProbe = probe;
        try {
          new window.PerformanceObserver((list) => {
            for (const e of list.getEntries())
              probe.longTasks.push({ start: +e.startTime.toFixed(1), duration: +e.duration.toFixed(1) });
          }).observe({ type: 'longtask', buffered: true });
        } catch {
          /* ignore */
        }
        window.requestAnimationFrame((t) => {
          probe.firstRafAt = +t.toFixed(1);
        });
        const timer = setInterval(() => {
          const p = window.__coldProbe;
          if (!p) return;
          if (p.sceneCanvasAt == null) {
            const c = document.querySelector('#app canvas');
            if (c) p.sceneCanvasAt = +performance.now().toFixed(1);
          }
          if (p.sceneReadyAt == null) {
            const r = window.__sceneRefs && window.__sceneRefs.renderer;
            if (r && r.info && r.info.render && r.info.render.frame > 0) {
              p.sceneReadyAt = +performance.now().toFixed(1);
              p.frameFirstValue = r.info.render.frame;
              p.heapAtReady = performance.memory ? performance.memory.usedJSHeapSize : null;
            }
          }
          if (p.sceneReadyAt != null && p.loopRenderingAt == null) {
            const r2 = window.__sceneRefs && window.__sceneRefs.renderer;
            if (r2 && r2.info && r2.info.render && r2.info.render.frame > p.frameFirstValue) {
              p.loopRenderingAt = +performance.now().toFixed(1);
            }
          }
          if (p.sceneReadyAt != null) {
            const r3 = window.__sceneRefs && window.__sceneRefs.renderer;
            if (r3 && r3.info && r3.info.render) p.frameCountAtEnd = r3.info.render.frame;
          }
          if (p.loaderHiddenAt == null) {
            const l = document.getElementById('loader');
            if (l && l.classList.contains('hide')) p.loaderHiddenAt = +performance.now().toFixed(1);
          }
          if (p.errorOverlayAt == null) {
            const e = document.getElementById('errorOverlay');
            if (e && e.open) p.errorOverlayAt = +performance.now().toFixed(1);
          }
        }, 25);
        window.addEventListener('load', () => {
          setTimeout(() => clearInterval(timer), 120000);
        });
      });
      const t0 = Date.now();
      await page.goto(url, { waitUntil: 'load', timeout: 120000 });
      const loadEventWallMs = Date.now() - t0;
      const readyWallStart = Date.now();
      await page.waitForFunction(
        () => {
          const p = window.__coldProbe;
          return !!p && p.sceneReadyAt != null && p.loaderHiddenAt != null;
        },
        { timeout: 120000, polling: 50 }
      );
      const readyWallMs = Date.now() - readyWallStart;
      await sleep(350);
      const data = await page.evaluate(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        const paints = performance
          .getEntriesByType('paint')
          .map((p) => ({ name: p.name, startTime: +p.startTime.toFixed(1) }));
        const res = performance.getEntriesByType('resource').map((r) => ({
          name: new URL(r.name).pathname,
          duration: +r.duration.toFixed(1),
          transferSize: r.transferSize,
          encodedBodySize: r.encodedBodySize,
          decodedBodySize: r.decodedBodySize,
        }));
        const g =
          window.__sceneRefs && window.__sceneRefs.renderer && window.__sceneRefs.renderer.getContext
            ? window.__sceneRefs.renderer.getContext()
            : null;
        let renderer = '';
        if (g) {
          try {
            const ext = g.getExtension('WEBGL_debug_renderer_info');
            renderer = String(ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER) || '');
          } catch {
            /* ignore */
          }
        }
        return {
          probe: window.__coldProbe,
          paint: {
            firstPaint: paints.find((p) => p.name === 'first-paint')?.startTime ?? null,
            firstContentfulPaint: paints.find((p) => p.name === 'first-contentful-paint')?.startTime ?? null,
          },
          nav: nav
            ? {
                responseEnd: +nav.responseEnd.toFixed(1),
                domInteractive: +nav.domInteractive.toFixed(1),
                domContentLoadedEventEnd: +nav.domContentLoadedEventEnd.toFixed(1),
                loadEventEnd: +nav.loadEventEnd.toFixed(1),
                duration: +nav.duration.toFixed(1),
              }
            : null,
          resources: res,
          renderer,
          errorOpen: !!document.getElementById('errorOverlay')?.open,
          loaderHiddenClass: !!document.getElementById('loader')?.classList.contains('hide'),
        };
      });
      if (!gpu)
        gpu = {
          renderer: data.renderer,
          rendererClass: /swiftshader|llvmpipe|software|basic render/i.test(data.renderer)
            ? 'software'
            : data.renderer
              ? 'hardware'
              : 'unknown',
          softwareOptIn: software,
        };
      const perf = parsePerfLines(perfLines);
      const lt = data.probe.longTasks || [];
      runs.push({
        run: i + 1,
        url,
        wallMs: Date.now() - t0,
        loadEventWallMs,
        readyWallMs,
        fcpMs: data.paint.firstContentfulPaint,
        firstPaintMs: data.paint.firstPaint,
        dclMs: data.nav?.domContentLoadedEventEnd ?? null,
        loadEventEndMs: data.nav?.loadEventEnd ?? null,
        responseEndMs: data.nav?.responseEnd ?? null,
        firstRafAt: data.probe.firstRafAt,
        sceneCanvasAt: data.probe.sceneCanvasAt,
        sceneReadyAt: data.probe.sceneReadyAt,
        loopRenderingAt: data.probe.loopRenderingAt,
        frameCountAtEnd: data.probe.frameCountAtEnd,
        loaderHiddenAt: data.probe.loaderHiddenAt,
        errorOverlayAt: data.probe.errorOverlayAt,
        errorOpenAtEnd: data.errorOpen,
        longTaskCount: lt.length,
        longTaskTotalMs: Math.round(lt.reduce((a, b) => a + b.duration, 0) * 10) / 10,
        longTaskMaxMs: lt.length ? Math.max(...lt.map((x) => x.duration)) : 0,
        longTasks: lt,
        perf,
        perfLines,
        pageErrors,
        gpuRenderer: data.renderer,
        resources: data.resources,
      });
      console.log(
        `[cold-start] ${LABEL} run ${i + 1}/${RUNS}: FCP=${data.paint.firstContentfulPaint}ms FP=${data.paint.firstPaint}ms DCL=${data.nav?.domContentLoadedEventEnd}ms load=${data.nav?.loadEventEnd}ms framePos@${data.probe.sceneReadyAt}ms loopRendering=${data.probe.loopRenderingAt}ms loaderHidden=${data.probe.loaderHiddenAt}ms canvas=${data.probe.sceneCanvasAt}ms initScene=${perf.initSceneTotal}ms compile+预渲染=${perf.compileAndPrewarm}ms longTasks=${lt.length}/${Math.round(lt.reduce((a, b) => a + b.duration, 0))}ms`
      );
    } finally {
      try {
        await browser.close();
      } catch {
        /* ignore */
      }
    }
  }
} finally {
  try {
    server.kill();
  } catch {
    /* ignore */
  }
  await sleep(300);
  if (server.exitCode === null) {
    try {
      server.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
  try {
    fs.closeSync(logFd);
  } catch {
    /* ignore */
  }
}

const fields = [
  'fcpMs',
  'firstPaintMs',
  'dclMs',
  'loadEventEndMs',
  'sceneReadyAt',
  'loopRenderingAt',
  'loaderHiddenAt',
  'sceneCanvasAt',
  'loadEventWallMs',
  'readyWallMs',
  'longTaskCount',
  'longTaskTotalMs',
  'longTaskMaxMs',
];
const aggregate = {};
for (const f of fields) {
  const vals = runs.map((r) => r[f]);
  aggregate[f] = { median: median(vals), min: min(vals), max: max(vals), values: vals };
}
for (const k of [
  'initSceneTotal',
  'compileAndPrewarm',
  'buildTable',
  'buildEnvironment',
  'buildWalls',
  'setupRenderPipeline',
  'rendererInit',
]) {
  const vals = runs.map((r) => r.perf[k]);
  aggregate[k] = { median: median(vals), min: min(vals), max: max(vals), values: vals };
}
const summary = {
  schemaVersion: 1,
  label: LABEL,
  generatedAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: process.platform,
    chromePath: chrome,
    chromeVersion: browserVersion,
    mode: 'production dist (NODE_ENV=production, 隔离端口)',
    headless: true,
    softwareOptIn: software,
    gpu,
    origin,
  },
  runsRequested: RUNS,
  runsCompleted: runs.length,
  aggregate,
  runs,
  limitations: [
    '本机 Windows + headless Edge + 当前 GPU/磁盘缓存条件；每次 run 为全新 Puppeteer 临时 profile/浏览器进程 (冷 shader 缓存)，但仍共用系统磁盘缓存与同一 GPU 驱动。',
    'FCP/FP 来自浏览器 Paint Timing；sceneReadyAt 仅表示探针首次观察到 renderer.info.render.frame>0 (可能早于首帧真正可见，例如 compileAsync 期间)；loopRenderingAt 为随后观察到渲染帧数再次增长的时刻；loaderHiddenAt 为 loader 加 hide 的时刻 (用户看到 3D 内容的近似就绪点)；控制台 [perf] 来自应用 ?dbg=1 的既有 dlog。',
    '共享开发机并发负载会放大绝对值与波动；未在真机、低端集显、移动端或持久用户 profile 上验证。',
  ],
};
fs.writeFileSync(OUT_FILE, JSON.stringify(summary, null, 2) + '\n', 'utf8');
console.log(`[cold-start] ${LABEL} 汇总 (median [min..max]):`);
for (const f of [
  'fcpMs',
  'firstPaintMs',
  'dclMs',
  'loadEventEndMs',
  'sceneReadyAt',
  'loopRenderingAt',
  'loaderHiddenAt',
  'initSceneTotal',
  'compileAndPrewarm',
  'longTaskCount',
  'longTaskTotalMs',
]) {
  const a = aggregate[f];
  console.log(`  ${f}: ${a.median} [${a.min}..${a.max}]`);
}
console.log(`[cold-start] 报告: ${OUT_FILE}`);

#!/usr/bin/env node
// ============================================================
// scripts/e2e/mobile-smoke.mjs — 移动端视口设备模拟冒烟 (实验性)
// ------------------------------------------------------------
// 真机尚未验证；这里用 DevTools 设备模拟跑两种常见尺寸:
//   375×667 (竖屏) / 812×375 (横屏)
// 每个尺寸以 ?mode=single&dbg=1 打开单机对局页，等待真实场景就绪后:
//   - 要求 window.__sceneRefs 的 camera/controls/renderer 均存在 (缺失=失败，不再当通过);
//   - 校验默认相机距离落在 [11.5, 34.5] (竖屏默认 27.5, maxDistance 38; 横屏档位 22);
//   - 校验已真实渲染帧、canvas 尺寸非零、截图文件有效;
//   - 汇总控制台错误与未捕获页面异常 (过滤 favicon/WebGL/GPU/Autoplay 非致命提示);
//   - 截图与结果写入 <项目>/test-results/platform-gates/mobile/ (或 MOBILE_OUT_DIR)，
//     不写仓库根 screenshots/。
//
// 用法:
//   NODE_ENV=test PORT=18080 node server.ts        # 另开终端
//   node scripts/e2e/mobile-smoke.mjs                  # 或 npm run test:mobile
// 环境变量: TEST_PORT || PORT (默认 18080) / MOBILE_OUT_DIR / MOBILE_SETTLE_MS=2500 /
//           MOBILE_NAV_TIMEOUT_MS=60000 / MOBILE_READY_TIMEOUT_MS=90000 /
//           PERF_SOFTWARE=1 显式软件渲染对照 (默认硬件 GPU) / REQUIRE_CHROME=1 严格 (默认即严格);
//           仅显式 REQUIRE_CHROME=0 或 ALLOW_MISSING_BROWSER=1 时无浏览器才打印 [skip] 未运行 (exit 0)
// 退出码: 0 = 全部视口通过; 1 = 存在失败/异常视口; 2 = 未运行 (服务端不可达/配置/浏览器启动失败)
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_NAV_TIMEOUT_MS,
  DEFAULT_READY_TIMEOUT_MS,
  ROOT,
  attachPageDiagnostics,
  envNumber,
  launchGateBrowser,
  readAppState,
  readGpuInfo,
  resolveArtifactPath,
  sleep,
  softwareGlRequested,
  strictBrowserRequired,
  waitForAppReady,
} from '../gates/platform-gates-common.mjs';
import { requireChromeOrSkip } from '../lib/chrome-launcher.mjs';

const PORT = process.env.TEST_PORT || process.env.PORT || '18080';
const URL = `http://127.0.0.1:${PORT}/game.html?mode=single&seat=0&name=Mobile&dbg=1`;
const OUT_DIR = resolveArtifactPath('test-results/platform-gates/mobile', process.env.MOBILE_OUT_DIR);
const MIN_CAM_DIST = 11.5;
const MAX_CAM_DIST = 34.5;

const VIEWPORTS = [
  { name: 'portrait-375x667', width: 375, height: 667, isMobile: true, deviceScaleFactor: 2 },
  { name: 'landscape-812x375', width: 812, height: 375, isMobile: true, deviceScaleFactor: 2 },
];

async function serverReachable() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

function round(value, digits) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

async function main() {
  let navTimeoutMs;
  let readyTimeoutMs;
  let settleMs;
  try {
    navTimeoutMs = envNumber(process.env.MOBILE_NAV_TIMEOUT_MS, DEFAULT_NAV_TIMEOUT_MS, 'MOBILE_NAV_TIMEOUT_MS');
    readyTimeoutMs = envNumber(
      process.env.MOBILE_READY_TIMEOUT_MS,
      DEFAULT_READY_TIMEOUT_MS,
      'MOBILE_READY_TIMEOUT_MS'
    );
    settleMs = envNumber(process.env.MOBILE_SETTLE_MS, 2500, 'MOBILE_SETTLE_MS');
    if (!(navTimeoutMs > 0) || !(readyTimeoutMs > 0) || !(settleMs >= 0)) throw new Error('超时/等待参数必须合法');
  } catch (err) {
    console.error(`[mobile-smoke] 配置错误: ${err && err.message ? err.message : err}`);
    process.exit(2);
  }

  // 默认严格: 缺少浏览器 → exit 1 (未运行不计通过)；仅显式宽松模式才会 [skip] exit 0
  const chrome = await requireChromeOrSkip({ requireChrome: strictBrowserRequired(process.env) });

  if (!(await serverReachable())) {
    console.error(
      `[mobile-smoke] ✗ 未运行：无法访问 http://127.0.0.1:${PORT}/health — ${PORT} 端口没有可用的测试服务端。`
    );
    console.error(`[mobile-smoke] 先启动服务端: NODE_ENV=test PORT=${PORT} node server.ts`);
    console.error('[mobile-smoke] 服务端不可达属于未执行检查，不构成通过 (exit 2)。');
    process.exit(2);
  }

  const puppeteer = (await import('puppeteer')).default;
  const software = softwareGlRequested(process.env);
  const result = {
    schemaVersion: 2,
    createdAt: new Date().toISOString(),
    url: URL,
    port: String(PORT),
    outDir: OUT_DIR,
    thresholds: { minCamDist: MIN_CAM_DIST, maxCamDist: MAX_CAM_DIST, settleMs },
    gpu: null,
    browserVersion: '',
    viewports: [],
    verdict: 'fail',
    passed: false,
    failures: 0,
  };
  let browser;
  try {
    browser = await launchGateBrowser(puppeteer, chrome, { software });
  } catch (err) {
    console.error(`[mobile-smoke] 浏览器启动失败: ${err && err.message ? err.message : err}`);
    process.exit(2);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  let failures = 0;
  try {
    result.browserVersion = await browser.version();
    console.log(`[mobile-smoke] 浏览器 ${result.browserVersion} | 目标 ${URL}`);
    for (const vp of VIEWPORTS) {
      const page = await browser.newPage();
      const diag = attachPageDiagnostics(page);
      const row = {
        name: vp.name,
        width: vp.width,
        height: vp.height,
        status: 'error',
        reasons: [],
        camDist: null,
        renderFrame: 0,
        drawCalls: 0,
        canvasCss: null,
        screenshot: null,
        screenshotBytes: 0,
        consoleErrors: [],
        pageErrors: diag.pageErrors,
        requestFailures: diag.requestFailures,
      };
      try {
        await page.setViewport({
          width: vp.width,
          height: vp.height,
          isMobile: vp.isMobile,
          hasTouch: true,
          deviceScaleFactor: vp.deviceScaleFactor,
        });
        const t0 = Date.now();
        await page.goto(URL, { waitUntil: 'load', timeout: navTimeoutMs });
        row.loadMs = Date.now() - t0;
        const ready = await waitForAppReady(page, {
          requireScene: true,
          waitLoaderHidden: true,
          timeoutMs: readyTimeoutMs,
          label: `mobile-smoke:${vp.name}`,
        });
        row.readyWaitMs = ready.waitedMs;
        // 等一局自动开局/发牌动画稳定
        await sleep(settleMs);
        const gpu = await readGpuInfo(page);
        if (!result.gpu) result.gpu = { ...gpu, softwareOptIn: software };
        const appState = await readAppState(page);
        row.renderFrame = appState.renderFrame;
        row.drawCalls = appState.drawCalls;
        row.canvasPixels = `${appState.canvasWidth}x${appState.canvasHeight}`;
        if (appState.errorOpen) {
          row.errorText = appState.errorText;
        }
        const cam = await page.evaluate(() => {
          const refs = window.__sceneRefs;
          if (!refs || !refs.camera || !refs.controls || !refs.renderer) return { ok: false };
          const canvas = refs.renderer.domElement || null;
          const info = refs.renderer.info || null;
          return {
            ok: true,
            camDist: refs.camera.position.distanceTo(refs.controls.target),
            renderFrame: info && info.render ? Number(info.render.frame) || 0 : 0,
            drawCalls: info && info.render ? Number(info.render.calls) || 0 : 0,
            canvasCssW: canvas ? canvas.clientWidth : 0,
            canvasCssH: canvas ? canvas.clientHeight : 0,
          };
        });
        if (cam.ok) {
          row.camDist = round(cam.camDist, 2);
          row.renderFrame = cam.renderFrame;
          row.drawCalls = cam.drawCalls;
          row.canvasCss = `${cam.canvasCssW}x${cam.canvasCssH}`;
        }
        const shot = path.join(OUT_DIR, `mobile-${vp.name}.png`);
        await page.screenshot({ path: shot, type: 'png' });
        const stat = fs.statSync(shot);
        row.screenshot = shot;
        row.screenshotBytes = stat.size;
        const bad = diag.consoleErrors.filter((e) => !/favicon|WebGL|GPU|Autoplay/i.test(e));
        row.consoleErrors = bad;
        const reasons = [];
        if (!cam.ok) reasons.push('scene-refs-missing');
        if (cam.ok && !(cam.camDist >= MIN_CAM_DIST && cam.camDist <= MAX_CAM_DIST))
          reasons.push('camera-distance-out-of-range');
        if (cam.ok && !(cam.canvasCssW > 0 && cam.canvasCssH > 0)) reasons.push('canvas-zero-size');
        if (cam.ok && !(cam.renderFrame > 0)) reasons.push('no-rendered-frames');
        if (stat.size < 5000) reasons.push('screenshot-too-small');
        if (appState.errorOpen) reasons.push('error-overlay-open');
        if (bad.length) reasons.push('console-errors');
        if (diag.pageErrors.length) reasons.push('page-errors');
        row.reasons = reasons;
        row.status = reasons.length === 0 ? 'pass' : 'fail';
        if (row.status !== 'pass') failures++;
        console.log(
          `${row.status === 'pass' ? '✓' : '✗'} ${vp.name}: 截图 ${path.relative(ROOT, shot)} (${stat.size}B) · 相机距离 ${row.camDist ?? '—'} · 渲染帧 ${row.renderFrame} · canvas ${row.canvasCss ?? '—'} · 控制台错误 ${bad.length}${reasons.length ? ' · ' + reasons.join(',') : ''}`
        );
        for (const e of bad.slice(0, 3)) console.log(`    console: ${e}`);
        for (const e of diag.pageErrors.slice(0, 3)) console.log(`    pageerror: ${e}`);
      } catch (err) {
        row.status = 'error';
        row.error = String(err && err.message ? err.message : err);
        row.reasons = ['scenario-error'];
        failures++;
        console.error(`✗ ${vp.name}: 采集失败 — ${row.error}`);
      } finally {
        try {
          await page.close();
        } catch {
          /* ignore */
        }
      }
      result.viewports.push(row);
    }
  } finally {
    try {
      await browser.close();
    } catch {
      /* ignore */
    }
  }
  result.finishedAt = new Date().toISOString();
  result.failures = failures;
  result.passed = failures === 0;
  result.verdict = failures === 0 ? 'pass' : 'fail';
  const resultFile = path.join(OUT_DIR, 'mobile-result.json');
  fs.writeFileSync(resultFile, JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(`[mobile-smoke] 结果已写入 ${resultFile}`);
  if (failures > 0) {
    console.log(`\n移动端模拟冒烟失败: ${failures} 项`);
    process.exit(1);
  }
  if (result.gpu && result.gpu.rendererClass !== 'hardware') {
    console.log(`\n注意: 当前为 ${result.gpu.rendererClass} 渲染器 (${result.gpu.renderer})，仅代表设备模拟冒烟通过。`);
  }
  console.log('\n移动端模拟冒烟通过 (真机仍未验证, 见 README「移动端」标注)');
}

main().catch((err) => {
  console.error('[mobile-smoke] 异常:', err && err.message ? err.message : err);
  process.exit(2);
});

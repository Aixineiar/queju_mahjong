#!/usr/bin/env node
// ============================================================
// scripts/mobile-smoke.mjs — 移动端设备模拟冒烟 (实验性)
// ------------------------------------------------------------
// 移动端真机尚未验证, 这里用 DevTools 等价的设备模拟跑两种常见尺寸:
//   375×667 (竖屏) / 812×375 (横屏)
// 每个尺寸打开单机对局页, 截图并收集控制台错误。
// 无 Chrome 时按 scripts/_chrome.mjs 的规则清晰跳过 (退出码 0);
// 需要严格门禁时用 REQUIRE_CHROME=1 (CI)。
//
// 用法:
//   NODE_ENV=test PORT=18080 node server.ts        # 另开终端
//   node scripts/mobile-smoke.mjs
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireChromeOrSkip } from './_chrome.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = process.env.TEST_PORT || process.env.PORT || '18080';
const URL = `http://127.0.0.1:${PORT}/game.html?mode=single&seat=0&name=Mobile&dbg=1`;
const OUT_DIR = path.join(ROOT, 'screenshots');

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

async function main() {
  const chrome = await requireChromeOrSkip({ requireChrome: process.env.REQUIRE_CHROME === '1' });
  if (!(await serverReachable())) {
    console.log(`[skip] 跳过 — ${PORT} 端口没有服务端。先运行: NODE_ENV=test PORT=${PORT} node server.ts`);
    process.exit(0);
  }
  const puppeteer = (await import('puppeteer')).default;
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader'],
  });
  let failures = 0;
  try {
    for (const vp of VIEWPORTS) {
      const page = await browser.newPage();
      const errors = [];
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });
      page.on('pageerror', (err) => errors.push(String(err)));
      await page.setViewport({
        width: vp.width,
        height: vp.height,
        isMobile: vp.isMobile,
        hasTouch: true,
        deviceScaleFactor: vp.deviceScaleFactor,
      });
      await page.goto(URL, { waitUntil: 'networkidle2', timeout: 30000 });
      // 等一局自动开局 (单机模式) 并让 3D 场景稳定
      await new Promise((r) => setTimeout(r, 4000));
      // 相机距离检查: 默认机位应落在 [11.5, 40] (竖屏默认 27.5, maxDistance 38),
      // 防止捏合/默认机位把相机推到墙外。
      const camDist = await page.evaluate(() => {
        const refs = window.__sceneRefs;
        if (!refs || !refs.camera || !refs.controls) return null;
        return refs.camera.position.distanceTo(refs.controls.target);
      });
      const shot = path.join(OUT_DIR, `mobile-${vp.name}.png`);
      await page.screenshot({ path: shot });
      const bad = errors.filter((e) => !/favicon|WebGL|GPU|Autoplay/i.test(e));
      const camOk = camDist == null || (camDist >= 11.5 && camDist <= 34.5);
      console.log(
        `${camOk ? '✓' : '✗'} ${vp.name}: 截图 ${path.relative(ROOT, shot)} · 相机距离 ${
          camDist == null ? '—' : camDist.toFixed(1)
        } · 控制台错误 ${bad.length}`
      );
      if (bad.length) {
        failures++;
        for (const e of bad.slice(0, 3)) console.log(`    ${e}`);
      }
      if (!camOk) failures++;
      await page.close();
    }
  } finally {
    await browser.close();
  }
  if (failures > 0) {
    console.log(`\n移动端模拟冒烟失败: ${failures} 项`);
    process.exit(1);
  }
  console.log('\n移动端模拟冒烟通过 (真机仍未验证, 见 README「移动端」标注)');
}

main().catch((err) => {
  console.error('[mobile-smoke] 异常:', err);
  process.exit(1);
});

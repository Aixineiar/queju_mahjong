// ============================================================
// scripts/perf/ui-scene-shots.mjs — 场景/UI 重构验收截图工具
// ------------------------------------------------------------
// 用本机 Edge headless (SwiftShader WebGL) 对真实页面截图:
//   · 3D 机位: 默认 3/4、俯视、抬头看天花、吊灯近景、四座位方位、桌面近景
//   · UI: 桌面 1400×900 / 1024×768 / 手机 390×844 / 横屏 844×390
// 用法:
//   node scripts/perf/ui-scene-shots.mjs [--url=...] [--out=screenshots/ui-scene] [--views=all]
//        [--ui=no] [--wait=9000] [--tag=baseline]
// 视口可用 --w/--h 覆盖 (默认 1400×900)。
// 输出 metrics.json: renderer.info (draw calls / triangles) + 1s rAF 帧数。
// 该文件保留为长期工具, 请勿删除。
// ============================================================
import puppeteer from 'puppeteer';
import { requireChromeOrSkip } from '../lib/chrome-launcher.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    return [k, v.length ? v.join('=') : 'true'];
  })
);
const PORT = process.env.PORT || args.port || '18110';
const URL = args.url || `http://127.0.0.1:${PORT}/game.html?mode=single&seat=0&name=Shot&dbg=1`;
const OUT = path.resolve(args.out || 'screenshots/ui-scene');
const TAG = args.tag || 'run';
const W = parseInt(args.w || '1400', 10);
const H = parseInt(args.h || '900', 10);
const WAIT = parseInt(args.wait || '9000', 10);
const VIEWS = new Set((args.views || 'all').split(','));
fs.mkdirSync(OUT, { recursive: true });

const chrome = await requireChromeOrSkip({ requireChrome: process.env.REQUIRE_CHROME === '1' });

const want = (n) => VIEWS.has('all') || VIEWS.has(n);

const browser = await puppeteer.launch({
  headless: true,
  executablePath: chrome,
  userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'queju-edge-')),
  args: [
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
const page = await browser.newPage();
await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
page.on('console', (m) => {
  const t = m.text();
  if (/\[(room|env|fx|perf|scene)\]/.test(t)) console.log('[page]', t);
});
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
await new Promise((r) => setTimeout(r, WAIT));

async function setCamera(cam) {
  await page.evaluate((cam) => {
    const refs = window.__sceneRefs;
    if (!refs) throw new Error('window.__sceneRefs 不可用 (需要 ?dbg=1)');
    const c = refs.controls;
    if (c) c.enableDamping = false;
    if (cam.pos) {
      refs.camera.position.set(cam.pos[0], cam.pos[1], cam.pos[2]);
    } else {
      const p = (cam.polar * Math.PI) / 180;
      const a = (cam.azi * Math.PI) / 180;
      const ty = cam.ty ?? 1;
      c.target.set(0, ty, 0);
      refs.camera.position.set(
        c.target.x + cam.dist * Math.sin(p) * Math.cos(a),
        c.target.y + cam.dist * Math.cos(p),
        c.target.z + cam.dist * Math.sin(p) * Math.sin(a)
      );
    }
    const t = cam.target || [0, cam.ty ?? 1, 0];
    if (c) c.target.set(t[0], t[1], t[2]);
    refs.camera.lookAt(t[0], t[1], t[2]);
    if (c) c.update();
    refs.renderer.render(refs.scene, refs.camera);
  }, cam);
  await new Promise((r) => setTimeout(r, 450));
}

// 世界坐标机位表。2026-10 比例重规划后房间是 3780×3780×2940 mm
// (FLOOR_Y = -20.17, CEIL_Y = 63.83), 机位 y 必须按新尺度写, 否则会贴地/穿天花。
const shots = [];
const add = (name, cam) => shots.push({ name, cam });

add('01-default', { dist: 20, polar: 50, azi: 90, ty: -3.0 });
add('02-top', { dist: 20, polar: 15, azi: 270, ty: 0.5 });
add('03-ceiling-up', { pos: [4, 8, 26], target: [0, 52, -6] });
add('04-pendant-close', { pos: [24, 40, 24], target: [0, 36, 0] });
add('05-table-close', { dist: 13.5, polar: 38, azi: 270, ty: 0.0 });
add('06-seat-south', { dist: 20, polar: 50, azi: 90, ty: -3.0 });
add('07-seat-west', { dist: 20, polar: 50, azi: 180, ty: -3.0 });
add('08-seat-north', { dist: 20, polar: 50, azi: 270, ty: -3.0 });
add('09-seat-east', { dist: 20, polar: 50, azi: 0, ty: -3.0 });
add('10-window-north', { pos: [0, 6.5, 12], target: [-36, 5.5, -54] });
add('11-window-west', { pos: [12, 6.5, 0], target: [-54, 5.5, 0] });
add('12-room-corner', { pos: [38, 16, 40], target: [-6, 6, -20] });
add('13-ceiling-wide', { pos: [14, 20, 44], target: [-2, 50, -2] });
add('14-pool-north', { pos: [24, 18, 18], target: [-6, -14, -42] });
add('15-pool-west', { pos: [18, 18, 24], target: [-42, -14, -6] });
add('16-pool-south', { pos: [-22, 18, -16], target: [6, -14, 42] });
add('17-pool-east', { pos: [-18, 18, -24], target: [42, -14, 6] });
add('18-pendant-side', { pos: [30, 34, 0], target: [0, 34, 0] });
add('19-pendant-low', { pos: [8, 6, 30], target: [0, 34, 0] });
add('20-above-ceiling', { pos: [0, 72, 6], target: [0, 0, 0] });
add('21-near-ceiling', { pos: [0, 56, 26], target: [0, 6, 0] });
add('22-room-wide', { pos: [0, 18, 50], target: [0, 2, -20] });
// 用鼠标滚轮能拉到的最远机位 (CAMERA.maxDist = 44): 验收"看整间屋子"的取景
add('23-zoom-out', { dist: 44, polar: 50, azi: 90, ty: -3.0 });
add('24-zoom-out-side', { dist: 44, polar: 55, azi: 180, ty: -3.0 });

const metrics = await page.evaluate(async () => {
  const refs = window.__sceneRefs;
  const info = refs?.renderer?.info;
  let frames = 0;
  const t0 = performance.now();
  await new Promise((resolve) => {
    const tick = () => {
      frames++;
      if (performance.now() - t0 >= 1000) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const scene = refs?.scene;
  let meshes = 0;
  let visible = 0;
  let lights = 0;
  scene?.traverse((o) => {
    if (o.isMesh) {
      meshes++;
      if (o.visible) visible++;
    }
    if (o.isLight) lights++;
  });
  return {
    fps: frames,
    calls: info?.render?.calls ?? null,
    triangles: info?.render?.triangles ?? null,
    programs: info?.programs?.length ?? null,
    meshes,
    visibleMeshes: visible,
    lights,
  };
});
console.log('[metrics]', JSON.stringify(metrics));
fs.writeFileSync(path.join(OUT, `metrics-${TAG}.json`), JSON.stringify(metrics, null, 2));

for (const s of shots) {
  if (!want(s.name)) continue;
  await setCamera(s.cam);
  const file = path.join(OUT, `${TAG}-${s.name}.png`);
  await page.screenshot({ path: file });
  console.log('shot', file);
}

// ---------- UI 截图 ----------
if (args.ui !== 'no') {
  const uiSizes = [
    ['desktop', 1400, 900],
    ['laptop', 1024, 768],
    ['phone', 390, 844],
    ['landscape', 844, 390],
  ];
  if (W !== 1400 || H !== 900) {
    // 已经是指定视口: 只拍当前尺寸
    uiSizes.length = 0;
    uiSizes.push(['custom', W, H]);
  }
  // 恢复默认机位 (注意: 与 init.ts 一致, 视线中心在 CAMERA.targetY=-3, 这样手牌可见)
  await setCamera({ dist: 20, polar: 50, azi: 90, ty: -3.0 });
  for (const [name, w, h] of uiSizes) {
    if (!want('ui')) continue;
    await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    // 手机竖屏用与 init.ts 一致的窄屏视线中心, 手牌会落在行动坞上方
    await setCamera({ dist: 20, polar: 50, azi: 90, ty: name === 'phone' ? -5.5 : -3.0 });
    await new Promise((r) => setTimeout(r, 900));
    const file = path.join(OUT, `${TAG}-ui-${name}.png`);
    await page.screenshot({ path: file });
    console.log('shot', file);
  }
}

// UI 交互态: 打开战况/场况面板 (验证信息完整度)
if (args.ui !== 'no' && want('ui')) {
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  await new Promise((r) => setTimeout(r, 400));
  await page.screenshot({ path: path.join(OUT, `${TAG}-ui-state.png`) });
  console.log('shot', path.join(OUT, `${TAG}-ui-state.png`));
}

await browser.close();
console.log('[done]', OUT);

// 最终验收截图: 多角度, 用于人工比对
import puppeteer from 'puppeteer';
import { requireChromeOrSkip } from '../lib/chrome-launcher.mjs';
import fs from 'node:fs';
const PORT = process.env.TEST_PORT || process.env.PORT || '18080';
const OUT = process.argv[2] || 'screenshots/scene-v8';
fs.mkdirSync(OUT, { recursive: true });

const chrome = await requireChromeOrSkip({ requireChrome: process.env.REQUIRE_CHROME === '1' });

const browser = await puppeteer.launch({
  headless: true,
  executablePath: chrome,
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--hide-scrollbars',
  ],
});
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 900 });
await page.goto(`http://127.0.0.1:${PORT}/game.html?seat=2&name=Shot&dbg=1`, {
  waitUntil: 'domcontentloaded',
  timeout: 120000,
});
await new Promise((r) => setTimeout(r, 22000));

const SHOTS = [
  { name: 'default', dist: 26, polar: 50, azi: 270, ty: 1.0 },
  { name: 'low', dist: 22, polar: 76, azi: 270, ty: 2.0 },
  { name: 'top', dist: 30, polar: 15, azi: 270, ty: 0.5 },
  { name: 'far', dist: 33, polar: 44, azi: 270, ty: 1.0 },
  { name: 'room-nw', dist: 30, polar: 62, azi: 200, ty: 2.0 },
  { name: 'room-se', dist: 30, polar: 62, azi: 20, ty: 2.0 },
  { name: 'seat0', dist: 26, polar: 50, azi: 90, ty: 1.0 },
];

for (const s of SHOTS) {
  await page.evaluate((s) => {
    const refs = window.__sceneRefs;
    const cam = refs.camera;
    const ctl = refs.controls;
    ctl.enableDamping = false;
    const p = (s.polar * Math.PI) / 180;
    const a = (s.azi * Math.PI) / 180;
    ctl.target.set(0, s.ty, 0);
    cam.position.set(
      ctl.target.x + s.dist * Math.sin(p) * Math.cos(a),
      ctl.target.y + s.dist * Math.cos(p),
      ctl.target.z + s.dist * Math.sin(p) * Math.sin(a)
    );
    cam.lookAt(ctl.target);
    ctl.update();
    refs.renderer.render(refs.scene, cam);
  }, s);
  await new Promise((r) => setTimeout(r, 350));
  await page.screenshot({ path: `${OUT}/${s.name}.png` });
  console.log(`✓ ${OUT}/${s.name}.png`);
}
await browser.close();

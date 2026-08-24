// 验证单人模式: 启动浏览器访问 game.html?mode=single, 截图 + 抓 console 错误
// 关键检查: /lib/mahjong.ts 和 /lib/game-flow.ts 不再 500, 单人模式 UI 正常加载
import puppeteer from 'puppeteer';
import fs from 'node:fs';

const URL = process.env.URL || 'http://localhost:8099/game.html?mode=single&seat=0&name=tester';
const OUT_DIR = '/home/z/my-project/download';

const consoleErrors = [];
const networkFailures = [];

const browser = await puppeteer.launch({
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });

page.on('console', (msg) => {
  const type = msg.type();
  const text = msg.text();
  if (type === 'error') consoleErrors.push(text);
  if (type === 'warning' && text.includes('500')) consoleErrors.push('[warn] ' + text);
});
page.on('requestfailed', (req) => {
  networkFailures.push(`${req.url()} -> ${req.failure()?.errorText}`);
});
page.on('response', (res) => {
  if (res.status() >= 400) {
    networkFailures.push(`${res.url()} -> HTTP ${res.status()}`);
  }
});

console.log(`[test] visiting ${URL}`);
try {
  await page.goto(URL, { waitUntil: 'networkidle2', timeout: 15000 });
} catch (e) {
  console.log('[test] goto timeout (probably fine, page may have ongoing ws):', e.message);
}

// wait 5 seconds for the single-player engine to spin up + dice phase to render
await new Promise((r) => setTimeout(r, 5000));

const snapshot = await page.evaluate(() => {
  const isSingle =
    new URLSearchParams(location.search).get('mode') === 'single';
  const hasLobby = !!document.querySelector('#lobby, .lobby, [data-screen="lobby"]');
  const hasGame = !!document.querySelector('canvas') || !!document.querySelector('#game-canvas, #app, #root');
  // 看是否有"投骰"按钮 (单人模式进入后会显示)
  const rollBtnText = Array.from(document.querySelectorAll('button'))
    .map((b) => b.textContent?.trim())
    .filter(Boolean)
    .slice(0, 15);
  return {
    url: location.href,
    isSingle,
    hasLobby,
    hasGame,
    rollBtnText,
    bodyText: (document.body.innerText || '').slice(0, 300),
  };
});

console.log('[test] page snapshot:', JSON.stringify(snapshot, null, 2));

// screenshot
fs.mkdirSync(OUT_DIR, { recursive: true });
const shotPath = `${OUT_DIR}/singleplayer_v2_after_fix.png`;
await page.screenshot({ path: shotPath, fullPage: false });
console.log('[test] screenshot:', shotPath);

await browser.close();

console.log('');
console.log('=== console errors ===');
console.log(consoleErrors.length === 0 ? '(none)' : consoleErrors.join('\n'));
console.log('');
console.log('=== network failures (4xx/5xx) ===');
console.log(networkFailures.length === 0 ? '(none)' : networkFailures.join('\n'));

// 退出码: 有 console error 或 network failure 都视为失败
const failed = consoleErrors.length > 0 || networkFailures.length > 0;
console.log('');
console.log(failed ? 'FAIL ❌' : 'PASS ✓');
process.exit(failed ? 1 : 0);

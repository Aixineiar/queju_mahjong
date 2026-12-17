// ============================================================
// scripts/_chrome.mjs — Chrome 可执行文件探测 (Puppeteer 脚本共用)
// ------------------------------------------------------------
// perf-bench / visual-regression / mobile-smoke 都依赖本机 Chrome。没有浏览器时
// 必须给出清晰跳过原因并以 0 退出 (本地开发), requireChrome 模式 (CI) 才报错。
// 探测顺序: 显式环境变量 → Puppeteer 自带浏览器 → 系统常见安装路径。
// ------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';

/** 系统常见安装路径 (Windows / macOS / Linux) */
function systemCandidates() {
  const win = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe'),
    process.env['PROGRAMFILES(X86)'] &&
      path.join(process.env['PROGRAMFILES(X86)'], 'Google/Chrome/Application/chrome.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft/Edge/Application/msedge.exe'),
  ];
  return [
    ...win,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
}

/** @returns {Promise<string | null>} 可用的 Chrome 可执行文件路径 */
export async function findChrome() {
  const explicit = process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH;
  if (explicit && fs.existsSync(explicit)) return explicit;
  try {
    const puppeteer = (await import('puppeteer')).default;
    const p = await puppeteer.executablePath();
    if (p && fs.existsSync(p)) return p;
  } catch {
    /* 未安装自带浏览器 */
  }
  for (const c of systemCandidates()) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/**
 * 解析 Chrome 或用清晰原因退出。
 * @param {{ requireChrome?: boolean }} [opts]
 * @returns {Promise<string>} chrome 路径
 */
export async function requireChromeOrSkip(opts = {}) {
  const chrome = await findChrome();
  if (chrome) return chrome;
  const reason =
    '未找到 Chrome (可执行文件探测失败)。安装方式: npx puppeteer browsers install chrome, ' +
    '或设置 CHROME_PATH 指向本机 Chrome。';
  if (opts.requireChrome) {
    console.error(`[skip] ${reason} (requireChrome=true, 以失败退出)`);
    process.exit(1);
  }
  console.log(`[skip] 跳过 — ${reason}`);
  console.log('       CI 中请安装 Chrome 并设置 requireChrome, 本地可忽略。');
  process.exit(0);
}

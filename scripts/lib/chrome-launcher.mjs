// ============================================================
// scripts/lib/chrome-launcher.mjs — Chromium 内核浏览器可执行文件探测 (Puppeteer 脚本共用)
// ------------------------------------------------------------
// perf-bench / visual-regression / mobile-smoke 等脚本依赖本机 Chromium 内核
// 浏览器 (Chrome / Edge / Chromium 均可)。
//
// 探测顺序:
//   1. 显式环境变量 CHROME_PATH / PUPPETEER_EXECUTABLE_PATH
//      —— 显式指定但路径不存在时直接给出原因，不再悄悄回退到别的浏览器；
//   2. Puppeteer 自带缓存 (puppeteer.executablePath(), 仅当文件实际存在)；
//   3. 系统常见安装路径:
//      Windows: Chrome / Edge 的 x64、x86、用户级 (LOCALAPPDATA) 安装路径;
//      macOS:   Chrome / Edge / Chromium;
//      Linux:   google-chrome / chromium / microsoft-edge 等。
//
// 缺少可用浏览器时:
//   requireChrome 严格模式 → 打印 [fail] 并以 1 退出 (门禁/检查未运行，不计通过);
//   非严格模式 (仅本地辅助工具显式选择) → 打印 [skip] 未运行 并以 0 退出。
// 三个官方门禁脚本 (perf-bench / visual-regression / mobile-smoke) 默认走严格
// 模式，只有显式 REQUIRE_CHROME=0 或 ALLOW_MISSING_BROWSER=1 才允许跳过。
// ------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';

/** 判断路径是否指向存在的普通文件 */
function existingFile(p) {
  if (!p) return false;
  try {
    return fs.existsSync(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * 系统常见安装路径候选 (按平台展开环境变量，便于单测注入 env/platform)。
 * @param {NodeJS.ProcessEnv} [env]
 * @param {NodeJS.Platform} [platform]
 * @returns {string[]}
 */
export function systemCandidates(env = process.env, platform = process.platform) {
  /** @type {string[]} */
  const out = [];
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA;
    const programFiles = env.PROGRAMFILES;
    const programFilesX86 = env['PROGRAMFILES(X86)'];
    const programW6432 = env.PROGRAMW6432;
    const roots = [
      ...(localAppData ? [localAppData] : []),
      ...(programFiles ? [programFiles] : []),
      ...(programW6432 ? [programW6432] : []),
      ...(programFilesX86 ? [programFilesX86] : []),
    ];
    for (const root of roots) {
      out.push(
        path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(root, 'Chromium', 'Application', 'chrome.exe')
      );
    }
  } else if (platform === 'darwin') {
    out.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    );
  } else {
    out.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
      '/usr/bin/microsoft-edge-stable',
      '/snap/bin/chromium'
    );
  }
  return out;
}

/**
 * 根据可执行文件名/路径粗略识别浏览器类型。
 * @param {string} filePath
 * @returns {'edge' | 'chrome' | 'chromium' | 'unknown'}
 */
export function browserKind(filePath) {
  const base = path.basename(String(filePath || '')).toLowerCase();
  if (base.includes('msedge') || base.includes('microsoft-edge') || base.includes('microsoft edge')) return 'edge';
  if (base.includes('chromium')) return 'chromium';
  if (base.includes('chrome')) return 'chrome';
  return 'unknown';
}

/**
 * 探测浏览器并返回来源信息；找不到时给出具体原因。
 * @param {NodeJS.ProcessEnv} [env]
 * @param {NodeJS.Platform} [platform]
 * @returns {Promise<{ path: string | null, source: string | null, kind: string | null, reason?: string }>}
 */
export async function findChromeInfo(env = process.env, platform = process.platform) {
  const explicitName = env.CHROME_PATH
    ? 'CHROME_PATH'
    : env.PUPPETEER_EXECUTABLE_PATH
      ? 'PUPPETEER_EXECUTABLE_PATH'
      : null;
  const explicit = explicitName === 'CHROME_PATH' ? env.CHROME_PATH : env.PUPPETEER_EXECUTABLE_PATH;
  if (explicitName && explicit) {
    if (existingFile(explicit)) {
      return { path: explicit, source: explicitName, kind: browserKind(explicit) };
    }
    return {
      path: null,
      source: explicitName,
      kind: null,
      reason: `显式指定的 ${explicitName}=${explicit} 不存在或不是普通文件`,
    };
  }

  try {
    const puppeteer = (await import('puppeteer')).default;
    const cached = await puppeteer.executablePath();
    if (existingFile(cached)) {
      return { path: cached, source: 'puppeteer-cache', kind: browserKind(cached) };
    }
  } catch {
    /* 未安装 puppeteer 或缓存未下载，继续探测系统浏览器 */
  }

  for (const candidate of systemCandidates(env, platform)) {
    if (existingFile(candidate)) {
      return { path: candidate, source: 'system', kind: browserKind(candidate) };
    }
  }
  return {
    path: null,
    source: null,
    kind: null,
    reason: '未在 Puppeteer 缓存与系统安装路径找到 Chrome / Edge / Chromium',
  };
}

/**
 * 兼容旧调用：只返回可用路径或 null。
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<string | null>}
 */
export async function findChrome(env = process.env) {
  const info = await findChromeInfo(env);
  return info.path;
}

/**
 * 解析可用浏览器；找不到时按严格/宽松策略退出。
 * - requireChrome=true: 门禁未运行 → 非零退出 (exit 1)，绝不伪装成通过;
 * - requireChrome=false: 仅打印 [skip] 未运行 (exit 0)，调用方须明确这是本地跳过。
 * @param {{ requireChrome?: boolean }} [opts]
 * @returns {Promise<string>} 浏览器可执行文件路径
 */
export async function requireChromeOrSkip(opts = {}) {
  const info = await findChromeInfo();
  if (info.path) return info.path;
  const reason = info.reason || '未找到可用的 Chromium 内核浏览器';
  const hint =
    '修复方式: 安装 Chrome/Edge/Chromium，或运行 npx puppeteer browsers install chrome，' +
    '或用 CHROME_PATH 显式指向浏览器可执行文件 (Edge 示例: C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe)。';
  if (opts.requireChrome) {
    console.error(`[fail] 门禁未运行 — ${reason}。`);
    console.error(`       ${hint}`);
    console.error('[fail] 严格模式要求真实执行检查；未运行不计为通过。');
    process.exit(1);
  }
  console.log(`[skip] 未运行 — ${reason}。`);
  console.log(`       ${hint}`);
  console.log('[skip] 本次未执行任何检查，不构成通过（门禁脚本默认严格模式会以非零退出）。');
  process.exit(0);
}

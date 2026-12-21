// ============================================================
// scripts/gates/platform-gates-common.mjs — 平台门禁公共工具 (纯 Node，无第三方依赖)
// ------------------------------------------------------------
// perf-bench / visual-regression / mobile-smoke 以及 platform-gates-* 自测共用:
//   - 严格/宽松浏览器策略、硬件 GPU (默认) / 显式软件渲染对照参数;
//   - 浏览器 GPU 信息读取与渲染器分类 (真实 UNMASKED_RENDERER_WEBGL);
//   - 应用就绪等待 (load + 场景/大厅真实就绪 + loader 淡出完成);
//   - 产物目录解析 (默认 test-results/platform-gates/**，不写仓库根/cwd);
//   - 直接运行判断、环境变量与 URL 辅助函数。
// ------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** 项目根目录 (scripts/..) */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** 默认产物根目录 (已被 .gitignore 忽略) */
export const DEFAULT_ARTIFACT_ROOT = path.join(ROOT, 'test-results', 'platform-gates');

/** 默认就绪/导航超时 (本机 headless 冷启动实测可达数秒，留足余量) */
export const DEFAULT_READY_TIMEOUT_MS = 90000;
export const DEFAULT_NAV_TIMEOUT_MS = 60000;

/**
 * 门禁脚本是否要求浏览器/检查必须真实执行。
 * 默认严格 (未运行 = 非零失败)；只有显式 REQUIRE_CHROME=0 或 ALLOW_MISSING_BROWSER=1
 * 才降级为本地跳过 (打印 [skip] 未运行，exit 0 但不构成通过)。
 * REQUIRE_CHROME=1 始终严格。
 * @param {NodeJS.ProcessEnv} [env]
 */
export function strictBrowserRequired(env = process.env) {
  if (env.REQUIRE_CHROME === '1') return true;
  if (env.REQUIRE_CHROME === '0' || env.ALLOW_MISSING_BROWSER === '1') return false;
  return true;
}

/**
 * 是否显式请求 SwiftShader 软件渲染对照 (仅用于对照，不允许作为门禁通过)。
 * @param {NodeJS.ProcessEnv} [env]
 */
export function softwareGlRequested(env = process.env) {
  return env.PERF_SOFTWARE === '1' || env.GATE_SOFTWARE_GL === '1';
}

/**
 * 解析受控产物路径: 显式环境变量 (相对 cwd) 优先，否则相对项目根。
 * @param {string} defaultRel 相对项目根的默认路径
 * @param {string | undefined} envValue 环境变量覆盖值
 * @returns {string}
 */
export function resolveArtifactPath(defaultRel, envValue) {
  const raw = typeof envValue === 'string' ? envValue.trim() : '';
  if (raw) return path.resolve(process.cwd(), raw);
  return path.join(ROOT, defaultRel);
}

/**
 * 读取非负整数环境变量；非法值直接抛错，避免静默回退造成误判。
 * @param {string | undefined} raw
 * @param {number} fallback
 * @param {string} name
 */
export function envNumber(raw, fallback, name) {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`环境变量 ${name}=${raw} 不是有效数字`);
  return n;
}

/** @param {number} ms */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 为游戏页 URL 追加 dbg=1 (应用仅在 ?dbg=1 时暴露 window.__sceneRefs 就绪句柄)。
 * 仅用于测试门禁；不影响玩法逻辑，但会启用调试引用与调试发牌按钮显示。
 * @param {string} rawUrl
 * @returns {string}
 */
export function ensureDbgParam(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (!u.searchParams.has('dbg')) u.searchParams.set('dbg', '1');
    return u.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * 根据实际 WebGL 渲染器字符串分类。
 * @param {string} text
 * @returns {'hardware' | 'software' | 'unknown'}
 */
export function classifyRenderer(text) {
  const s = String(text || '').toLowerCase();
  if (!s || s.includes('(webgl unavailable)')) return 'unknown';
  if (
    s.includes('swiftshader') ||
    s.includes('llvmpipe') ||
    s.includes('softpipe') ||
    s.includes('lavapipe') ||
    s.includes('software') ||
    s.includes('basic render') ||
    /(^|[^a-z])warp([^a-z]|$)/.test(s)
  ) {
    return 'software';
  }
  return 'hardware';
}

/**
 * 启动 Puppeteer 浏览器: 默认硬件 GPU (不传软件光栅参数)；仅 software=true 时显式
 * 加 SwiftShader 对照参数。
 * @param {any} puppeteer
 * @param {string} chromePath
 * @param {{ software?: boolean, extraArgs?: string[], headless?: boolean }} [opts]
 */
export async function launchGateBrowser(puppeteer, chromePath, opts = {}) {
  const args = ['--no-sandbox', '--disable-setuid-sandbox', ...(opts.extraArgs || [])];
  if (opts.software) {
    args.push('--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  }
  return puppeteer.launch({
    executablePath: chromePath,
    headless: opts.headless !== false,
    args,
  });
}

/**
 * 读取页面实际使用的 WebGL 渲染器信息 (优先场景 renderer 的上下文)。
 * @param {any} page
 * @returns {Promise<{ vendor: string, renderer: string, version: string, shadingLanguageVersion: string, webglVersion: number, source: string, rendererClass: 'hardware' | 'software' | 'unknown' }>}
 */
export async function readGpuInfo(page) {
  const raw = await page.evaluate(() => {
    let gl = null;
    let source = 'probe-canvas';
    try {
      const refs = window.__sceneRefs;
      if (refs && refs.renderer && typeof refs.renderer.getContext === 'function') {
        const ctx = refs.renderer.getContext();
        if (ctx) {
          gl = ctx;
          source = 'scene-renderer';
        }
      }
    } catch {
      /* 场景尚未就绪时回退探针 canvas */
    }
    if (!gl) {
      try {
        const c = document.createElement('canvas');
        gl = c.getContext('webgl2') || c.getContext('webgl');
      } catch {
        /* ignore */
      }
    }
    if (!gl) {
      return {
        vendor: '(WebGL unavailable)',
        renderer: '(WebGL unavailable)',
        version: '',
        shadingLanguageVersion: '',
        webglVersion: 0,
        source: 'none',
      };
    }
    let webglVersion = 1;
    try {
      const WebGL2Ctor = window.WebGL2RenderingContext;
      if (WebGL2Ctor && gl instanceof WebGL2Ctor) webglVersion = 2;
    } catch {
      /* ignore */
    }
    let vendor = '';
    let renderer = '';
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      vendor = String((dbg && gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) || gl.getParameter(gl.VENDOR) || '');
      renderer = String((dbg && gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
    } catch {
      /* ignore */
    }
    return {
      vendor,
      renderer,
      version: String(gl.getParameter(gl.VERSION) || ''),
      shadingLanguageVersion: String(gl.getParameter(gl.SHADING_LANGUAGE_VERSION) || ''),
      webglVersion,
      source,
    };
  });
  return { ...raw, rendererClass: classifyRenderer(`${raw.vendor} | ${raw.renderer}`) };
}

/**
 * 读取页面应用状态快照 (供就绪轮询与失败诊断)。
 * @param {any} page
 */
export async function readAppState(page) {
  return page.evaluate(() => {
    const refs = window.__sceneRefs || null;
    const renderer = refs && refs.renderer ? refs.renderer : null;
    const info = renderer && renderer.info ? renderer.info : null;
    const errEl = document.getElementById('errorOverlay');
    const errorOpen = !!(errEl && errEl.open);
    const loader = document.getElementById('loader');
    let loaderVisibility = 'none';
    let loaderOpacity = 0;
    if (loader) {
      const cs = window.getComputedStyle(loader);
      loaderVisibility = cs.visibility;
      const op = parseFloat(cs.opacity || '1');
      loaderOpacity = Number.isFinite(op) ? op : 1;
    }
    const canvas = document.querySelector('#app canvas');
    return {
      readyState: document.readyState,
      href: location.href,
      hasRefs: !!refs,
      hasRenderer: !!(renderer && refs.scene && refs.camera),
      // PERF-06 就绪标志: main.ts 在 warmupScene (compileAsync + 首帧 render) 完成前置 false，
      // 完成后置 true；旧页面无该字段时按 true 兼容。
      warmupDone: refs ? refs._warmupDone !== false : false,
      renderFrame: info && info.render ? Number(info.render.frame) || 0 : 0,
      drawCalls: info && info.render ? Number(info.render.calls) || 0 : 0,
      canvasWidth: canvas ? canvas.width : 0,
      canvasHeight: canvas ? canvas.height : 0,
      loaderPresent: !!loader,
      loaderHiddenClass: !!(loader && loader.classList.contains('hide')),
      loaderVisibility,
      loaderOpacity,
      errorOpen,
      errorText: errorOpen ? String((document.getElementById('errorMsg') || {}).textContent || '') : '',
      lobbySeats: document.querySelectorAll('#seats > button').length,
      appChildren: (document.body || {}).children ? document.body.children.length : 0,
      virtualClockEnabled: !!(window.__platformGatesVirtualClock && window.__platformGatesVirtualClock.enabled),
      virtualClockNowMs: window.__platformGatesVirtualClock ? window.__platformGatesVirtualClock.now : null,
      virtualClockFrozen: !!(window.__platformGatesVirtualClock && window.__platformGatesVirtualClock.frozen),
    };
  });
}

/**
 * 等待应用真实就绪:
 *   - requireScene=true: 场景 renderer/scene/camera 已建、已至少渲染 1 帧、canvas 非零;
 *   - requireScene=false (大厅): load 完成且 lobby.ts 已渲染 4 个座位按钮;
 *   - waitLoaderHidden=true: #loader 已加 .hide 且透明过渡完成 (opacity≈0 / visibility hidden);
 *   - waitVirtualClock=true: 视觉 harness 的确定性虚拟时钟已推进到目标时刻并冻结 (场景相位可复现);
 *   - 任何时刻错误弹窗打开 → 立即抛错。
 * @param {any} page
 * @param {{ requireScene?: boolean, waitLoaderHidden?: boolean, waitVirtualClock?: boolean, settleMs?: number, timeoutMs?: number, pollMs?: number, label?: string }} [opts]
 */
export async function waitForAppReady(page, opts = {}) {
  const {
    requireScene = true,
    waitLoaderHidden = true,
    waitVirtualClock = false,
    settleMs = 0,
    timeoutMs = DEFAULT_READY_TIMEOUT_MS,
    pollMs = 150,
    label = 'app',
  } = opts;
  const started = Date.now();
  const deadline = started + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await readAppState(page);
    if (last.errorOpen) {
      throw new Error(`[${label}] 应用错误弹窗已打开: ${last.errorText || '(无文案)'}`);
    }
    let ok;
    if (requireScene) {
      ok =
        last.readyState === 'complete' &&
        last.hasRenderer &&
        last.warmupDone &&
        last.renderFrame > 0 &&
        last.canvasWidth > 0 &&
        last.canvasHeight > 0;
    } else {
      ok = last.readyState === 'complete' && last.lobbySeats >= 4;
    }
    if (ok && waitLoaderHidden) {
      ok =
        !last.loaderPresent ||
        ((last.loaderHiddenClass || last.loaderVisibility === 'hidden') && last.loaderOpacity <= 0.01);
    }
    if (ok && waitVirtualClock) {
      ok = last.virtualClockEnabled && last.virtualClockFrozen === true;
    }
    if (ok) {
      if (settleMs > 0) await sleep(settleMs);
      return { ...last, waitedMs: Date.now() - started };
    }
    await sleep(pollMs);
  }
  throw new Error(`[${label}] 应用就绪超时 (${timeoutMs}ms)，最后状态: ${JSON.stringify(last)}`);
}

/**
 * 挂接页面诊断监听 (控制台错误 / 未捕获异常 / 请求失败)。
 * @param {any} page
 */
export function attachPageDiagnostics(page) {
  const diag = { consoleErrors: [], pageErrors: [], requestFailures: [] };
  try {
    page.on('console', (msg) => {
      try {
        if (msg.type() === 'error') diag.consoleErrors.push(msg.text());
      } catch {
        /* ignore */
      }
    });
    page.on('pageerror', (err) => {
      diag.pageErrors.push(String(err && err.message ? err.message : err));
    });
    page.on('requestfailed', (req) => {
      try {
        const failure = req.failure();
        diag.requestFailures.push(`${req.method()} ${req.url()} — ${failure ? failure.errorText : 'failed'}`);
      } catch {
        /* ignore */
      }
    });
  } catch {
    /* 诊断监听失败不影响主流程 */
  }
  return diag;
}

/**
 * 视觉回归专用确定性注入 (在页面任何脚本运行前安装，仅测试 harness 生效，不改生产代码):
 *   - Math.random 替换为固定种子 PRNG (mulberry32): 程序化纹理/裂纹/布纹等随机数可复现;
 *   - new Date() 无参调用固定为本地 2026-01-01 12:00:00，Date.now() 仍走真实时钟
 *     (仅让战况记录等显示时间戳稳定，不影响倒计时/动画逻辑);
 *   - CSS 动画暂停在起始帧、过渡时长归零: 实时脉冲点/loader 淡出不随截图时刻漂移;
 *   - 虚拟单调时钟: performance.now() 仅在 rAF 回调时按固定步长(默认 1000/60 ms)推进，
 *     到目标虚拟时刻(默认 8000ms，约 480 帧)后冻结；rAF 回调时间戳同源。主循环
 *     elapsed/光效呼吸 updateFx(sin(t)) 等 3D 动画相位因此完全由帧步进决定，不随
 *     冷/热启动耗时或截图墙钟漂移；冻结后场景保持静止，便于稳定像素比较。
 *     （仅视觉采集注入；性能/移动端不注入，保留真实计时。）
 * @param {any} page
 * @param {{ seed?: number, freezeDisplayClock?: boolean, pauseCssAnimations?: boolean, virtualClock?: boolean, clockStepMs?: number, clockTargetMs?: number }} [opts]
 */
export async function installVisualDeterminism(page, opts = {}) {
  const seed = (opts.seed ?? 0x51554a55) >>> 0;
  const freezeDisplayClock = opts.freezeDisplayClock !== false;
  const pauseCssAnimations = opts.pauseCssAnimations !== false;
  const virtualClock = opts.virtualClock !== false;
  const clockStepMs = opts.clockStepMs ?? 1000 / 60;
  const clockTargetMs = opts.clockTargetMs ?? 8000;
  await page.evaluateOnNewDocument(
    (o) => {
      // 1) 固定种子伪随机数 (mulberry32)
      let state = o.seed >>> 0;
      Math.random = function () {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      // 2) 仅固定无参 new Date() 的显示时间；真实时钟 Date.now()/带参构造保持不变
      if (o.freezeDisplayClock) {
        const OriginalDate = Date;
        const fixedMs = new OriginalDate(2026, 0, 1, 12, 0, 0, 0).getTime();
        function FixedDate() {
          const args = Array.prototype.slice.call(arguments);
          if (!new.target) return new OriginalDate(fixedMs).toString();
          if (args.length === 0) return new OriginalDate(fixedMs);
          return new (Function.prototype.bind.apply(OriginalDate, [null].concat(args)))();
        }
        FixedDate.prototype = OriginalDate.prototype;
        FixedDate.now = OriginalDate.now.bind(OriginalDate);
        FixedDate.parse = OriginalDate.parse.bind(OriginalDate);
        FixedDate.UTC = OriginalDate.UTC.bind(OriginalDate);
        window.Date = FixedDate;
      }
      // 3) CSS 动画暂停于起始帧 + 过渡时长归零
      if (o.pauseCssAnimations) {
        const css =
          '*,*::before,*::after{animation-play-state:paused !important;animation-delay:-0.001s !important;' +
          'transition-duration:0s !important;transition-delay:0s !important;' +
          'caret-color:transparent !important;}';
        const add = () => {
          if (!document.documentElement) return false;
          const style = document.createElement('style');
          style.id = 'platform-gates-determinism';
          style.textContent = css;
          document.documentElement.appendChild(style);
          return true;
        };
        if (!add()) {
          try {
            const obs = new window.MutationObserver(() => {
              if (add()) obs.disconnect();
            });
            obs.observe(document, { childList: true, subtree: true });
          } catch {
            /* ignore */
          }
        }
      }
      // 4) 虚拟单调时钟 + 固定步长 rAF 时间戳 (到目标虚拟时刻后冻结)
      if (o.virtualClock) {
        let virtualNow = 0;
        let frozen = false;
        const realRAF = window.requestAnimationFrame.bind(window);
        try {
          Object.defineProperty(performance, 'now', {
            configurable: true,
            writable: true,
            value: () => virtualNow,
          });
        } catch {
          try {
            performance.now = () => virtualNow;
          } catch {
            /* ignore */
          }
        }
        window.requestAnimationFrame = function (cb) {
          return realRAF(function () {
            if (!frozen) {
              virtualNow = Math.min(o.clockTargetMs, virtualNow + o.clockStepMs);
              if (virtualNow >= o.clockTargetMs) frozen = true;
            }
            cb(virtualNow);
          });
        };
        const clockApi = { enabled: true, stepMs: o.clockStepMs, targetMs: o.clockTargetMs };
        Object.defineProperty(clockApi, 'now', { enumerable: true, get: () => virtualNow });
        Object.defineProperty(clockApi, 'frozen', { enumerable: true, get: () => frozen });
        window.__platformGatesVirtualClock = clockApi;
      }
    },
    { seed, freezeDisplayClock, pauseCssAnimations, virtualClock, clockStepMs, clockTargetMs }
  );
  return {
    enabled: true,
    randomSeed: seed,
    freezeDisplayClock,
    pauseCssAnimations,
    virtualClock: { enabled: virtualClock, stepMs: clockStepMs, targetMs: clockTargetMs },
  };
}

/**
 * 当前模块是否作为 CLI 主脚本直接运行 (被 import 时不执行 main)。
 * @param {string} metaUrl import.meta.url
 */
export function isDirectRun(metaUrl) {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(fs.realpathSync(entry)).href === metaUrl;
  } catch {
    try {
      return pathToFileURL(path.resolve(entry)).href === metaUrl;
    } catch {
      return false;
    }
  }
}

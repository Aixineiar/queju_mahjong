#!/usr/bin/env node
// ============================================================
// scripts/e2e/visual-regression.ts — 像素级视觉回归门禁 (PERF-01 / PERF-07)
// ------------------------------------------------------------
// 用法:
//   PORT=18081 node scripts/e2e/visual-regression.ts [--update-baseline]
//   npm run test:visual -- [--update-baseline]
//   默认端口: TEST_PORT || PORT || 18081；场景: 大厅 + game.html 四个座位。
//
// 方法 (不再比较文件大小):
//   - waitUntil:'load' + 显式应用就绪 (场景 renderer 已渲染 / 大厅座位已渲染，
//     loader 淡出完成) + settle 等待画面稳定; 游戏页自动附加 dbg=1 读取 __sceneRefs;
//   - 默认硬件 GPU 启动 (PERF_SOFTWARE=1 才用 SwiftShader 对照)，记录实际 GPU 渲染器;
//   - 用内置 node:zlib PNG 解码逐像素比较: 单通道容差 pixelThreshold、差异像素占比
//     maxDiffRatio、8×8 分块 SSIM 下限 minSsim 任一不满足即失败; 尺寸不一致直接失败;
//   - 失败场景输出红标差异图 + HTML 报告 + JSON 结果，产物默认只写
//     <项目>/test-results/platform-gates/visual/** 与 visual-baseline/**，不写仓库根。
//
// 基线策略:
//   - 默认门禁模式: 每个场景都必须已有基线 PNG；缺任一基线 → 立即失败 exit 2，
//     不自动创建基线、不冒充通过;
//   - 显式 --update-baseline (或 VISUAL_UPDATE_BASELINE=1): 重新采集并写入基线 +
//     baseline-meta.json；结果标记 verdict=baseline-updated / gate.evaluated=false，
//     不构成本次门禁通过 (exit 0 仅表示基线已按要求更新)。
//
// 环境变量:
//   VISUAL_BASELINE_DIR (默认 <项目>/test-results/platform-gates/visual-baseline)
//   VISUAL_OUT_DIR      (默认 <项目>/test-results/platform-gates/visual)
//   VISUAL_UPDATE_BASELINE=1 / VISUAL_PIXEL_THRESHOLD=8 / VISUAL_MAX_DIFF_PCT=0.1
//   VISUAL_MIN_SSIM=0.995 / VISUAL_SETTLE_MS / VISUAL_NAV_TIMEOUT_MS=60000 / VISUAL_READY_TIMEOUT_MS=90000
//   PERF_SOFTWARE=1 显式软件渲染对照；REQUIRE_CHROME=1 严格 (默认即严格)；
//   REQUIRE_CHROME=0 或 ALLOW_MISSING_BROWSER=1 才允许本地跳过 (打印未运行, 不构成通过)
//
// 退出码: 0 = 全部场景像素/SSIM 通过，或显式基线更新成功 (不构成通过);
//         1 = 任一场景像素差异超阈值或采集失败; 2 = 缺基线/配置/浏览器不可用
//
// 负向自测入口: scripts/gates/platform-gates-browser-selftest.ts 通过导出的
// runVisualRegression({ injectOverlay }) 在真实页面注入可见 DOM 覆盖层，
// 经真实截图/解码/像素比较链路断言门禁失败；CLI 不提供该注入开关。
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_ARTIFACT_ROOT,
  DEFAULT_NAV_TIMEOUT_MS,
  DEFAULT_READY_TIMEOUT_MS,
  attachPageDiagnostics,
  ensureDbgParam,
  envNumber,
  installVisualDeterminism,
  isDirectRun,
  launchGateBrowser,
  readGpuInfo,
  resolveArtifactPath,
  softwareGlRequested,
  strictBrowserRequired,
  waitForAppReady,
} from '../gates/platform-gates-common.mjs';
import { requireChromeOrSkip } from '../lib/chrome-launcher.mjs';
import {
  DEFAULT_VISUAL_THRESHOLDS,
  compareRgba,
  decodePng,
  encodePng,
  makeDiffImage,
  normalizeVisualThresholds,
} from '../gates/platform-gates-image.ts';
import type { ImageComparison, VisualThresholds } from '../gates/platform-gates-image.ts';

export const VISUAL_RESULT_FILENAME = 'visual-result.json';
export const VIEWPORT = { width: 1280, height: 800 };
export const DEFAULT_PORT = '18081';

export interface VisualScenario {
  name: string;
  url: string;
  kind: 'lobby' | 'game';
  settleMs: number;
}

export function defaultVisualScenarios(port: string | number = DEFAULT_PORT): VisualScenario[] {
  const base = `http://localhost:${port}`;
  return [
    { name: 'lobby', url: `${base}/`, kind: 'lobby', settleMs: 500 },
    {
      name: 'game-seat0',
      url: ensureDbgParam(`${base}/game.html?seat=0&name=VisualTest`),
      kind: 'game',
      settleMs: 1200,
    },
    {
      name: 'game-seat1',
      url: ensureDbgParam(`${base}/game.html?seat=1&name=VisualTest`),
      kind: 'game',
      settleMs: 1200,
    },
    {
      name: 'game-seat2',
      url: ensureDbgParam(`${base}/game.html?seat=2&name=VisualTest`),
      kind: 'game',
      settleMs: 1200,
    },
    {
      name: 'game-seat3',
      url: ensureDbgParam(`${base}/game.html?seat=3&name=VisualTest`),
      kind: 'game',
      settleMs: 1200,
    },
  ];
}

export interface VisualRunOptions {
  port?: string | number;
  chromePath?: string;
  baselineDir?: string;
  outDir?: string;
  updateBaseline?: boolean;
  thresholds?: Partial<VisualThresholds>;
  software?: boolean;
  settleMs?: number;
  scenarios?: VisualScenario[];
  /** 仅负向自测使用: 在指定场景截图前向页面注入不透明 DOM 覆盖层，造成真实像素变化 */
  injectOverlay?: { scenario: string; width?: number; height?: number; left?: number; top?: number; color?: string };
  /** 视觉确定性注入（默认开启）：固定随机种子/显示时钟/暂停 CSS 动画；false 可关闭 */
  determinism?:
    | {
        seed?: number;
        freezeDisplayClock?: boolean;
        pauseCssAnimations?: boolean;
        virtualClock?: boolean;
        clockStepMs?: number;
        clockTargetMs?: number;
      }
    | false;
  navTimeoutMs?: number;
  readyTimeoutMs?: number;
  logSink?: (line: string) => void;
  silent?: boolean;
}

export interface VisualRow {
  scenario: string;
  url: string;
  status: 'pass' | 'fail' | 'error' | 'baseline-updated';
  reasons: string[];
  comparable?: boolean;
  metrics?: Omit<ImageComparison, 'thresholds' | 'passed' | 'reasons'> | null;
  baselinePath?: string;
  currentPath?: string;
  diffPath?: string;
  error?: string;
  capturedAt?: string;
  settleMs?: number;
  readyWaitMs?: number;
  loadMs?: number;
  diagnostics?: { consoleErrors: string[]; pageErrors: string[]; requestFailures: string[] };
}

export interface VisualRunOutcome {
  exitCode: number;
  verdict: 'pass' | 'fail' | 'missing-baseline' | 'baseline-updated';
  result: Record<string, any>;
  resultFile: string;
  logs: string[];
}

export interface VisualCliConfig extends VisualRunOptions {
  port: string;
  updateBaseline: boolean;
  baselineDir: string;
  outDir: string;
  thresholds: VisualThresholds;
  scenarios: VisualScenario[];
  navTimeoutMs: number;
  readyTimeoutMs: number;
  settleMs?: number;
}

function writeJsonFile(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function roundTo(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function escapeHtml(value: unknown): string {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function relHref(fromDir: string, toFile: string): string {
  return path.relative(fromDir, toFile).split(path.sep).join('/');
}

/** 返回缺少基线 PNG 的场景名列表 */
export function missingVisualBaselines(scenarios: VisualScenario[], baselineDir: string): string[] {
  return scenarios.filter((s) => !fs.existsSync(path.join(baselineDir, `baseline-${s.name}.png`))).map((s) => s.name);
}

/** 解析 CLI 参数与环境变量 */
export function resolveVisualCli(argv: string[] = [], env: NodeJS.ProcessEnv = process.env): VisualCliConfig {
  let updateBaseline = env.VISUAL_UPDATE_BASELINE === '1';
  for (const arg of argv) {
    if (arg === '--update-baseline') updateBaseline = true;
    else if (arg === '--help' || arg === '-h') {
      throw new Error('用法: PORT=18081 node scripts/e2e/visual-regression.ts [--update-baseline]');
    } else
      throw new Error(`未知参数: ${arg} (用法: PORT=18081 node scripts/e2e/visual-regression.ts [--update-baseline])`);
  }
  const port = String(env.TEST_PORT || env.PORT || DEFAULT_PORT);
  const pixelThreshold = envNumber(
    env.VISUAL_PIXEL_THRESHOLD,
    DEFAULT_VISUAL_THRESHOLDS.pixelThreshold,
    'VISUAL_PIXEL_THRESHOLD'
  );
  const maxDiffPct = envNumber(
    env.VISUAL_MAX_DIFF_PCT,
    DEFAULT_VISUAL_THRESHOLDS.maxDiffRatio * 100,
    'VISUAL_MAX_DIFF_PCT'
  );
  const minSsim = envNumber(env.VISUAL_MIN_SSIM, DEFAULT_VISUAL_THRESHOLDS.minSsim, 'VISUAL_MIN_SSIM');
  if (!(maxDiffPct >= 0 && maxDiffPct <= 100))
    throw new Error(`VISUAL_MAX_DIFF_PCT 必须在 0-100 (%)，实际 ${env.VISUAL_MAX_DIFF_PCT}`);
  const thresholds = normalizeVisualThresholds({ pixelThreshold, maxDiffRatio: maxDiffPct / 100, minSsim });
  const navTimeoutMs = envNumber(env.VISUAL_NAV_TIMEOUT_MS, DEFAULT_NAV_TIMEOUT_MS, 'VISUAL_NAV_TIMEOUT_MS');
  const readyTimeoutMs = envNumber(env.VISUAL_READY_TIMEOUT_MS, DEFAULT_READY_TIMEOUT_MS, 'VISUAL_READY_TIMEOUT_MS');
  if (!(navTimeoutMs > 0) || !(readyTimeoutMs > 0))
    throw new Error('VISUAL_NAV_TIMEOUT_MS / VISUAL_READY_TIMEOUT_MS 必须为正数');
  let settleMs: number | undefined;
  if (env.VISUAL_SETTLE_MS !== undefined && env.VISUAL_SETTLE_MS !== '') {
    settleMs = envNumber(env.VISUAL_SETTLE_MS, 0, 'VISUAL_SETTLE_MS');
    if (!(settleMs >= 0)) throw new Error('VISUAL_SETTLE_MS 必须为非负数');
  }
  return {
    port,
    updateBaseline,
    baselineDir: resolveArtifactPath('test-results/platform-gates/visual-baseline', env.VISUAL_BASELINE_DIR),
    outDir: resolveArtifactPath('test-results/platform-gates/visual', env.VISUAL_OUT_DIR),
    thresholds,
    scenarios: defaultVisualScenarios(port),
    navTimeoutMs,
    readyTimeoutMs,
    settleMs,
    software: softwareGlRequested(env),
  };
}

/** 注入自测用 DOM 覆盖层 (真实改变截图像素) */
async function injectSelfTestOverlay(
  page: any,
  overlay: NonNullable<VisualRunOptions['injectOverlay']>
): Promise<void> {
  const width = overlay.width ?? 200;
  const height = overlay.height ?? 160;
  const left = overlay.left ?? 48;
  const top = overlay.top ?? 96;
  const color = overlay.color ?? '#ff2bd6';
  await page.evaluate(
    (o: { width: number; height: number; left: number; top: number; color: string }) => {
      const el = document.createElement('div');
      el.id = 'platform-gates-selftest-overlay';
      el.setAttribute('data-selftest', 'pixel-change');
      el.textContent = 'PIXEL CHANGE SELFTEST';
      el.style.cssText = [
        'position:fixed',
        `left:${o.left}px`,
        `top:${o.top}px`,
        `width:${o.width}px`,
        `height:${o.height}px`,
        `background:${o.color}`,
        'color:#000',
        'font:bold 18px sans-serif',
        'display:flex',
        'align-items:flex-start',
        'justify-content:flex-start',
        'z-index:2147483647',
        'pointer-events:none',
      ].join(';');
      document.body.appendChild(el);
    },
    { width, height, left, top, color }
  );
  await new Promise((resolve) => setTimeout(resolve, 150));
}

/** 运行视觉回归采集/比较/门禁。导出供 CLI 与 browser-selftest 使用 */
export async function runVisualRegression(options: VisualRunOptions = {}): Promise<VisualRunOutcome> {
  const logs: string[] = [];
  const log = (line = '') => {
    logs.push(line);
    if (options.logSink) options.logSink(line);
    else if (!options.silent) console.log(line);
  };
  const port = String(options.port ?? DEFAULT_PORT);
  const scenarios = options.scenarios ?? defaultVisualScenarios(port);
  const baselineDir = path.resolve(options.baselineDir || path.join(DEFAULT_ARTIFACT_ROOT, 'visual-baseline'));
  const outDir = path.resolve(options.outDir || path.join(DEFAULT_ARTIFACT_ROOT, 'visual'));
  const updateBaseline = !!options.updateBaseline;
  const thresholds = normalizeVisualThresholds(options.thresholds);
  const navTimeoutMs = options.navTimeoutMs ?? DEFAULT_NAV_TIMEOUT_MS;
  const readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const software = !!options.software;
  const resultFile = path.join(outDir, VISUAL_RESULT_FILENAME);

  // 基线策略: 默认门禁模式缺任一基线 → 立即失败，不自动生成基线
  const missing = updateBaseline ? [] : missingVisualBaselines(scenarios, baselineDir);
  if (missing.length > 0) {
    const result = {
      schemaVersion: 2,
      createdAt: new Date().toISOString(),
      verdict: 'missing-baseline',
      passed: false,
      reasons: ['baseline-missing'],
      gate: { evaluated: false, passed: false, reasons: ['baseline-missing'] },
      baselineDir,
      outDir,
      thresholds,
      missingBaselines: missing,
      rows: scenarios.map((s) => ({
        scenario: s.name,
        url: s.url,
        status: missing.includes(s.name) ? 'missing-baseline' : 'not-run',
        reasons: missing.includes(s.name) ? ['baseline-missing'] : ['not-run-due-to-missing-baseline'],
      })),
    };
    writeJsonFile(resultFile, result);
    log(`[visual-regression] ✗ 未通过：缺少基线截图 (${missing.join(', ')})`);
    log(`[visual-regression] 基线目录: ${baselineDir}`);
    log('[visual-regression] 未执行任何像素比较，本次不计为通过 (exit 2)。');
    log('[visual-regression] 如需首次建立基线，请显式运行: node scripts/e2e/visual-regression.ts --update-baseline');
    log(`[visual-regression] 结果已写入 ${resultFile}`);
    return { exitCode: 2, verdict: 'missing-baseline', result, resultFile, logs };
  }

  const chromePath = String(options.chromePath || '');
  if (!chromePath) throw new Error('runVisualRegression 需要 chromePath (由 CLI/chrome 探测或自测提供)');
  const puppeteer = (await import('puppeteer')).default;
  let browser: any;
  try {
    browser = await launchGateBrowser(puppeteer, chromePath, { software });
  } catch (err: any) {
    throw new Error(`浏览器启动失败: ${err && err.message ? err.message : err}`);
  }

  const currentDir = path.join(outDir, 'current');
  const diffDir = path.join(outDir, 'diff');
  fs.mkdirSync(currentDir, { recursive: true });
  fs.mkdirSync(diffDir, { recursive: true });
  fs.mkdirSync(baselineDir, { recursive: true });

  const rows: VisualRow[] = [];
  let gpu: any = null;
  let browserVersion = '';
  let userAgent = '';
  let determinismInfo: any = null;
  const startedAt = Date.now();
  try {
    log(`[visual-regression] 浏览器 ${await browser.version()} | 场景数 ${scenarios.length} | 基线目录 ${baselineDir}`);
    for (const scenario of scenarios) {
      const page = await browser.newPage();
      const diag = attachPageDiagnostics(page);
      const row: VisualRow = {
        scenario: scenario.name,
        url: scenario.url,
        status: 'error',
        reasons: [],
        diagnostics: diag,
      };
      try {
        if (options.determinism !== false) {
          determinismInfo = await installVisualDeterminism(
            page,
            typeof options.determinism === 'object' && options.determinism ? options.determinism : {}
          );
        }
        await page.setViewport({ ...VIEWPORT, deviceScaleFactor: 1 });
        const t0 = Date.now();
        await page.goto(scenario.url, { waitUntil: 'load', timeout: navTimeoutMs });
        row.loadMs = Date.now() - t0;
        const ready = await waitForAppReady(page, {
          requireScene: scenario.kind === 'game',
          waitLoaderHidden: scenario.kind === 'game',
          waitVirtualClock: !!(
            scenario.kind === 'game' &&
            determinismInfo &&
            determinismInfo.virtualClock &&
            determinismInfo.virtualClock.enabled
          ),
          timeoutMs: readyTimeoutMs,
          label: `visual-regression:${scenario.name}`,
        });
        row.readyWaitMs = ready.waitedMs;
        const settleMs = options.settleMs !== undefined ? options.settleMs : scenario.settleMs;
        row.settleMs = settleMs;
        if (settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs));
        if (!gpu) {
          gpu = { ...(await readGpuInfo(page)), softwareOptIn: software };
          browserVersion = await browser.version();
          userAgent = await browser.userAgent();
          log(`[visual-regression] GPU[${gpu.rendererClass}] ${gpu.renderer} (source=${gpu.source})`);
        }
        if (options.injectOverlay && options.injectOverlay.scenario === scenario.name) {
          await injectSelfTestOverlay(page, options.injectOverlay);
          log(`[visual-regression] 负向自测: 已在场景 ${scenario.name} 注入可见 DOM 覆盖层 (真实改变截图像素)`);
        }
        const currentPath = path.join(currentDir, `${scenario.name}.png`);
        await page.screenshot({ path: currentPath, type: 'png' });
        row.currentPath = currentPath;
        row.capturedAt = new Date().toISOString();
        const baselinePath = path.join(baselineDir, `baseline-${scenario.name}.png`);
        row.baselinePath = baselinePath;

        if (updateBaseline) {
          fs.copyFileSync(currentPath, baselinePath);
          row.status = 'baseline-updated';
          log(`  [baseline] ${scenario.name}: 已写入基线 ${baselinePath}`);
        } else {
          const baselineImg = decodePng(fs.readFileSync(baselinePath));
          const currentImg = decodePng(fs.readFileSync(currentPath));
          const cmp = compareRgba(baselineImg, currentImg, thresholds);
          const { thresholds: _th, passed: _passed, reasons: _reasons, ...metricFields } = cmp;
          row.comparable = cmp.comparable;
          row.metrics = metricFields;
          row.reasons = cmp.reasons;
          if (cmp.passed) {
            row.status = 'pass';
            log(
              `  ✓ ${scenario.name}: 像素差异 ${cmp.pixelDiffPct.toFixed(4)}% (${cmp.differingPixels}/${cmp.totalPixels} px), SSIM ${cmp.ssim.toFixed(5)}, MAE ${cmp.meanAbsError.toFixed(3)}`
            );
          } else {
            row.status = 'fail';
            let diffNote = '';
            const diffImg = makeDiffImage(baselineImg, currentImg, thresholds.pixelThreshold);
            if (diffImg) {
              const diffPath = path.join(diffDir, `${scenario.name}.diff.png`);
              fs.writeFileSync(diffPath, encodePng(diffImg));
              row.diffPath = diffPath;
              diffNote = `, 差异图 ${diffPath}`;
            }
            log(
              `  ✗ ${scenario.name}: 像素差异 ${cmp.pixelDiffPct.toFixed(4)}% (${cmp.differingPixels}/${cmp.totalPixels} px, 阈值 ${(thresholds.maxDiffRatio * 100).toFixed(3)}%), SSIM ${cmp.ssim.toFixed(5)} (下限 ${thresholds.minSsim}), 原因 [${cmp.reasons.join(', ')}]${diffNote}`
            );
          }
        }
      } catch (err: any) {
        row.status = 'error';
        row.error = String(err && err.message ? err.message : err);
        row.reasons = ['scenario-error'];
        log(`  ✗ ${scenario.name}: 采集/比较异常 — ${row.error}`);
      } finally {
        try {
          await page.close();
        } catch {
          /* ignore */
        }
      }
      rows.push(row);
    }
  } finally {
    try {
      await browser.close();
    } catch {
      /* ignore */
    }
  }

  const elapsedMs = Date.now() - startedAt;
  let baselineMeta: any = null;
  try {
    const metaPath = path.join(baselineDir, 'baseline-meta.json');
    if (fs.existsSync(metaPath)) baselineMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    baselineMeta = null;
  }
  if (!gpu)
    gpu = {
      vendor: '',
      renderer: '',
      rendererClass: 'unknown',
      webglVersion: 0,
      source: 'none',
      softwareOptIn: software,
    };

  let exitCode: number;
  let verdict: VisualRunOutcome['verdict'];
  let passed: boolean | null;
  let reasons: string[] = [];
  if (updateBaseline) {
    const errors = rows.filter((r) => r.status === 'error');
    if (errors.length > 0) {
      verdict = 'fail';
      exitCode = 1;
      passed = false;
      reasons = ['baseline-update-incomplete'];
    } else {
      verdict = 'baseline-updated';
      exitCode = 0;
      passed = null;
      reasons = [];
      const meta = {
        schemaVersion: 2,
        createdAt: new Date().toISOString(),
        viewport: VIEWPORT,
        determinism: determinismInfo,
        scenarios: scenarios.map((s) => s.name),
        thresholds,
        gpu,
        browser: { version: browserVersion, userAgent },
      };
      writeJsonFile(path.join(baselineDir, 'baseline-meta.json'), meta);
      baselineMeta = meta;
    }
  } else {
    const failed = rows.filter((r) => r.status !== 'pass');
    passed = failed.length === 0;
    verdict = passed ? 'pass' : 'fail';
    exitCode = passed ? 0 : 1;
    if (!passed) {
      reasons = [...new Set(failed.flatMap((r) => (r.reasons.length ? r.reasons : [r.status])))];
    }
  }

  const summary = {
    total: rows.length,
    passed: rows.filter((r) => r.status === 'pass').length,
    failed: rows.filter((r) => r.status === 'fail').length,
    errors: rows.filter((r) => r.status === 'error').length,
    'baseline-updated': rows.filter((r) => r.status === 'baseline-updated').length,
  };
  const rendererDrift = !!(
    !updateBaseline &&
    baselineMeta &&
    baselineMeta.gpu &&
    baselineMeta.gpu.renderer &&
    gpu.renderer &&
    baselineMeta.gpu.renderer !== gpu.renderer
  );
  const result: Record<string, any> = {
    schemaVersion: 2,
    createdAt: new Date().toISOString(),
    verdict,
    passed,
    reasons,
    gate: { evaluated: !updateBaseline, passed, reasons },
    port,
    viewport: VIEWPORT,
    determinism: determinismInfo,
    baselineDir,
    outDir,
    thresholds,
    gpu,
    baselineGpu: baselineMeta && baselineMeta.gpu ? baselineMeta.gpu : null,
    rendererDrift,
    browser: { version: browserVersion, userAgent },
    elapsedMs,
    summary,
    rows,
  };
  writeJsonFile(resultFile, result);
  if (!updateBaseline) {
    generateHtmlReport(rows, { outDir, thresholds, gpu, verdict, updateBaseline, baselineMeta });
    log(`[visual-regression] 报告: ${path.join(outDir, 'report.html')}`);
  }
  log(
    `[visual-regression] 汇总: 通过 ${summary.passed}, 失败 ${summary.failed}, 异常 ${summary.errors}, 基线更新 ${summary['baseline-updated']} (耗时 ${roundTo(elapsedMs / 1000, 1)}s)`
  );
  if (updateBaseline) {
    if (verdict === 'baseline-updated') {
      log('[visual-regression] 基线已更新 (baseline-updated)。本次仅建立/更新基线，未执行回归比较，不构成门禁通过。');
      log('[visual-regression] 请不带 --update-baseline 再次运行以执行真实像素比较门禁。');
    } else {
      log('[visual-regression] ✗ 基线更新未完成：存在采集异常场景，门禁/基线均不可用。');
    }
  } else if (passed) {
    log('[visual-regression] ✓ 门禁通过');
  } else {
    log(`[visual-regression] ✗ 门禁失败: ${reasons.join(', ')}`);
  }
  log(`[visual-regression] 结果已写入 ${resultFile}`);
  return { exitCode, verdict, result, resultFile, logs };
}

function generateHtmlReport(
  rows: VisualRow[],
  info: {
    outDir: string;
    thresholds: VisualThresholds;
    gpu: any;
    verdict: string;
    updateBaseline: boolean;
    baselineMeta: any;
  }
): void {
  const { outDir, thresholds } = info;
  const style = [
    'body{font-family:system-ui,sans-serif;margin:20px;background:#f5f5f5;color:#222}',
    'h1{color:#333;font-size:22px}',
    '.scenario{background:#fff;padding:14px;margin:12px 0;border-radius:8px;box-shadow:0 1px 4px rgba(0,0,0,.12)}',
    '.pass{color:#1b7f3b;font-weight:700}.fail{color:#c62828;font-weight:700}.error{color:#b26a00;font-weight:700}.baseline-updated{color:#1565c0;font-weight:700}',
    '.imgs{display:flex;flex-wrap:wrap;gap:12px;margin-top:8px}.imgs figure{margin:0}.imgs img{max-width:380px;border:1px solid #ddd;display:block}',
    'figcaption{font-size:12px;color:#555;margin-top:3px}code{background:#eee;padding:1px 4px;border-radius:3px}',
  ].join('');
  const cards = rows
    .map((r) => {
      const parts: string[] = [];
      parts.push(`<div class="scenario">`);
      parts.push(
        `<h3>${escapeHtml(r.scenario)} — <span class="${escapeHtml(r.status)}">${escapeHtml(String(r.status).toUpperCase())}</span></h3>`
      );
      parts.push(`<p>URL: <code>${escapeHtml(r.url)}</code>${r.error ? ` · 异常: ${escapeHtml(r.error)}` : ''}</p>`);
      if (r.metrics) {
        const m = r.metrics;
        parts.push(
          `<p>像素差异: <b>${m.pixelDiffPct.toFixed(4)}%</b> (${m.differingPixels}/${m.totalPixels} px, 阈值 ${(thresholds.maxDiffRatio * 100).toFixed(3)}%) · SSIM: <b>${m.ssim.toFixed(5)}</b> (下限 ${thresholds.minSsim}) · worstBlockSSIM: ${m.worstBlockSsim.toFixed(5)} · MAE: ${m.meanAbsError.toFixed(3)} · 最大通道差: ${m.maxChannelDelta} · 尺寸: ${m.width}×${m.height}</p>`
        );
      }
      if (r.reasons.length) parts.push(`<p>原因: <code>${escapeHtml(r.reasons.join(', '))}</code></p>`);
      parts.push('<div class="imgs">');
      if (r.baselinePath && fs.existsSync(r.baselinePath)) {
        parts.push(
          `<figure><img src="${escapeHtml(relHref(outDir, r.baselinePath))}" alt="baseline ${escapeHtml(r.scenario)}"><figcaption>基线</figcaption></figure>`
        );
      }
      if (r.currentPath && fs.existsSync(r.currentPath)) {
        parts.push(
          `<figure><img src="${escapeHtml(relHref(outDir, r.currentPath))}" alt="current ${escapeHtml(r.scenario)}"><figcaption>当前</figcaption></figure>`
        );
      }
      if (r.diffPath && fs.existsSync(r.diffPath)) {
        parts.push(
          `<figure><img src="${escapeHtml(relHref(outDir, r.diffPath))}" alt="diff ${escapeHtml(r.scenario)}"><figcaption>差异红标</figcaption></figure>`
        );
      }
      parts.push('</div></div>');
      return parts.join('');
    })
    .join('\n');
  const generatedAt = new Date().toISOString();
  const html = [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="UTF-8">',
    '<title>视觉回归测试报告 (像素/SSIM 门禁)</title>',
    `<style>${style}</style>`,
    '</head>',
    '<body>',
    '<h1>视觉回归测试报告 — 像素逐点比较 + 分块 SSIM</h1>',
    `<p>生成时间: ${escapeHtml(generatedAt)} · 结论: <span class="${escapeHtml(info.verdict)}">${escapeHtml(info.verdict.toUpperCase())}</span></p>`,
    `<p>阈值: 单通道容差 ${thresholds.pixelThreshold}/255 · 差异像素占比上限 ${(thresholds.maxDiffRatio * 100).toFixed(3)}% · SSIM 下限 ${thresholds.minSsim}</p>`,
    `<p>GPU: ${escapeHtml(info.gpu ? info.gpu.renderer : '')} [${escapeHtml(info.gpu ? info.gpu.rendererClass : '')}]</p>`,
    cards,
    '</body>',
    '</html>',
  ].join('\n');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'report.html'), html, 'utf8');
}

async function main(): Promise<void> {
  let config: VisualCliConfig;
  try {
    config = resolveVisualCli(process.argv.slice(2));
  } catch (err: any) {
    console.error(`[visual-regression] 配置错误: ${err && err.message ? err.message : err}`);
    process.exitCode = 2;
    return;
  }
  let chromePath = '';
  const missing = config.updateBaseline ? [] : missingVisualBaselines(config.scenarios, config.baselineDir);
  if (missing.length === 0) {
    chromePath = await requireChromeOrSkip({ requireChrome: strictBrowserRequired() });
  }
  const outcome = await runVisualRegression({ ...config, chromePath });
  process.exitCode = outcome.exitCode;
}

if (isDirectRun(import.meta.url)) {
  main().catch((err: any) => {
    console.error('[visual-regression] 致命错误:', err && err.message ? err.message : err);
    process.exitCode = 2;
  });
}

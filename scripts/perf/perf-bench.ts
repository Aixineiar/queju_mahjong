#!/usr/bin/env node
/**
 * scripts/perf/perf-bench.ts — 真实帧间隔性能采样与可失败门禁 (PERF-01 / PERF-07)
 * ------------------------------------------------------------
 * 用法:
 *   node scripts/perf/perf-bench.ts [url] [frames] [--update-baseline]
 *   npm run test:perf -- [url] [frames] [--update-baseline]
 * 默认: http://localhost:8080/game.html?seat=0&name=PerfTest 1000 帧
 *
 * 测量方法:
 *   - waitUntil:'load' + 显式应用就绪 (场景 renderer/camera 已建且已渲染)，
 *     不再依赖 networkidle2 (持续 WebSocket 下不可靠);
 *   - 默认硬件 GPU (不强制 SwiftShader)；记录真实 UNMASKED_RENDERER_WEBGL;
 *   - 在页面内用专用 rAF 探针采样真实呈现帧间隔 ts[i]-ts[i-1]，
 *     预热 warmupFrames 帧后固定收集 frames 个样本；FPS=样本数/采样时长；
 *     不再用固定墙钟 setTimeout 冒充等待、不混入其它 rAF 订阅者的同帧回调;
 *   - 产物只写受控目录 (默认 test-results/platform-gates/**)，不写仓库根或 cwd。
 *
 * 门禁 (默认阈值可用环境变量覆盖):
 *   - 采样完整: frames 个样本全部收齐;
 *   - 硬件 GPU: rendererClass 必须为 hardware (SwiftShader/llvmpipe/WARP 等软件渲染失败);
 *   - 绝对阈值: 平均 FPS >= PERF_FPS_MIN (默认 50)，P95 帧间隔 <= PERF_P95_MAX_MS (默认 50ms);
 *   - 基线对比: 基线必须存在且场景键(pathname+query)与请求帧数一致；典型 FPS (1000/P50)
 *     回退超过 PERF_BASELINE_FPS_TOL_PCT (默认 20%) 或 P90 超过 max(基线*(1+容差%), 基线+下限ms)
 *     (默认 20% / 5ms) 即失败；比基线更快不会失败;
 *   - 稳健性: P99/max 对单次外部调度抖动极其敏感，仅记录作诊断，不作为门禁条件；
 *     每帧持续卡顿会同时抬高 P50/P90/P95 并压低平均 FPS，必然触发全部相关检查。
 *
 * 基线策略:
 *   - 默认门禁模式: 缺少基线 → 立即失败 exit 2，不自动创建基线，不执行回归比较;
 *   - 显式 --update-baseline (或 PERF_UPDATE_BASELINE=1): 仅采集并写入基线 (exit 0，
 *     产物标记 verdict=baseline-updated / gate.evaluated=false，不构成本次门禁通过);
 *   - 基线默认路径 PERF_BASELINE，默认 <项目>/test-results/platform-gates/perf-baseline.json
 *     (机器/GPU 相关，不入库；跨 GPU 或软件渲染不得复用).
 *
 * 环境变量:
 *   PERF_BASELINE / PERF_OUT_DIR / PERF_UPDATE_BASELINE
 *   PERF_FPS_MIN / PERF_P95_MAX_MS / PERF_BASELINE_FPS_TOL_PCT / PERF_BASELINE_P90_TOL_PCT / PERF_BASELINE_P90_FLOOR_MS
 *   PERF_WARMUP_FRAMES (默认 30) / PERF_NAV_TIMEOUT_MS (默认 60000) / PERF_READY_TIMEOUT_MS (默认 90000)
 *   PERF_SAMPLE_TIMEOUT_MS (默认 max(30000, frames*300))
 *   PERF_SOFTWARE=1 显式软件渲染对照 (仍不能通过硬件 GPU 门禁，仅用于记录对照数据)
 *   REQUIRE_CHROME=1 严格 (默认即严格)；REQUIRE_CHROME=0 或 ALLOW_MISSING_BROWSER=1 才允许本地跳过
 *
 * 退出码: 0 = 门禁通过，或显式基线更新成功（不构成通过）; 1 = 门禁失败; 2 = 缺基线/配置错误/浏览器不可用
 *
 * 负向自测入口: scripts/gates/platform-gates-browser-selftest.ts 通过导出的 runPerfBench({ jankMs })
 * 在真实页面注入主线程忙等卡顿并断言门禁失败；CLI 本身不提供任何注入/放宽开关。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_ARTIFACT_ROOT,
  DEFAULT_NAV_TIMEOUT_MS,
  DEFAULT_READY_TIMEOUT_MS,
  attachPageDiagnostics,
  ensureDbgParam,
  envNumber,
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
  DEFAULT_PERF_THRESHOLDS,
  computeFrameStats,
  evaluatePerfGate,
  normalizePerfThresholds,
} from '../gates/platform-gates-metrics.ts';
import type {
  FrameStats,
  PerfBaselineView,
  PerfMeasurementView,
  PerfThresholds,
} from '../gates/platform-gates-metrics.ts';

export const DEFAULT_PERF_URL = 'http://localhost:8080/game.html?seat=0&name=PerfTest';
export const PERF_RESULT_FILENAME = 'perf-result.json';

export interface PerfRunOptions {
  url?: string;
  frames?: number;
  warmupFrames?: number;
  /** 由调用方解析的浏览器路径；缺基线提前失败时可为空字符串 */
  chromePath?: string;
  software?: boolean;
  /** 仅负向自测使用: 每帧在页面主线程真实忙等 jankMs 毫秒 */
  jankMs?: number;
  baselineFile?: string;
  outDir?: string;
  updateBaseline?: boolean;
  thresholds?: Partial<PerfThresholds>;
  navTimeoutMs?: number;
  readyTimeoutMs?: number;
  sampleTimeoutMs?: number;
  logSink?: (line: string) => void;
  silent?: boolean;
}

export interface PerfRunOutcome {
  exitCode: number;
  verdict: 'pass' | 'fail' | 'missing-baseline' | 'baseline-updated';
  result: Record<string, any> | null;
  resultFile: string | null;
  baselineFile: string;
  logs: string[];
}

function roundTo(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function writeJsonFile(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function readBaselineFile(file: string): PerfBaselineView {
  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err: any) {
    throw new Error(`基线文件 ${file} 无法解析为 JSON: ${err && err.message ? err.message : err}`);
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Number.isFinite(Number(parsed.fps)) ||
    !parsed.frameTime ||
    !Number.isFinite(Number(parsed.frameTime.p50)) ||
    Number(parsed.frameTime.p50) <= 0 ||
    !Number.isFinite(Number(parsed.frameTime.p90)) ||
    !Number.isFinite(Number(parsed.frameTime.p95))
  ) {
    throw new Error(`基线文件 ${file} 结构非法 (需要 url/framesRequested/fps/frameTime.p50/p90/p95)`);
  }
  return parsed as PerfBaselineView;
}

export interface PerfCliConfig {
  url: string;
  frames: number;
  updateBaseline: boolean;
  baselineFile: string;
  outDir: string;
  thresholds: PerfThresholds;
  warmupFrames: number;
  navTimeoutMs: number;
  readyTimeoutMs: number;
  sampleTimeoutMs: number;
  software: boolean;
}

/** 解析 CLI 参数与环境变量；非法输入抛错 (由 CLI 以 exit 2 报告) */
export function resolvePerfCli(argv: string[], env: NodeJS.ProcessEnv = process.env): PerfCliConfig {
  const positional: string[] = [];
  let updateBaseline = env.PERF_UPDATE_BASELINE === '1';
  for (const arg of argv) {
    if (arg === '--update-baseline') updateBaseline = true;
    else if (arg === '--help' || arg === '-h')
      throw new Error('用法: node scripts/perf/perf-bench.ts [url] [frames] [--update-baseline]');
    else if (arg.startsWith('--'))
      throw new Error(`未知参数: ${arg} (用法: node scripts/perf/perf-bench.ts [url] [frames] [--update-baseline])`);
    else positional.push(arg);
  }
  const url = positional[0] || DEFAULT_PERF_URL;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('仅支持 http/https');
  } catch (err: any) {
    throw new Error(`URL 非法: ${url} (${err && err.message ? err.message : err})`);
  }
  const framesRaw = positional[1] !== undefined ? positional[1] : '1000';
  if (!/^\d+$/.test(framesRaw)) throw new Error(`frames 必须为正整数，实际 "${framesRaw}"`);
  const frames = Number(framesRaw);
  if (!Number.isSafeInteger(frames) || frames < 10) throw new Error(`frames 必须为 >=10 的整数，实际 ${framesRaw}`);
  if (positional.length > 2) throw new Error(`多余的位置参数: ${positional.slice(2).join(' ')}`);
  const warmupFrames = envNumber(env.PERF_WARMUP_FRAMES, 30, 'PERF_WARMUP_FRAMES');
  if (!Number.isInteger(warmupFrames) || warmupFrames < 0)
    throw new Error(`PERF_WARMUP_FRAMES 必须为非负整数，实际 ${env.PERF_WARMUP_FRAMES}`);
  const navTimeoutMs = envNumber(env.PERF_NAV_TIMEOUT_MS, DEFAULT_NAV_TIMEOUT_MS, 'PERF_NAV_TIMEOUT_MS');
  const readyTimeoutMs = envNumber(env.PERF_READY_TIMEOUT_MS, DEFAULT_READY_TIMEOUT_MS, 'PERF_READY_TIMEOUT_MS');
  const sampleTimeoutMs = envNumber(
    env.PERF_SAMPLE_TIMEOUT_MS,
    Math.max(30000, frames * 300),
    'PERF_SAMPLE_TIMEOUT_MS'
  );
  for (const [k, v] of Object.entries({ navTimeoutMs, readyTimeoutMs, sampleTimeoutMs })) {
    if (!(v > 0)) throw new Error(`${k} 必须为正数`);
  }
  const thresholds = normalizePerfThresholds({
    fpsMin: envNumber(env.PERF_FPS_MIN, DEFAULT_PERF_THRESHOLDS.fpsMin, 'PERF_FPS_MIN'),
    p95MaxMs: envNumber(env.PERF_P95_MAX_MS, DEFAULT_PERF_THRESHOLDS.p95MaxMs, 'PERF_P95_MAX_MS'),
    baselineFpsTolPct: envNumber(
      env.PERF_BASELINE_FPS_TOL_PCT,
      DEFAULT_PERF_THRESHOLDS.baselineFpsTolPct,
      'PERF_BASELINE_FPS_TOL_PCT'
    ),
    baselineP90TolPct: envNumber(
      env.PERF_BASELINE_P90_TOL_PCT,
      DEFAULT_PERF_THRESHOLDS.baselineP90TolPct,
      'PERF_BASELINE_P90_TOL_PCT'
    ),
    baselineP90FloorMs: envNumber(
      env.PERF_BASELINE_P90_FLOOR_MS,
      DEFAULT_PERF_THRESHOLDS.baselineP90FloorMs,
      'PERF_BASELINE_P90_FLOOR_MS'
    ),
  });
  return {
    url,
    frames,
    updateBaseline,
    baselineFile: resolveArtifactPath('test-results/platform-gates/perf-baseline.json', env.PERF_BASELINE),
    outDir: resolveArtifactPath('test-results/platform-gates', env.PERF_OUT_DIR),
    thresholds,
    warmupFrames,
    navTimeoutMs,
    readyTimeoutMs,
    sampleTimeoutMs,
    software: softwareGlRequested(env),
  };
}

/**
 * 执行一次性能采样与门禁判定。
 * 导出给 CLI 与 platform-gates-browser-selftest.ts (负向自测注入真实卡顿)。
 */
export async function runPerfBench(options: PerfRunOptions = {}): Promise<PerfRunOutcome> {
  const logs: string[] = [];
  const log = (line = '') => {
    logs.push(line);
    if (options.logSink) options.logSink(line);
    else if (!options.silent) console.log(line);
  };
  const urlRaw = options.url || DEFAULT_PERF_URL;
  const framesRequested = options.frames ?? 1000;
  if (!Number.isInteger(framesRequested) || framesRequested < 10)
    throw new Error(`frames 必须为 >=10 的整数，实际 ${String(framesRequested)}`);
  const warmupFrames = options.warmupFrames ?? 30;
  if (!Number.isInteger(warmupFrames) || warmupFrames < 0) throw new Error('warmupFrames 必须为非负整数');
  const jankMs = options.jankMs && options.jankMs > 0 ? options.jankMs : 0;
  const updateBaseline = !!options.updateBaseline;
  const baselineFile = path.resolve(options.baselineFile || path.join(DEFAULT_ARTIFACT_ROOT, 'perf-baseline.json'));
  const outDir = path.resolve(options.outDir || DEFAULT_ARTIFACT_ROOT);
  const resultFile = path.join(outDir, PERF_RESULT_FILENAME);
  const thresholds = normalizePerfThresholds(options.thresholds);
  const navTimeoutMs = options.navTimeoutMs ?? DEFAULT_NAV_TIMEOUT_MS;
  const readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const sampleTimeoutMs = options.sampleTimeoutMs ?? Math.max(30000, framesRequested * 300);
  const effectiveUrl = ensureDbgParam(urlRaw);
  const software = !!options.software;

  // 基线策略: 默认门禁模式没有基线 → 立即失败 (exit 2)，绝不自动写基线冒充通过
  if (!updateBaseline && !fs.existsSync(baselineFile)) {
    const result = {
      schemaVersion: 2,
      createdAt: new Date().toISOString(),
      url: effectiveUrl,
      sourceUrl: urlRaw,
      framesRequested,
      warmupFrames,
      verdict: 'missing-baseline',
      passed: false,
      reasons: ['baseline-missing'],
      gate: { evaluated: false, passed: false, reasons: ['baseline-missing'] },
      baseline: { path: baselineFile, exists: false, used: false },
      thresholds,
    };
    writeJsonFile(resultFile, result);
    log(`[perf-bench] ✗ 未通过：找不到性能基线 ${baselineFile}`);
    log('[perf-bench] 回归比较尚未执行，本次不计为通过 (exit 2)。');
    log('[perf-bench] 如首次建立基线，请显式运行: node scripts/perf/perf-bench.ts <url> <frames> --update-baseline');
    log(`[perf-bench] 结果已写入 ${resultFile}`);
    return { exitCode: 2, verdict: 'missing-baseline', result, resultFile, baselineFile, logs };
  }
  const baseline = updateBaseline ? null : readBaselineFile(baselineFile);

  const chromePath = String(options.chromePath || '');
  if (!chromePath) throw new Error('runPerfBench 需要 chromePath (由 CLI/chrome 探测或自测提供)');
  const puppeteer = (await import('puppeteer')).default;
  let browser: any;
  try {
    browser = await launchGateBrowser(puppeteer, chromePath, { software });
  } catch (err: any) {
    throw new Error(`浏览器启动失败: ${err && err.message ? err.message : err}`);
  }

  try {
    const page = await browser.newPage();
    const diag = attachPageDiagnostics(page);
    await page.setViewport({ width: 1280, height: 720 });
    log(`[perf-bench] 加载 ${effectiveUrl} (waitUntil=load, timeout=${navTimeoutMs}ms)`);
    const navStart = Date.now();
    await page.goto(effectiveUrl, { waitUntil: 'load', timeout: navTimeoutMs });
    const navMs = Date.now() - navStart;
    const ready = await waitForAppReady(page, {
      requireScene: true,
      waitLoaderHidden: false,
      timeoutMs: readyTimeoutMs,
      label: 'perf-bench',
    });
    log(`[perf-bench] 应用就绪: load=${navMs}ms, readyWait=${ready.waitedMs}ms, renderFrame=${ready.renderFrame}`);
    const gpuRaw = await readGpuInfo(page);
    const gpu = { ...gpuRaw, softwareOptIn: software };
    const browserVersion = await browser.version();
    const userAgent = await browser.userAgent();
    log(`[perf-bench] 浏览器 ${browserVersion} | GPU[${gpu.rendererClass}] ${gpu.renderer} (source=${gpu.source})`);
    if (gpu.rendererClass !== 'hardware') {
      log('[perf-bench] 注意: 当前不是硬件 GPU 渲染；软件/未知渲染器不能通过性能门禁，仅记录对照数据。');
    }
    if (jankMs > 0) {
      log(`[perf-bench] 负向自测: 每帧在主线程真实忙等 ${jankMs}ms (用于验证门禁能侦测卡顿，非生产模式)`);
    }

    const wallStart = Date.now();
    let sampled: any = null;
    let sampleError: string | null = null;
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    try {
      sampled = await Promise.race([
        page.evaluate(
          async (params: { frames: number; warmupFrames: number; jankMs: number; maxSampleMs: number }) => {
            const { frames, warmupFrames, jankMs, maxSampleMs } = params;
            const intervals: number[] = [];
            const longTasks: number[] = [];
            let observer: PerformanceObserver | null = null;
            try {
              if (typeof PerformanceObserver !== 'undefined') {
                observer = new PerformanceObserver((list) => {
                  for (const entry of list.getEntries()) longTasks.push(entry.duration);
                });
                observer.observe({ entryTypes: ['longtask'] });
              }
            } catch {
              /* longtask 不支持时仅记录帧间隔 */
            }
            const memObj = (performance as any).memory;
            const memStart: number | null = memObj ? memObj.usedJSHeapSize : null;
            const wallStart = performance.now();
            const outcome = await new Promise<{ timedOut: boolean }>((resolve) => {
              let prevTs = 0;
              let discarded = 0;
              let settled = false;
              const finish = (timedOut: boolean) => {
                if (settled) return;
                settled = true;
                resolve({ timedOut });
              };
              const tick = (ts: number) => {
                if (settled) return;
                if (jankMs > 0) {
                  // 负向自测: 真实占用主线程，下一帧 vsync 被推迟，不是伪造时间戳
                  const until = performance.now() + jankMs;
                  while (performance.now() < until) {
                    /* busy wait */
                  }
                }
                if (prevTs > 0) {
                  const dt = ts - prevTs;
                  if (discarded < warmupFrames) discarded++;
                  else intervals.push(dt);
                }
                prevTs = ts;
                if (intervals.length >= frames) {
                  finish(false);
                  return;
                }
                if (performance.now() - wallStart > maxSampleMs) {
                  finish(true);
                  return;
                }
                requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
            });
            let extraLongTasks: number[] = [];
            try {
              if (observer) {
                const records = observer.takeRecords();
                extraLongTasks = records.map((e) => e.duration);
                observer.disconnect();
              }
            } catch {
              /* ignore */
            }
            const memEnd: number | null = memObj ? memObj.usedJSHeapSize : null;
            return {
              intervals: intervals.map((v) => Math.round(v * 1000) / 1000),
              longTasks: [...longTasks, ...extraLongTasks],
              timedOut: outcome.timedOut,
              wallMs: Math.round((performance.now() - wallStart) * 100) / 100,
              memStart,
              memEnd,
            };
          },
          { frames: framesRequested, warmupFrames, jankMs, maxSampleMs: sampleTimeoutMs }
        ),
        new Promise((_, reject) => {
          timeoutHandle = setTimeout(
            () => reject(new Error(`采样超时: ${sampleTimeoutMs + 5000}ms 内页面未返回帧数据`)),
            sampleTimeoutMs + 5000
          );
        }),
      ]);
    } catch (err: any) {
      sampleError = String(err && err.message ? err.message : err);
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
    const wallMs = Date.now() - wallStart;

    const baseResult: Record<string, any> = {
      schemaVersion: 2,
      createdAt: new Date().toISOString(),
      url: effectiveUrl,
      sourceUrl: urlRaw,
      framesRequested,
      frames: sampled && Array.isArray(sampled.intervals) ? sampled.intervals.length : 0,
      warmupFrames,
      fps: null,
      frameTime: null,
      sampling: {
        wallMs,
        pageWallMs: sampled ? sampled.wallMs : null,
        timedOut: sampled ? !!sampled.timedOut : false,
        maxSampleMs: sampleTimeoutMs,
        jankInjectedMs: jankMs || null,
      },
      memory:
        sampled && typeof sampled.memStart === 'number' && typeof sampled.memEnd === 'number'
          ? {
              usedJSHeapSizeStart: sampled.memStart,
              usedJSHeapSizeEnd: sampled.memEnd,
              deltaBytes: sampled.memEnd - sampled.memStart,
            }
          : null,
      longTasks:
        sampled && Array.isArray(sampled.longTasks)
          ? {
              count: sampled.longTasks.length,
              totalMs: roundTo(
                sampled.longTasks.reduce((a: number, b: number) => a + b, 0),
                2
              ),
              maxMs: sampled.longTasks.length ? roundTo(Math.max(...sampled.longTasks), 2) : 0,
            }
          : null,
      gpu,
      browser: { version: browserVersion, userAgent, executablePath: chromePath },
      thresholds,
      diagnostics: diag,
      loadMs: navMs,
      readyWaitMs: ready.waitedMs,
    };

    if (sampleError || !sampled || !Array.isArray(sampled.intervals) || sampled.intervals.length === 0) {
      const reasons = [sampleError ? 'sampling-error' : 'no-frame-samples'];
      if (sampled && sampled.timedOut) reasons.push('sampling-timeout');
      const result: Record<string, any> = {
        ...baseResult,
        verdict: 'fail',
        passed: false,
        reasons,
        checks: [],
        gate: { evaluated: true, passed: false, reasons },
        error: sampleError || '未收集到任何帧样本',
        baseline: baseline
          ? { path: baselineFile, used: true, createdAt: baseline.createdAt }
          : { path: baselineFile, used: false },
      };
      writeJsonFile(resultFile, result);
      log(`[perf-bench] ✗ 采样失败/无有效帧样本: ${result.error}`);
      if (diag.pageErrors.length) log(`[perf-bench] 页面异常: ${diag.pageErrors.slice(0, 3).join(' | ')}`);
      log(`[perf-bench] 结果已写入 ${resultFile}`);
      return { exitCode: 1, verdict: 'fail', result, resultFile, baselineFile, logs };
    }

    const intervals: number[] = sampled.intervals;
    const stats: FrameStats = computeFrameStats(intervals);
    const frameTime = {
      avg: stats.avg,
      p50: stats.p50,
      p90: stats.p90,
      p95: stats.p95,
      p99: stats.p99,
      min: stats.min,
      max: stats.max,
      slowFramesOver33ms: stats.slowOver33Ms,
      severeFramesOver100ms: stats.severeOver100Ms,
      slowFramePct: stats.slowOver33Pct,
    };
    const measurement: PerfMeasurementView = {
      url: effectiveUrl,
      framesRequested,
      frames: stats.samples,
      fps: stats.fps,
      fpsTypical: stats.fpsTypical,
      frameTime,
      gpu,
    };
    const result: Record<string, any> = {
      ...baseResult,
      frames: stats.samples,
      fps: stats.fps,
      fpsTypical: stats.fpsTypical,
      frameTime,
      durationMs: stats.durationMs,
    };

    log('');
    log('============================================================');
    log('  性能门禁结果 (真实 rAF 帧间隔采样)');
    log('============================================================');
    log(`  URL:        ${effectiveUrl}`);
    log(`  GPU:        ${gpu.renderer} [${gpu.rendererClass}]`);
    log(`  帧数:       ${stats.samples}/${framesRequested} (预热 ${warmupFrames} 帧已丢弃)`);
    log(`  采样时长:   ${stats.durationMs} ms`);
    log(`  平均 FPS:   ${stats.fps}`);
    log(`  典型 FPS:   ${stats.fpsTypical} (1000/P50)`);
    log(
      `  平均帧时:   ${stats.avg} ms | P50 ${stats.p50} | P90 ${stats.p90} | P95 ${stats.p95} | P99 ${stats.p99} | max ${stats.max}`
    );
    log(`  慢帧(>33.4ms): ${stats.slowOver33Ms} (${stats.slowOver33Pct}%) | 严重(>100ms): ${stats.severeOver100Ms}`);
    if (result.longTasks) log(`  长任务(>50ms): ${result.longTasks.count} 个，累计 ${result.longTasks.totalMs}ms`);
    if (result.memory) log(`  JS 堆变化: ${roundTo(result.memory.deltaBytes / 1048576, 2)} MB`);

    if (updateBaseline) {
      const invalidReasons: string[] = [];
      if (jankMs > 0) invalidReasons.push('jank-injection-not-baseline');
      if (stats.samples !== framesRequested) invalidReasons.push('frames-incomplete');
      if (gpu.rendererClass !== 'hardware') invalidReasons.push('renderer-not-hardware');
      if (stats.fps < thresholds.fpsMin) invalidReasons.push('fps-below-min');
      if (stats.p95 > thresholds.p95MaxMs) invalidReasons.push('p95-above-max');
      if (invalidReasons.length) {
        result.verdict = 'fail';
        result.passed = false;
        result.reasons = invalidReasons;
        result.checks = [];
        result.gate = { evaluated: false, passed: null, reasons: invalidReasons };
        result.baseline = { path: baselineFile, updated: false };
        writeJsonFile(resultFile, result);
        log(
          `[perf-bench] ✗ 拒绝写入基线: ${invalidReasons.join(', ')} (基线必须来自完整采样 + 硬件 GPU + 无注入卡顿 + 满足绝对健康阈值)`
        );
        log(`[perf-bench] 结果已写入 ${resultFile}`);
        return { exitCode: 1, verdict: 'fail', result, resultFile, baselineFile, logs };
      }
      const newBaseline = {
        schemaVersion: 2,
        createdAt: new Date().toISOString(),
        url: effectiveUrl,
        framesRequested,
        frames: stats.samples,
        fps: stats.fps,
        fpsTypical: stats.fpsTypical,
        frameTime,
        gpu,
        browser: result.browser,
        warmupFrames,
      };
      writeJsonFile(baselineFile, newBaseline);
      result.verdict = 'baseline-updated';
      result.passed = null;
      result.reasons = [];
      result.checks = [];
      result.gate = { evaluated: false, passed: null, reasons: ['baseline-only-run'] };
      result.baseline = { path: baselineFile, updated: true, createdAt: newBaseline.createdAt };
      writeJsonFile(resultFile, result);
      log(`[perf-bench] 基线已写入 ${baselineFile}`);
      log('[perf-bench] 本次仅建立/更新基线，未执行门禁回归比较，不构成门禁通过。');
      log('[perf-bench] 请用相同 URL 与帧数再次运行 (不带 --update-baseline) 执行门禁。');
      log(`[perf-bench] 结果已写入 ${resultFile}`);
      return { exitCode: 0, verdict: 'baseline-updated', result, resultFile, baselineFile, logs };
    }

    const evaluation = evaluatePerfGate({ measurement, baseline, thresholds, requireBaseline: true });
    result.verdict = evaluation.verdict;
    result.passed = evaluation.passed;
    result.reasons = evaluation.reasons;
    result.checks = evaluation.checks;
    result.gate = { evaluated: true, passed: evaluation.passed, reasons: evaluation.reasons };
    result.baseline = {
      path: baselineFile,
      used: true,
      createdAt: baseline ? baseline.createdAt : undefined,
      fps: baseline ? baseline.fps : undefined,
      p50: baseline ? baseline.frameTime.p50 : undefined,
      p90: baseline ? baseline.frameTime.p90 : undefined,
    };
    writeJsonFile(resultFile, result);
    log(`[perf-bench] 基线对比: ${baselineFile}`);
    for (const c of evaluation.checks) {
      log(`  ${c.status === 'pass' ? '✓' : '✗'} ${c.label}: ${c.actual} (要求 ${c.expected})`);
    }
    if (evaluation.passed) {
      log('[perf-bench] ✓ 门禁通过');
    } else {
      log(`[perf-bench] ✗ 门禁失败: ${evaluation.reasons.join(', ')}`);
    }
    log(`[perf-bench] 结果已写入 ${resultFile}`);
    return {
      exitCode: evaluation.passed ? 0 : 1,
      verdict: evaluation.passed ? 'pass' : 'fail',
      result,
      resultFile,
      baselineFile,
      logs,
    };
  } finally {
    try {
      await browser.close();
    } catch {
      /* ignore */
    }
  }
}

async function main(): Promise<void> {
  let config: PerfCliConfig;
  try {
    config = resolvePerfCli(process.argv.slice(2));
  } catch (err: any) {
    console.error(`[perf-bench] 配置错误: ${err && err.message ? err.message : err}`);
    process.exitCode = 2;
    return;
  }
  let chromePath = '';
  const needBrowser = config.updateBaseline || fs.existsSync(config.baselineFile);
  if (needBrowser) {
    // 缺少浏览器时: 严格模式 (默认/REQUIRE_CHROME=1) exit 1；仅显式 REQUIRE_CHROME=0/ALLOW_MISSING_BROWSER=1 才跳过
    chromePath = await requireChromeOrSkip({ requireChrome: strictBrowserRequired() });
  }
  const outcome = await runPerfBench({ ...config, chromePath });
  process.exitCode = outcome.exitCode;
}

if (isDirectRun(import.meta.url)) {
  main().catch((err: any) => {
    console.error('[perf-bench] 异常:', err && err.message ? err.message : err);
    process.exitCode = 2;
  });
}

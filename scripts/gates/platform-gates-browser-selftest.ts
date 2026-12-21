#!/usr/bin/env node
// ============================================================
// scripts/gates/platform-gates-browser-selftest.ts — 门禁端到端正/反例验证 (真实浏览器)
// ------------------------------------------------------------
// 作用: 在本机真实浏览器 + 真实测试服务端上验证平台门禁既能通过、也能对坏情况失败:
//   1. perf 缺基线 → exit 2 / missing-baseline (不写基线，不冒充通过)
//   2. perf 显式 --update-baseline → exit 0 / baseline-updated (gate.evaluated=false)
//   3. perf 正常复跑 → 通过 (硬件 GPU、真实帧样本完整、与基线一致)
//   4. perf 注入卡顿 (每帧主线程真实忙等 55ms) → exit 1，FPS/P95/基线检查失败
//   5. visual 缺基线 → exit 2 / missing-baseline (不写基线)
//   6. visual 显式 --update-baseline → 5 场景基线写入 (gate.evaluated=false)
//   7. visual 正常复跑 → 5 场景像素/SSIM 通过
//   8. visual 注入可见 DOM 覆盖层 → game-seat0 真实截图出现像素差异 → exit 1 失败并产出差异图
//
// 自起隔离测试服务端 (随机空闲端口、独立临时战报目录)，结束自动关闭。
// 需要: 本机可用 Chromium 内核浏览器 (Chrome/Edge) + 硬件 GPU 可做正例性能测量;
//       无硬件 GPU (SwiftShader) 时正例性能会按设计失败，本自测不适合无 GPU 的托管 CI。
// 运行: npm run test:platform-gates:browser
// 产物: <项目>/test-results/platform-gates/selftest/** (或 SELFTEST_OUT_DIR)
// ============================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DEFAULT_ARTIFACT_ROOT, ROOT, sleep } from './platform-gates-common.mjs';
import { findChromeInfo } from '../lib/chrome-launcher.mjs';
import { runPerfBench } from '../perf/perf-bench.ts';
import { runVisualRegression } from '../e2e/visual-regression.ts';

const OUT_ROOT = path.resolve(process.env.SELFTEST_OUT_DIR || path.join(DEFAULT_ARTIFACT_ROOT, 'selftest'));
const LOG_DIR = path.join(OUT_ROOT, 'logs');
const FRAMES = 240;
const WARMUP = 30;
const JANK_MS = 55;
const OVERLAY_SCENARIO = 'game-seat0';

interface CaseRecord {
  id: string;
  description: string;
  expected: string;
  passed: boolean;
  error?: string;
  exitCode?: number;
  verdict?: string;
  metrics?: Record<string, any>;
}

const cases: CaseRecord[] = [];
const errors: string[] = [];

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('无法分配空闲端口'))));
    });
  });
}

async function waitForHealth(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return true;
    } catch {
      /* not ready yet */
    }
    await sleep(200);
  }
  return false;
}

async function runCase(
  id: string,
  description: string,
  expected: string,
  fn: (sink: (line: string) => void, logs: string[]) => Promise<Record<string, any>>
): Promise<void> {
  const lines: string[] = [];
  const sink = (line: string) => lines.push(line);
  console.log(`\n───── [${id}] ${description}`);
  const rec: CaseRecord = { id, description, expected, passed: false };
  try {
    const metrics = await fn(sink, lines);
    rec.metrics = metrics;
    rec.passed = true;
  } catch (err: any) {
    rec.passed = false;
    rec.error = String(err && err.message ? err.message : err);
    errors.push(`${id}: ${rec.error}`);
  } finally {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.writeFileSync(path.join(LOG_DIR, `${id}.log`), lines.join('\n') + '\n', 'utf8');
  }
  cases.push(rec);
  console.log(rec.passed ? `  ✓ ${id} 符合预期` : `  ✗ ${id} 未达预期: ${rec.error}`);
}

async function main(): Promise<void> {
  fs.rmSync(OUT_ROOT, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });

  const chromeInfo: any = await findChromeInfo();
  if (!chromeInfo.path) {
    console.error(`[platform-gates-browser-selftest] ✗ 无法运行: ${chromeInfo.reason || '找不到浏览器'}`);
    process.exit(1);
  }
  const chromePath: string = chromeInfo.path;
  console.log(
    `[platform-gates-browser-selftest] 浏览器: ${chromePath} (source=${chromeInfo.source}, kind=${chromeInfo.kind})`
  );

  const port = await getFreePort();
  const serverLog = path.join(LOG_DIR, 'server.log');
  const logFd = fs.openSync(serverLog, 'w');
  const recordsDir = path.join(OUT_ROOT, 'records');
  fs.mkdirSync(recordsDir, { recursive: true });
  const server = spawn(process.execPath, ['server.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      GAME_RECORDS_DIR: recordsDir,
      LOG_LEVEL: 'warn',
    },
    stdio: ['ignore', logFd, logFd],
  });
  const startedAt = Date.now();
  try {
    const healthy = await waitForHealth(port, 25000);
    if (!healthy) {
      throw new Error(`隔离测试服务端未在 25s 内就绪 (port=${port})，见 ${serverLog}`);
    }
    console.log(`[platform-gates-browser-selftest] 隔离测试服务端就绪: http://127.0.0.1:${port} (pid=${server.pid})`);

    const gameUrl = `http://127.0.0.1:${port}/game.html?seat=0&name=PerfGateSelftest`;
    const perfBaseline = path.join(OUT_ROOT, 'perf', 'perf-baseline.json');

    await runCase(
      'perf-missing-baseline',
      '缺基线时默认门禁模式必须失败，且不自动写基线',
      `exitCode=2, verdict=missing-baseline, gate.evaluated=false, 基线文件仍不存在`,
      async (sink) => {
        const outcome = await runPerfBench({
          url: gameUrl,
          frames: FRAMES,
          warmupFrames: WARMUP,
          chromePath,
          baselineFile: perfBaseline,
          outDir: path.join(OUT_ROOT, 'perf-missing'),
          updateBaseline: false,
          logSink: sink,
        });
        const r: any = outcome.result;
        assert(outcome.exitCode === 2, `exitCode 应为 2，实际 ${outcome.exitCode}`);
        assert(outcome.verdict === 'missing-baseline', `verdict 应为 missing-baseline，实际 ${outcome.verdict}`);
        assert(r.gate.evaluated === false && r.gate.passed === false, 'gate 应标记未评估且未通过');
        assert(!fs.existsSync(perfBaseline), '缺基线模式不应创建基线文件');
        assert(fs.existsSync(outcome.resultFile || ''), '应写出结果 JSON');
        return { exitCode: outcome.exitCode, verdict: outcome.verdict, baselineExists: fs.existsSync(perfBaseline) };
      }
    );

    await runCase(
      'perf-update-baseline',
      '显式更新基线: 真实硬件 GPU 采集完整帧并只写基线 (不声称通过)',
      `exitCode=0, verdict=baseline-updated, gate.evaluated=false, gate.passed=null, frames=${FRAMES}, gpu=hardware`,
      async (sink) => {
        const outcome = await runPerfBench({
          url: gameUrl,
          frames: FRAMES,
          warmupFrames: WARMUP,
          chromePath,
          baselineFile: perfBaseline,
          outDir: path.join(OUT_ROOT, 'perf-update'),
          updateBaseline: true,
          logSink: sink,
        });
        const r: any = outcome.result;
        assert(
          outcome.exitCode === 0,
          `exitCode 应为 0，实际 ${outcome.exitCode}: ${(outcome.logs || []).slice(-4).join(' | ')}`
        );
        assert(outcome.verdict === 'baseline-updated', `verdict 应为 baseline-updated，实际 ${outcome.verdict}`);
        assert(r.gate.evaluated === false && r.gate.passed === null, '基线更新模式不得标记门禁通过');
        assert(r.frames === FRAMES, `实际采样帧数应为 ${FRAMES}，实际 ${r.frames}`);
        assert(
          r.gpu && r.gpu.rendererClass === 'hardware',
          `需要硬件 GPU 才可建基线，实际 rendererClass=${r.gpu && r.gpu.rendererClass} (${r.gpu && r.gpu.renderer})`
        );
        assert(typeof r.fps === 'number' && r.fps >= 50, `正例基线 FPS 应 >=50，实际 ${r.fps}`);
        assert(r.frameTime.p95 <= 50, `正例基线 P95 帧时应在 50ms 内，实际 ${r.frameTime.p95}`);
        assert(fs.existsSync(perfBaseline), '基线文件应已写入');
        return {
          exitCode: outcome.exitCode,
          verdict: outcome.verdict,
          frames: r.frames,
          fps: r.fps,
          fpsTypical: r.fpsTypical,
          p50: r.frameTime.p50,
          p90: r.frameTime.p90,
          p95: r.frameTime.p95,
          p99: r.frameTime.p99,
          gpu: r.gpu.renderer,
          rendererClass: r.gpu.rendererClass,
        };
      }
    );

    await runCase(
      'perf-normal-gate',
      '同基线正常复跑: 真实帧样本完整且所有检查通过',
      'exitCode=0, verdict=pass, gate.passed=true, reasons=[]',
      async (sink) => {
        const outcome = await runPerfBench({
          url: gameUrl,
          frames: FRAMES,
          warmupFrames: WARMUP,
          chromePath,
          baselineFile: perfBaseline,
          outDir: path.join(OUT_ROOT, 'perf-normal'),
          updateBaseline: false,
          logSink: sink,
        });
        const r: any = outcome.result;
        assert(
          outcome.exitCode === 0,
          `exitCode 应为 0，实际 ${outcome.exitCode}, reasons=${(r.reasons || []).join(',')}`
        );
        assert(outcome.verdict === 'pass' && r.passed === true, `verdict 应 pass，实际 ${outcome.verdict}`);
        assert(r.gate.evaluated === true && r.gate.passed === true, 'gate 应标记已评估且通过');
        assert(r.frames === FRAMES, `实际采样帧数应为 ${FRAMES}，实际 ${r.frames}`);
        assert(
          Array.isArray(r.checks) && r.checks.length >= 7 && r.checks.every((c: any) => c.status === 'pass'),
          '所有检查项应为 pass'
        );
        return {
          exitCode: outcome.exitCode,
          verdict: outcome.verdict,
          frames: r.frames,
          fps: r.fps,
          fpsTypical: r.fpsTypical,
          p50: r.frameTime.p50,
          p90: r.frameTime.p90,
          p95: r.frameTime.p95,
          p99: r.frameTime.p99,
          max: r.frameTime.max,
          checks: r.checks.length,
        };
      }
    );

    await runCase(
      'perf-injected-jank',
      `负向: 每帧真实主线程忙等 ${JANK_MS}ms (真实卡顿注入)，门禁必须失败`,
      `exitCode=1, verdict=fail, frames=${FRAMES}, fps<50, reasons 含 fps-below-min / p95-above-max / baseline-fps-regression / baseline-p90-regression`,
      async (sink) => {
        const outcome = await runPerfBench({
          url: gameUrl,
          frames: FRAMES,
          warmupFrames: WARMUP,
          chromePath,
          baselineFile: perfBaseline,
          outDir: path.join(OUT_ROOT, 'perf-jank'),
          updateBaseline: false,
          jankMs: JANK_MS,
          logSink: sink,
        });
        const r: any = outcome.result;
        assert(outcome.exitCode === 1, `exitCode 应为 1，实际 ${outcome.exitCode}`);
        assert(outcome.verdict === 'fail' && r.passed === false, `verdict 应 fail，实际 ${outcome.verdict}`);
        assert(r.frames === FRAMES, `应真实完成 ${FRAMES} 帧采样，实际 ${r.frames}`);
        assert(r.sampling.jankInjectedMs === JANK_MS, '应记录注入卡顿毫秒');
        assert(r.fps < 50, `注入卡顿后 FPS 应 <50，实际 ${r.fps}`);
        for (const reason of ['fps-below-min', 'p95-above-max', 'baseline-fps-regression', 'baseline-p90-regression']) {
          assert(r.reasons.includes(reason), `reasons 应含 ${reason}，实际 ${(r.reasons || []).join(',')}`);
        }
        assert(
          r.checks.some((c: any) => c.id === 'fps-min' && c.status === 'fail'),
          'fps-min 检查应为 fail'
        );
        assert(
          r.checks.some((c: any) => c.id === 'baseline-fps' && c.status === 'fail'),
          'baseline-fps 检查应为 fail'
        );
        return {
          exitCode: outcome.exitCode,
          verdict: outcome.verdict,
          frames: r.frames,
          fps: r.fps,
          fpsTypical: r.fpsTypical,
          p50: r.frameTime.p50,
          p90: r.frameTime.p90,
          p95: r.frameTime.p95,
          p99: r.frameTime.p99,
          max: r.frameTime.max,
          reasons: r.reasons,
          longTasks: r.longTasks,
        };
      }
    );

    // ---------- 视觉回归 ----------
    const visualBaseline = path.join(OUT_ROOT, 'visual-baseline');
    await runCase(
      'visual-missing-baseline',
      '视觉回归缺基线: 默认门禁模式失败且不自动生成基线',
      'exitCode=2, verdict=missing-baseline, gate.evaluated=false, 基线目录未创建',
      async (sink) => {
        const outcome = await runVisualRegression({
          port,
          chromePath,
          baselineDir: visualBaseline,
          outDir: path.join(OUT_ROOT, 'visual-missing'),
          updateBaseline: false,
          logSink: sink,
        });
        assert(outcome.exitCode === 2, `exitCode 应为 2，实际 ${outcome.exitCode}`);
        assert(outcome.verdict === 'missing-baseline', `verdict 应为 missing-baseline，实际 ${outcome.verdict}`);
        assert(
          outcome.result.gate.evaluated === false && outcome.result.gate.passed === false,
          'gate 应标记未评估且未通过'
        );
        assert(!fs.existsSync(visualBaseline), '缺基线模式不应创建基线目录');
        return {
          exitCode: outcome.exitCode,
          verdict: outcome.verdict,
          missingBaselines: outcome.result.missingBaselines,
        };
      }
    );

    await runCase(
      'visual-update-baseline',
      '显式更新视觉基线: 5 场景真实截图 (种子随机/固定显示时钟/暂停 CSS 动画/虚拟单调时钟) 并写基线',
      'exitCode=0, verdict=baseline-updated, gate.evaluated=false, gate.passed=null, 5 场景 baseline-updated',
      async (sink) => {
        const outcome = await runVisualRegression({
          port,
          chromePath,
          baselineDir: visualBaseline,
          outDir: path.join(OUT_ROOT, 'visual-update'),
          updateBaseline: true,
          logSink: sink,
        });
        const r: any = outcome.result;
        assert(
          outcome.exitCode === 0,
          `exitCode 应为 0，实际 ${outcome.exitCode}: ${(r.rows || []).map((x: any) => x.scenario + ':' + (x.error || x.status)).join('; ')}`
        );
        assert(outcome.verdict === 'baseline-updated', `verdict 应为 baseline-updated，实际 ${outcome.verdict}`);
        assert(r.gate.evaluated === false && r.gate.passed === null, '基线更新模式不得标记门禁通过');
        assert(
          r.rows.length === 5 && r.rows.every((x: any) => x.status === 'baseline-updated'),
          '5 个场景均应写入基线'
        );
        assert(
          r.gpu && r.gpu.rendererClass === 'hardware',
          `需要硬件 GPU 才可建视觉基线，实际 ${r.gpu && r.gpu.rendererClass} (${r.gpu && r.gpu.renderer})`
        );
        assert(r.determinism && r.determinism.enabled === true, '应记录已启用确定性注入');
        assert(
          r.determinism.virtualClock &&
            r.determinism.virtualClock.enabled === true &&
            r.determinism.virtualClock.targetMs === 8000,
          '应启用虚拟单调时钟并冻结在目标时刻 8000ms'
        );
        const meta = JSON.parse(fs.readFileSync(path.join(visualBaseline, 'baseline-meta.json'), 'utf8'));
        assert(meta.determinism && meta.determinism.enabled === true, 'baseline-meta.json 应记录确定性注入');
        assert(
          meta.determinism.virtualClock && meta.determinism.virtualClock.enabled === true,
          'baseline-meta.json 应记录虚拟时钟'
        );
        for (const s of ['lobby', 'game-seat0', 'game-seat1', 'game-seat2', 'game-seat3']) {
          assert(fs.existsSync(path.join(visualBaseline, `baseline-${s}.png`)), `缺少基线截图 baseline-${s}.png`);
        }
        return {
          exitCode: outcome.exitCode,
          verdict: outcome.verdict,
          scenarios: r.rows.map((x: any) => x.scenario),
          gpu: r.gpu.renderer,
          determinism: r.determinism,
        };
      }
    );

    await runCase(
      'visual-normal-gate',
      '同基线正常复跑: 5 场景像素逐点 + 分块 SSIM 门禁通过',
      'exitCode=0, verdict=pass, gate.passed=true, 5 场景全部 pass',
      async (sink) => {
        const outcome = await runVisualRegression({
          port,
          chromePath,
          baselineDir: visualBaseline,
          outDir: path.join(OUT_ROOT, 'visual-normal'),
          updateBaseline: false,
          logSink: sink,
        });
        const r: any = outcome.result;
        assert(
          outcome.exitCode === 0,
          `exitCode 应为 0，实际 ${outcome.exitCode}: ${(r.rows || []).map((x: any) => x.scenario + ':' + (x.reasons || []).join('+') + (x.error ? ':' + x.error : '')).join('; ')}`
        );
        assert(outcome.verdict === 'pass' && r.passed === true, `verdict 应 pass，实际 ${outcome.verdict}`);
        assert(r.gate.evaluated === true && r.gate.passed === true, 'gate 应标记已评估且通过');
        assert(r.rows.length === 5 && r.rows.every((x: any) => x.status === 'pass'), '5 个场景均应 pass');
        return {
          exitCode: outcome.exitCode,
          verdict: outcome.verdict,
          rows: r.rows.map((x: any) => ({
            scenario: x.scenario,
            pixelDiffPct: x.metrics.pixelDiffPct,
            differingPixels: x.metrics.differingPixels,
            ssim: x.metrics.ssim,
            maxChannelDelta: x.metrics.maxChannelDelta,
          })),
        };
      }
    );

    await runCase(
      'visual-injected-pixel-change',
      `负向: 场景 ${OVERLAY_SCENARIO} 截图前注入可见 DOM 覆盖层 (200×160 像素区)，真实截图像素差异必须被检出`,
      `exitCode=1, verdict=fail, ${OVERLAY_SCENARIO} 状态 fail 且存在差异图, 其余场景 pass`,
      async (sink) => {
        const outcome = await runVisualRegression({
          port,
          chromePath,
          baselineDir: visualBaseline,
          outDir: path.join(OUT_ROOT, 'visual-injected'),
          updateBaseline: false,
          injectOverlay: { scenario: OVERLAY_SCENARIO },
          logSink: sink,
        });
        const r: any = outcome.result;
        assert(outcome.exitCode === 1, `exitCode 应为 1，实际 ${outcome.exitCode}`);
        assert(outcome.verdict === 'fail' && r.passed === false, `verdict 应 fail，实际 ${outcome.verdict}`);
        const target = r.rows.find((x: any) => x.scenario === OVERLAY_SCENARIO);
        assert(target, '结果应包含注入场景');
        assert(
          target.status === 'fail',
          `${OVERLAY_SCENARIO} 应为 fail，实际 ${target.status} (reasons=${(target.reasons || []).join(',')})`
        );
        assert(
          target.reasons.includes('pixel-diff-ratio-exceeded'),
          `应命中 pixel-diff-ratio-exceeded，实际 ${(target.reasons || []).join(',')}`
        );
        assert(target.metrics.differingPixels > 0.001 * target.metrics.totalPixels, '差异像素数应超过阈值');
        assert(target.diffPath && fs.existsSync(target.diffPath), `应产出差异图 ${target.diffPath}`);
        const others = r.rows.filter((x: any) => x.scenario !== OVERLAY_SCENARIO);
        assert(
          others.every((x: any) => x.status === 'pass'),
          `其余场景应通过: ${others.map((x: any) => x.scenario + ':' + x.status).join(', ')}`
        );
        return {
          exitCode: outcome.exitCode,
          verdict: outcome.verdict,
          injectedScenario: OVERLAY_SCENARIO,
          status: target.status,
          reasons: target.reasons,
          differingPixels: target.metrics.differingPixels,
          totalPixels: target.metrics.totalPixels,
          pixelDiffPct: target.metrics.pixelDiffPct,
          ssim: target.metrics.ssim,
          diffPath: target.diffPath,
          otherScenarios: others.map((x: any) => ({ scenario: x.scenario, status: x.status })),
        };
      }
    );
  } finally {
    try {
      server.kill();
    } catch {
      /* ignore */
    }
    await sleep(400);
    if (server.exitCode === null) {
      try {
        server.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }
    try {
      fs.closeSync(logFd);
    } catch {
      /* ignore */
    }
  }

  const summary = {
    schemaVersion: 2,
    createdAt: new Date().toISOString(),
    allPassed: errors.length === 0,
    passedCases: cases.filter((c) => c.passed).length,
    failedCases: cases.filter((c) => !c.passed).length,
    durationMs: Date.now() - startedAt,
    environment: {
      node: process.version,
      platform: process.platform,
      chromePath,
      chromeSource: chromeInfo.source,
      chromeKind: chromeInfo.kind,
      port,
    },
    config: { frames: FRAMES, warmupFrames: WARMUP, jankMs: JANK_MS, overlayScenario: OVERLAY_SCENARIO },
    cases,
  };
  fs.writeFileSync(path.join(OUT_ROOT, 'selftest-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  console.log(
    `\n[platform-gates-browser-selftest] ${summary.passedCases} 通过 / ${summary.failedCases} 失败，用时 ${(summary.durationMs / 1000).toFixed(1)}s`
  );
  console.log(`[platform-gates-browser-selftest] 汇总: ${path.join(OUT_ROOT, 'selftest-summary.json')}`);
  if (errors.length) {
    for (const e of errors) console.error('  FAIL: ' + e);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[platform-gates-browser-selftest] 异常:', err && err.stack ? err.stack : err);
  process.exit(1);
});

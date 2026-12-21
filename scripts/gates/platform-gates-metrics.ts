// ============================================================
// scripts/gates/platform-gates-metrics.ts — 性能门禁纯函数 (无浏览器/无 IO，可单测)
// ------------------------------------------------------------
// 真实帧间隔统计 + 可失败门禁判定:
//   绝对门禁: 完成请求帧数、硬件 GPU、平均 FPS >= fpsMin (默认 50)、
//             P95 帧间隔 <= p95MaxMs (默认 50ms)。
//   基线门禁: 基线必须存在且与当前场景/帧数兼容；典型 FPS (1000/P50) 回退超过容差，
//             或 P90 帧间隔超过容差+下限即失败。
//   稳健性说明: P99/max 对单次外部调度抖动(共享开发机/CI 其它进程)极敏感，仅记录作诊断；
//   门禁使用 P50/P90 典型节拍 + 平均 FPS/P95 绝对阈值，既能在每帧持续卡顿时必然失败，
//   也不会因单次 0.3s 外部停顿误杀正常样本；全部原始帧间隔统计均如实写入结果 JSON。
//   首次无基线不会当作通过：requireBaseline=true 时判定 missing-baseline。
//   软件渲染 (SwiftShader 等) 永远不能通过硬件 GPU 门禁；PERF_SOFTWARE=1 仅用于对照记录。
// ------------------------------------------------------------

export interface FrameStats {
  samples: number;
  durationMs: number;
  /** 平均吞吐 FPS = 样本数 / 采样时长(秒) */
  fps: number;
  /** 典型节拍 FPS = 1000 / P50 帧间隔 (对少量外部停顿稳健) */
  fpsTypical: number;
  avg: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  min: number;
  max: number;
  slowOver33Ms: number;
  severeOver100Ms: number;
  slowOver33Pct: number;
}

export interface PerfThresholds {
  /** 平均 FPS 下限 (FPS < 该值即失败) */
  fpsMin: number;
  /** P95 帧间隔上限 (ms) */
  p95MaxMs: number;
  /** 相对基线典型 FPS (1000/P50) 允许回退百分比 */
  baselineFpsTolPct: number;
  /** 相对基线 P90 允许回退百分比 */
  baselineP90TolPct: number;
  /** 相对基线 P90 的绝对兜底容差 (ms)，避免基线小时噪声误报 */
  baselineP90FloorMs: number;
}

export const DEFAULT_PERF_THRESHOLDS: PerfThresholds = {
  fpsMin: 50,
  p95MaxMs: 50,
  baselineFpsTolPct: 20,
  baselineP90TolPct: 20,
  baselineP90FloorMs: 5,
};

export interface PerfCheck {
  id: string;
  label: string;
  status: 'pass' | 'fail';
  actual: string;
  expected: string;
}

export interface PerfEvaluation {
  passed: boolean;
  verdict: 'pass' | 'fail' | 'missing-baseline';
  reasons: string[];
  checks: PerfCheck[];
  thresholds: PerfThresholds;
}

export interface PerfMeasurementView {
  url: string;
  framesRequested: number;
  frames: number;
  fps: number;
  fpsTypical: number;
  frameTime: { p50: number; p90: number; p95: number; p99: number; [key: string]: number };
  gpu: {
    rendererClass: string;
    renderer?: string;
    vendor?: string;
    softwareOptIn?: boolean;
  };
}

export interface PerfBaselineView {
  schemaVersion?: number;
  createdAt?: string;
  url: string;
  framesRequested: number;
  frames?: number;
  fps: number;
  frameTime: { p50: number; p90: number; p95: number; p99?: number; [key: string]: number | undefined };
  gpu?: { rendererClass?: string; renderer?: string; vendor?: string };
}

function roundTo(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** 最近秩百分位 (sorted 必须升序且非空) */
export function percentileNearestRank(sorted: number[], p: number): number {
  if (sorted.length === 0) throw new Error('percentileNearestRank: 空样本');
  if (!(p > 0 && p <= 1)) throw new Error(`percentileNearestRank: p 必须在 (0,1]，实际 ${p}`);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

/**
 * 由真实 rAF 帧间隔序列 (ms，不含预热帧) 计算统计量。
 * fps = 样本数 / 采样时长(秒)，即真实平均吞吐帧率；任何慢帧/丢帧都会拉长间隔降低 FPS。
 * fpsTypical = 1000 / P50，代表典型帧节拍。
 */
export function computeFrameStats(intervals: number[]): FrameStats {
  if (!Array.isArray(intervals) || intervals.length === 0) {
    throw new Error('computeFrameStats: 帧间隔样本为空');
  }
  let sum = 0;
  for (const dt of intervals) {
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) {
      throw new Error(`computeFrameStats: 非法帧间隔样本 ${String(dt)} (必须为有限正数)`);
    }
    sum += dt;
  }
  const sorted = [...intervals].sort((a, b) => a - b);
  const n = sorted.length;
  const avg = sum / n;
  const fps = n / (sum / 1000);
  const p50 = percentileNearestRank(sorted, 0.5);
  let slow = 0;
  let severe = 0;
  for (const dt of intervals) {
    if (dt > 33.4) slow++;
    if (dt > 100) severe++;
  }
  return {
    samples: n,
    durationMs: roundTo(sum, 3),
    fps: roundTo(fps, 2),
    fpsTypical: roundTo(1000 / p50, 2),
    avg: roundTo(avg, 3),
    p50: roundTo(p50, 3),
    p90: roundTo(percentileNearestRank(sorted, 0.9), 3),
    p95: roundTo(percentileNearestRank(sorted, 0.95), 3),
    p99: roundTo(percentileNearestRank(sorted, 0.99), 3),
    min: roundTo(sorted[0], 3),
    max: roundTo(sorted[n - 1], 3),
    slowOver33Ms: slow,
    severeOver100Ms: severe,
    slowOver33Pct: roundTo((slow / n) * 100, 2),
  };
}

/** 场景键: 忽略主机/端口，只保留 pathname+query (用于基线兼容性检查) */
export function perfScenarioKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.pathname}${u.search}`;
  } catch {
    return String(rawUrl || '');
  }
}

export function normalizePerfThresholds(partial?: Partial<PerfThresholds>): PerfThresholds {
  const t = { ...DEFAULT_PERF_THRESHOLDS, ...(partial || {}) };
  const positive = ['fpsMin', 'p95MaxMs'] as const;
  for (const k of positive) {
    if (!Number.isFinite(t[k]) || t[k] <= 0) throw new Error(`性能阈值 ${k} 非法: ${String(t[k])} (必须为正数)`);
  }
  const nonNegative = ['baselineFpsTolPct', 'baselineP90TolPct', 'baselineP90FloorMs'] as const;
  for (const k of nonNegative) {
    if (!Number.isFinite(t[k]) || t[k] < 0) throw new Error(`性能阈值 ${k} 非法: ${String(t[k])} (必须为非负数)`);
  }
  return t;
}

/**
 * 性能门禁判定。纯函数：不读取文件、不写数据、不伪造测量值。
 * 所有检查项都通过才算 passed；无基线默认视为未通过 (missing-baseline)。
 */
export function evaluatePerfGate(input: {
  measurement: PerfMeasurementView;
  baseline?: PerfBaselineView | null;
  thresholds?: Partial<PerfThresholds>;
  requireBaseline?: boolean;
}): PerfEvaluation {
  const th = normalizePerfThresholds(input.thresholds);
  const m = input.measurement;
  const baseline = input.baseline || null;
  const requireBaseline = input.requireBaseline !== false;
  const checks: PerfCheck[] = [];
  const reasons: string[] = [];

  const add = (id: string, label: string, pass: boolean, actual: string, expected: string, failReason: string) => {
    checks.push({ id, label, status: pass ? 'pass' : 'fail', actual, expected });
    if (!pass) reasons.push(failReason);
  };

  // 1. 采样完整性
  const framesComplete =
    Number.isInteger(m.framesRequested) &&
    m.framesRequested > 0 &&
    Number.isInteger(m.frames) &&
    m.frames === m.framesRequested;
  add(
    'frames-complete',
    '真实帧采样完整',
    framesComplete,
    `${m.frames}/${m.framesRequested} 帧`,
    `必须恰好完成 ${m.framesRequested} 个采样帧`,
    'frames-incomplete'
  );

  // 2. 硬件 GPU
  const hardware = !!m.gpu && m.gpu.rendererClass === 'hardware';
  const gpuText = `${m.gpu ? m.gpu.rendererClass : 'missing'} (${(m.gpu && m.gpu.renderer) || '未知渲染器'})`;
  add(
    'hardware-gpu',
    '硬件 GPU 渲染 (非 SwiftShader/软件光栅)',
    hardware,
    gpuText,
    'rendererClass=hardware',
    'renderer-not-hardware'
  );

  // 3. 绝对平均 FPS 阈值
  const fpsValue = Number(m.fps);
  const fpsPass = Number.isFinite(fpsValue) && fpsValue >= th.fpsMin;
  add(
    'fps-min',
    '真实平均 FPS 下限',
    fpsPass,
    `${Number.isFinite(fpsValue) ? fpsValue.toFixed(2) : String(m.fps)} fps`,
    `>= ${th.fpsMin} fps`,
    'fps-below-min'
  );

  // 4. 绝对 P95 帧间隔阈值
  const p95 = Number(m.frameTime && m.frameTime.p95);
  const p95Pass = Number.isFinite(p95) && p95 <= th.p95MaxMs;
  add(
    'p95-max',
    'P95 帧间隔上限',
    p95Pass,
    `${Number.isFinite(p95) ? p95.toFixed(3) : String(p95)} ms`,
    `<= ${th.p95MaxMs} ms`,
    'p95-above-max'
  );

  // 5. 基线
  if (!baseline) {
    if (requireBaseline) {
      checks.push({
        id: 'baseline-available',
        label: '性能基线存在',
        status: 'fail',
        actual: '基线文件不存在',
        expected: '需已有基线 (显式 --update-baseline 仅建立基线，不等于门禁通过)',
      });
      reasons.push('baseline-missing');
    }
  } else {
    const sameScenario = perfScenarioKey(baseline.url) === perfScenarioKey(m.url);
    const sameFrames = baseline.framesRequested === m.framesRequested;
    const compatible = sameScenario && sameFrames;
    add(
      'baseline-compatible',
      '基线与当前场景/采样帧数兼容',
      compatible,
      `场景键=${perfScenarioKey(m.url)} 帧数=${m.framesRequested}；基线场景键=${perfScenarioKey(baseline.url)} 帧数=${String(baseline.framesRequested)}`,
      '场景键与请求帧数完全一致',
      'baseline-incompatible'
    );
    if (compatible) {
      const baseFps = Number(baseline.fps);
      const baseP50 = Number(baseline.frameTime && baseline.frameTime.p50);
      const baseP90 = Number(baseline.frameTime && baseline.frameTime.p90);
      if (
        !Number.isFinite(baseFps) ||
        baseFps <= 0 ||
        !Number.isFinite(baseP50) ||
        baseP50 <= 0 ||
        !Number.isFinite(baseP90) ||
        baseP90 < 0
      ) {
        add(
          'baseline-valid',
          '基线数值有效',
          false,
          `fps=${String(baseline.fps)} p50=${String(baseP50)} p90=${String(baseP90)}`,
          '有限正数 fps/p50 与非负 p90',
          'baseline-invalid'
        );
      } else {
        const baseTypical = 1000 / baseP50;
        const curTypical = Number(m.fpsTypical);
        const minAllowedTypicalFps = roundTo(baseTypical * (1 - th.baselineFpsTolPct / 100), 2);
        add(
          'baseline-fps',
          '典型 FPS (1000/P50) 相对基线无显著回退',
          Number.isFinite(curTypical) && curTypical >= minAllowedTypicalFps,
          `${Number.isFinite(curTypical) ? curTypical.toFixed(2) : String(m.fpsTypical)} fps (基线典型 ${roundTo(baseTypical, 2)}，下限 ${minAllowedTypicalFps})`,
          `>= 基线典型 × (1 - ${th.baselineFpsTolPct}%) = ${minAllowedTypicalFps} fps`,
          'baseline-fps-regression'
        );
        const curP90 = Number(m.frameTime && m.frameTime.p90);
        const maxAllowedP90 = roundTo(
          Math.max(baseP90 * (1 + th.baselineP90TolPct / 100), baseP90 + th.baselineP90FloorMs),
          3
        );
        add(
          'baseline-p90',
          'P90 帧间隔相对基线无显著回退',
          Number.isFinite(curP90) && curP90 <= maxAllowedP90,
          `${Number.isFinite(curP90) ? curP90.toFixed(3) : String(curP90)} ms (基线 ${baseP90}，上限 ${maxAllowedP90})`,
          `<= max(基线 × (1 + ${th.baselineP90TolPct}%), 基线 + ${th.baselineP90FloorMs}ms) = ${maxAllowedP90} ms`,
          'baseline-p90-regression'
        );
      }
    }
  }

  const passed = reasons.length === 0;
  const verdict: PerfEvaluation['verdict'] =
    !passed && requireBaseline && !baseline ? 'missing-baseline' : passed ? 'pass' : 'fail';
  return { passed, verdict, reasons, checks, thresholds: th };
}

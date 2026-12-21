#!/usr/bin/env node
// ============================================================
// scripts/gates/platform-gates-selftest.ts — 平台门禁纯逻辑自测 (无需浏览器/服务端)
// ------------------------------------------------------------
// 覆盖: PNG 编解码(5 种过滤器/RGB/灰度+Alpha/CRC/截断/不支持格式)、逐像素比较与
// 分块 SSIM(1% 区域改动可检出/同文件大小不同像素可检出/尺寸不一致/容差)、
// 真实帧间隔统计、性能门禁判定(通过/卡顿失败/缺基线失败/软件渲染失败/基线容差)、
// 浏览器探测候选与严格/宽松策略。
// 运行: npm run test:platform-gates 或 node scripts/gates/platform-gates-selftest.ts
// ============================================================
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  DEFAULT_VISUAL_THRESHOLDS,
  comparePngBuffers,
  compareRgba,
  crc32,
  decodePng,
  encodePng,
  makeDiffImage,
  normalizeVisualThresholds,
} from './platform-gates-image.ts';
import type { RgbaImage } from './platform-gates-image.ts';
import {
  DEFAULT_PERF_THRESHOLDS,
  computeFrameStats,
  evaluatePerfGate,
  normalizePerfThresholds,
  percentileNearestRank,
  perfScenarioKey,
} from './platform-gates-metrics.ts';
import type { PerfBaselineView, PerfMeasurementView } from './platform-gates-metrics.ts';
import {
  classifyRenderer,
  ensureDbgParam,
  envNumber,
  softwareGlRequested,
  strictBrowserRequired,
} from './platform-gates-common.mjs';
import { browserKind, findChromeInfo, systemCandidates } from '../lib/chrome-launcher.mjs';

let passedCount = 0;
const failures: string[] = [];

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passedCount++;
    console.log(`  ✓ ${name}`);
  } catch (err: any) {
    const msg = err && err.message ? String(err.message).split('\n')[0] : String(err);
    failures.push(`${name}: ${msg}`);
    console.error(`  ✗ ${name} — ${msg}`);
  }
}

function assertClose(actual: number, expected: number, eps: number, label = ''): void {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= eps,
    `${label || 'value'} 期望 ${expected}±${eps}，实际 ${actual}`
  );
}

function solidImage(width: number, height: number, rgba: [number, number, number, number]): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = rgba[0];
    data[i * 4 + 1] = rgba[1];
    data[i * 4 + 2] = rgba[2];
    data[i * 4 + 3] = rgba[3];
  }
  return { width, height, data };
}

function patternImage(width: number, height: number): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      data[p] = (x * 17 + y * 31 + 7) & 255;
      data[p + 1] = (x * y * 3 + 91) & 255;
      data[p + 2] = (x * 5 + y * 13 + 200) & 255;
      data[p + 3] = (128 + x + y * 2) & 255;
    }
  }
  return { width, height, data };
}

function withRect(
  img: RgbaImage,
  x0: number,
  y0: number,
  w: number,
  h: number,
  rgba: [number, number, number, number]
): RgbaImage {
  const data = new Uint8Array(img.data);
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const p = (y * img.width + x) * 4;
      data[p] = rgba[0];
      data[p + 1] = rgba[1];
      data[p + 2] = rgba[2];
      data[p + 3] = rgba[3];
    }
  }
  return { width: img.width, height: img.height, data };
}

function chunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'latin1');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function rawPng(
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  interlace: number,
  raw: Buffer
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = interlace;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeFrameTime(overrides: Partial<PerfMeasurementView['frameTime']> = {}): PerfMeasurementView['frameTime'] {
  return { p50: 7, p90: 7.1, p95: 7.2, p99: 7.4, ...overrides };
}

function baseMeasurement(overrides: Partial<PerfMeasurementView> = {}): PerfMeasurementView {
  return {
    url: 'http://localhost:18080/game.html?seat=0&name=PerfTest&dbg=1',
    framesRequested: 200,
    frames: 200,
    fps: 140,
    fpsTypical: 142.86,
    frameTime: makeFrameTime(),
    gpu: {
      rendererClass: 'hardware',
      renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 ... D3D11)',
      vendor: 'Google Inc. (NVIDIA)',
    },
    ...overrides,
  };
}

function baseBaseline(overrides: Partial<PerfBaselineView> = {}): PerfBaselineView {
  return {
    schemaVersion: 2,
    createdAt: '2026-12-20T00:00:00.000Z',
    url: 'http://127.0.0.1:19999/game.html?seat=0&name=PerfTest&dbg=1',
    framesRequested: 200,
    frames: 200,
    fps: 138,
    frameTime: { p50: 6.9, p90: 7.0, p95: 7.1, p99: 7.2 },
    gpu: { rendererClass: 'hardware', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 ... D3D11)' },
    ...overrides,
  };
}

async function main(): Promise<void> {
  console.log('[platform-gates-selftest] PNG 编解码与像素比较');
  await test('PNG RGBA 往返: 渐变/透明通道逐字节一致，且带 PNG 签名', () => {
    const img = patternImage(19, 7);
    const png = encodePng(img);
    assert.equal(png[0], 0x89);
    assert.equal(png.toString('latin1', 1, 4), 'PNG');
    const dec = decodePng(png);
    assert.equal(dec.width, 19);
    assert.equal(dec.height, 7);
    assert.equal(dec.channels, 4);
    assert.equal(dec.bitDepth, 8);
    assert.equal(dec.colorType, 6);
    assert.deepEqual(Array.from(dec.data), Array.from(img.data));
  });
  await test('PNG 解码支持全部 5 种行过滤器 (None/Sub/Up/Average/Paeth)', () => {
    const img = patternImage(23, 11);
    for (const filterType of [0, 1, 2, 3, 4] as const) {
      const png = encodePng(img, { filterType });
      const dec = decodePng(png);
      assert.deepEqual(Array.from(dec.data), Array.from(img.data), `filterType=${filterType} 解码不一致`);
    }
  });
  await test('PNG 解码支持 8-bit RGB (colorType=2) 并展开 Alpha=255', () => {
    const raw = Buffer.from([0, 10, 20, 30, 40, 50, 60]);
    const dec = decodePng(rawPng(2, 1, 8, 2, 0, raw));
    assert.equal(dec.channels, 3);
    assert.deepEqual(Array.from(dec.data), [10, 20, 30, 255, 40, 50, 60, 255]);
  });
  await test('PNG 解码支持 8-bit 灰度+Alpha (colorType=4)', () => {
    const raw = Buffer.from([0, 100, 200, 50, 25]);
    const dec = decodePng(rawPng(2, 1, 8, 4, 0, raw));
    assert.deepEqual(Array.from(dec.data), [100, 100, 100, 200, 50, 50, 50, 25]);
  });
  await test('PNG 解码拒绝非 PNG 签名 / 截断 / CRC 损坏', () => {
    assert.throws(() => decodePng(Buffer.from('not-a-png-file')), /签名/);
    const ok = encodePng(patternImage(8, 8));
    const truncated = ok.subarray(0, ok.length - 12);
    assert.throws(() => decodePng(truncated), /IEND|越界|截断/);
    const badCrc = Buffer.from(ok);
    badCrc[badCrc.length - 1] ^= 0xff;
    assert.throws(() => decodePng(badCrc), /CRC/);
    const tooShort = ok.subarray(0, 30);
    assert.throws(() => decodePng(tooShort), /越界|截断|IDAT|IEND/);
  });
  await test('PNG 解码对 16-bit / 调色板 / 隔行格式给出明确不支持错误', () => {
    assert.throws(() => decodePng(rawPng(1, 1, 16, 2, 0, Buffer.alloc(1))), /8-bit|位深/);
    assert.throws(() => decodePng(rawPng(1, 1, 8, 3, 0, Buffer.alloc(1))), /colorType/);
    assert.throws(() => decodePng(rawPng(1, 1, 8, 2, 1, Buffer.alloc(1))), /隔行/);
  });
  await test('encodePng 拒绝错误像素长度与非法过滤器类型', () => {
    assert.throws(() => encodePng({ width: 2, height: 2, data: new Uint8Array(8) }), /长度/);
    assert.throws(() => encodePng(solidImage(2, 2, [1, 2, 3, 255]), { filterType: 7 as any }), /过滤器/);
  });

  await test('逐像素比较: 相同图像通过 (差异 0、SSIM=1)', () => {
    const img = patternImage(32, 24);
    const cmp = compareRgba(img, img);
    assert.equal(cmp.comparable, true);
    assert.equal(cmp.passed, true);
    assert.equal(cmp.differingPixels, 0);
    assert.equal(cmp.pixelDiffRatio, 0);
    assert.equal(cmp.ssim, 1);
    assert.equal(cmp.meanAbsError, 0);
    assert.equal(cmp.maxChannelDelta, 0);
    assert.deepEqual(cmp.reasons, []);
  });
  await test('逐像素比较: 约 1% 区域改动被检出并判失败', () => {
    const base = solidImage(128, 80, [120, 130, 140, 255]);
    const changed = withRect(base, 20, 20, 10, 10, [255, 0, 255, 255]);
    const cmp = compareRgba(base, changed);
    assert.equal(cmp.totalPixels, 10240);
    assert.equal(cmp.differingPixels, 100);
    assertClose(cmp.pixelDiffRatio, 100 / 10240, 1e-5, 'pixelDiffRatio');
    assertClose(cmp.pixelDiffPct, (100 / 10240) * 100, 1e-3, 'pixelDiffPct');
    assert.equal(cmp.comparable, true);
    assert.equal(cmp.passed, false);
    assert.ok(cmp.reasons.includes('pixel-diff-ratio-exceeded'), `reasons=${cmp.reasons.join(',')}`);
    assert.ok(cmp.ssim < 1 && cmp.ssim < DEFAULT_VISUAL_THRESHOLDS.minSsim, `ssim=${cmp.ssim}`);
    assert.ok(cmp.reasons.includes('ssim-below-min'));
    assert.ok(cmp.worstBlockSsim < 1);
  });
  await test('逐像素比较: 同文件大小但像素不同的 PNG 仍被判失败 (非文件大小比较)', () => {
    const a = solidImage(32, 32, [10, 20, 30, 255]);
    const b = withRect(a, 0, 0, 16, 32, [200, 150, 100, 255]);
    const pngA = encodePng(a);
    const pngFirstHalf = encodePng(b);
    const c = solidImage(32, 32, [200, 150, 100, 255]);
    const pngC = encodePng(c);
    assert.equal(pngA.length, pngC.length, '两块纯色 PNG 编码后字节数应相同');
    assert.notEqual(Buffer.compare(pngA, pngC), 0);
    const cmp = comparePngBuffers(pngA, pngC);
    assert.equal(cmp.passed, false);
    assert.ok(cmp.differingPixels > 0);
    const cmpHalf = comparePngBuffers(pngA, pngFirstHalf);
    assert.equal(cmpHalf.passed, false);
  });
  await test('逐像素比较: 单通道容差内的小差异被容忍，收紧阈值后可检出', () => {
    const base = solidImage(128, 80, [120, 130, 140, 255]);
    const tiny = withRect(base, 20, 20, 10, 10, [123, 133, 143, 255]);
    const cmpDefault = compareRgba(base, tiny);
    assert.equal(cmpDefault.differingPixels, 0);
    assert.equal(cmpDefault.maxChannelDelta, 3);
    assert.equal(cmpDefault.passed, true);
    const cmpStrict = compareRgba(base, tiny, { pixelThreshold: 2 });
    assert.equal(cmpStrict.differingPixels, 100);
    assert.equal(cmpStrict.passed, false);
    assert.ok(cmpStrict.reasons.includes('pixel-diff-ratio-exceeded'));
  });
  await test('逐像素比较: Alpha 通道差异也计入', () => {
    const base = solidImage(64, 64, [100, 100, 100, 255]);
    const changed = withRect(base, 0, 0, 8, 8, [100, 100, 100, 128]);
    const cmp = compareRgba(base, changed, { pixelThreshold: 0, maxDiffRatio: 0.005, minSsim: 0 });
    assert.equal(cmp.differingPixels, 64);
    assert.equal(cmp.passed, false);
    assert.ok(cmp.reasons.includes('pixel-diff-ratio-exceeded'));
  });
  await test('逐像素比较: 尺寸不一致直接不可比失败', () => {
    const a = solidImage(16, 16, [1, 2, 3, 255]);
    const b = solidImage(20, 16, [1, 2, 3, 255]);
    const cmp = compareRgba(a, b);
    assert.equal(cmp.comparable, false);
    assert.equal(cmp.passed, false);
    assert.deepEqual(cmp.reasons, ['dimensions-differ']);
    assert.equal(cmp.width, 20);
    assert.equal(cmp.baselineWidth, 16);
  });
  await test('SSIM 单调性: 相同=1 > 局部改动 > 全图强噪声', () => {
    const base = patternImage(64, 64);
    const localized = withRect(base, 8, 8, 6, 6, [0, 0, 0, 255]);
    const noisy = patternImage(64, 64);
    const nd = noisy.data;
    for (let i = 0; i < nd.length; i += 4) {
      nd[i] = 255 - nd[i];
      nd[i + 1] = (nd[i + 1] + 97) & 255;
      nd[i + 2] = 255 - nd[i + 2];
    }
    const cmpLocal = compareRgba(base, localized, { maxDiffRatio: 1, minSsim: 0 });
    const cmpNoisy = compareRgba(base, noisy, { maxDiffRatio: 1, minSsim: 0 });
    assert.ok(cmpLocal.ssim < 1, `local ssim=${cmpLocal.ssim}`);
    assert.ok(cmpNoisy.ssim < cmpLocal.ssim, `noisy ${cmpNoisy.ssim} should < local ${cmpLocal.ssim}`);
    assert.ok(cmpLocal.ssim > 0.9, `local ssim=${cmpLocal.ssim}`);
  });
  await test('差异图只把超容差像素标红，其余为暗化灰度并可 PNG 往返', () => {
    const base = solidImage(32, 24, [100, 120, 140, 255]);
    const changed = withRect(base, 4, 4, 6, 6, [255, 255, 255, 255]);
    const diff = makeDiffImage(base, changed, 8);
    assert.ok(diff);
    assert.equal(diff!.width, 32);
    assert.equal(diff!.height, 24);
    const pIn = (4 * 32 + 4) * 4;
    const pOut = (0 * 32 + 0) * 4;
    assert.deepEqual(Array.from(diff!.data.subarray(pIn, pIn + 4)), [255, 48, 48, 255]);
    assert.notDeepEqual(Array.from(diff!.data.subarray(pOut, pOut + 4)), [255, 48, 48, 255]);
    const round = decodePng(encodePng(diff!));
    assert.deepEqual(Array.from(round.data), Array.from(diff!.data));
    assert.equal(makeDiffImage(base, solidImage(10, 10, [0, 0, 0, 255]), 8), null);
  });
  await test('视觉阈值校验: 非法 pixelThreshold / maxDiffRatio / minSsim 抛错', () => {
    assert.throws(() => normalizeVisualThresholds({ pixelThreshold: -1 }), /pixelThreshold/);
    assert.throws(() => normalizeVisualThresholds({ maxDiffRatio: 2 }), /maxDiffRatio/);
    assert.throws(() => normalizeVisualThresholds({ minSsim: 1.5 }), /minSsim/);
  });

  console.log('[platform-gates-selftest] 真实帧间隔统计与性能门禁');
  await test('最近秩百分位: 1..100 的 P50=50 / P95=95 / P99=99 / P100=100', () => {
    const sorted = Array.from({ length: 100 }, (_, i) => i + 1);
    assert.equal(percentileNearestRank(sorted, 0.5), 50);
    assert.equal(percentileNearestRank(sorted, 0.95), 95);
    assert.equal(percentileNearestRank(sorted, 0.99), 99);
    assert.equal(percentileNearestRank(sorted, 1), 100);
    assert.throws(() => percentileNearestRank([], 0.5), /空样本/);
    assert.throws(() => percentileNearestRank([1], 0), /\(0,1\]/);
  });
  await test('computeFrameStats: 120 帧 × 6.944ms → 约 144fps，慢帧 0，含 P90/P95/P99', () => {
    const stats = computeFrameStats(Array.from({ length: 120 }, () => 6.944));
    assert.equal(stats.samples, 120);
    assertClose(stats.durationMs, 120 * 6.944, 0.01);
    assertClose(stats.fps, 144, 0.1, 'fps');
    assertClose(stats.fpsTypical, 144.01, 0.05, 'fpsTypical');
    assertClose(stats.avg, 6.944, 0.001);
    assertClose(stats.p50, 6.944, 0.001);
    assertClose(stats.p90, 6.944, 0.001);
    assertClose(stats.p95, 6.944, 0.001);
    assertClose(stats.p99, 6.944, 0.001);
    assert.equal(stats.slowOver33Ms, 0);
    assert.equal(stats.severeOver100Ms, 0);
    assert.equal(stats.slowOver33Pct, 0);
  });
  await test('computeFrameStats: 混入 50/120ms 卡顿 → FPS 下降、P90/P95/P99/慢帧计数反映真实尾部', () => {
    const intervals = [...Array.from({ length: 95 }, () => 7), ...Array.from({ length: 4 }, () => 50), 120];
    const stats = computeFrameStats(intervals);
    assertClose(stats.fps, 100 / 0.985, 0.05, 'fps');
    assertClose(stats.fpsTypical, 142.86, 0.01, 'fpsTypical');
    assert.equal(stats.durationMs, 985);
    assert.equal(stats.p50, 7);
    assert.equal(stats.p90, 7);
    assert.equal(stats.p95, 7);
    assert.equal(stats.p99, 50);
    assert.equal(stats.max, 120);
    assert.equal(stats.slowOver33Ms, 5);
    assert.equal(stats.severeOver100Ms, 1);
    assertClose(stats.slowOver33Pct, 5, 0.001);
  });
  await test('computeFrameStats: 空/零/负/NaN 间隔抛错', () => {
    assert.throws(() => computeFrameStats([]), /为空/);
    assert.throws(() => computeFrameStats([7, 0]), /非法/);
    assert.throws(() => computeFrameStats([7, -1]), /非法/);
    assert.throws(() => computeFrameStats([7, Number.NaN]), /非法/);
    assert.throws(() => computeFrameStats([7, Number.POSITIVE_INFINITY]), /非法/);
  });
  await test('性能门禁: 健康硬件 GPU + 基线内 → 通过', () => {
    const ev = evaluatePerfGate({ measurement: baseMeasurement(), baseline: baseBaseline() });
    assert.equal(ev.passed, true);
    assert.equal(ev.verdict, 'pass');
    assert.deepEqual(ev.reasons, []);
    assert.ok(ev.checks.every((c) => c.status === 'pass'));
    const ids = ev.checks.map((c) => c.id);
    for (const id of [
      'frames-complete',
      'hardware-gpu',
      'fps-min',
      'p95-max',
      'baseline-compatible',
      'baseline-fps',
      'baseline-p90',
    ]) {
      assert.ok(ids.includes(id), `缺少检查项 ${id}`);
    }
  });
  await test('性能门禁: 注入每帧卡顿 (约 17fps / P50≈P90≈P95=60ms) → 绝对与基线检查全部失败', () => {
    const ev = evaluatePerfGate({
      measurement: baseMeasurement({
        fps: 18,
        fpsTypical: 16.67,
        frameTime: makeFrameTime({ p50: 60, p90: 60, p95: 60, p99: 70, max: 120 }),
      }),
      baseline: baseBaseline(),
    });
    assert.equal(ev.passed, false);
    assert.equal(ev.verdict, 'fail');
    for (const reason of ['fps-below-min', 'p95-above-max', 'baseline-fps-regression', 'baseline-p90-regression']) {
      assert.ok(ev.reasons.includes(reason), `缺少失败原因 ${reason} (实际 ${ev.reasons.join(',')})`);
    }
  });
  await test('性能门禁: 外部瞬时卡顿 (平均 FPS 71 但典型节拍稳定且 P95<=50/P99 仅记录) → 不误杀', () => {
    const ev = evaluatePerfGate({
      measurement: baseMeasurement({
        fps: 71.11,
        fpsTypical: 142.86,
        frameTime: makeFrameTime({ p50: 7.0, p90: 7.1, p95: 20.8, p99: 194.4, max: 347.3 }),
      }),
      baseline: baseBaseline(),
    });
    assert.equal(ev.passed, true, ev.reasons.join(','));
    assert.equal(ev.verdict, 'pass');
  });
  await test('性能门禁: 系统性变慢 (Mean 14ms→约71fps 但典型节拍 P50=14ms 回退 >20%) → 基线检查失败', () => {
    const ev = evaluatePerfGate({
      measurement: baseMeasurement({
        fps: 71.4,
        fpsTypical: 71.43,
        frameTime: makeFrameTime({ avg: 14, p50: 14, p90: 14.1, p95: 15, p99: 18 }),
      }),
      baseline: baseBaseline(),
    });
    assert.equal(ev.passed, false);
    assert.equal(ev.verdict, 'fail');
    assert.deepEqual(ev.reasons, ['baseline-fps-regression', 'baseline-p90-regression']);
    assert.ok(ev.checks.find((c) => c.id === 'fps-min')?.status === 'pass');
    assert.ok(ev.checks.find((c) => c.id === 'p95-max')?.status === 'pass');
  });
  await test('性能门禁: 平均 FPS 45 低于 50 下限即失败 (即使基线更低且帧时稳健)', () => {
    const ev = evaluatePerfGate({
      measurement: baseMeasurement({
        fps: 45,
        fpsTypical: 44,
        frameTime: makeFrameTime({ p50: 22.7, p90: 23, p95: 25, p99: 26 }),
      }),
      baseline: baseBaseline({ fps: 40, frameTime: { p50: 25, p90: 25, p95: 25, p99: 25 } }),
    });
    assert.equal(ev.passed, false);
    assert.deepEqual(ev.reasons, ['fps-below-min']);
  });
  await test('性能门禁: 首次无基线 → 判定 missing-baseline 且不通过', () => {
    const ev = evaluatePerfGate({ measurement: baseMeasurement(), baseline: null });
    assert.equal(ev.passed, false);
    assert.equal(ev.verdict, 'missing-baseline');
    assert.deepEqual(ev.reasons, ['baseline-missing']);
    assert.equal(ev.checks.find((c) => c.id === 'baseline-available')?.status, 'fail');
    const noReq = evaluatePerfGate({ measurement: baseMeasurement(), baseline: null, requireBaseline: false });
    assert.equal(noReq.passed, true);
  });
  await test('性能门禁: 比基线更快不失败 (无绝对值对称惩罚)', () => {
    const ev = evaluatePerfGate({
      measurement: baseMeasurement({
        fps: 143,
        fpsTypical: 144.93,
        frameTime: makeFrameTime({ p50: 6.9, p90: 7.0, p95: 7.2, p99: 7.4 }),
      }),
      baseline: baseBaseline({ fps: 100, frameTime: { p50: 10, p90: 12, p95: 12, p99: 12 } }),
    });
    assert.equal(ev.passed, true, ev.reasons.join(','));
  });
  await test('性能门禁: 相对基线容差边界 (典型 FPS -20%、P90 +20%/+5ms 下限)', () => {
    const b = baseBaseline({ fps: 100, frameTime: { p50: 10, p90: 10, p95: 10, p99: 10 } });
    const ok = evaluatePerfGate({
      measurement: baseMeasurement({
        fps: 100,
        fpsTypical: 80.5,
        frameTime: makeFrameTime({ p50: 12.42, p90: 14.5, p95: 20, p99: 25 }),
      }),
      baseline: b,
    });
    assert.equal(ok.passed, true, ok.reasons.join(','));
    const fpsRegress = evaluatePerfGate({
      measurement: baseMeasurement({
        fps: 100,
        fpsTypical: 79.9,
        frameTime: makeFrameTime({ p50: 12.5, p90: 14.5, p95: 20, p99: 25 }),
      }),
      baseline: b,
    });
    assert.equal(fpsRegress.passed, false);
    assert.deepEqual(fpsRegress.reasons, ['baseline-fps-regression']);
    const p90Regress = evaluatePerfGate({
      measurement: baseMeasurement({
        fps: 100,
        fpsTypical: 80.5,
        frameTime: makeFrameTime({ p50: 12.42, p90: 15.1, p95: 20, p99: 25 }),
      }),
      baseline: b,
    });
    assert.equal(p90Regress.passed, false);
    assert.deepEqual(p90Regress.reasons, ['baseline-p90-regression']);
  });
  await test('性能门禁: 低基线 P90 时有 +5ms 绝对兜底，避免尾延迟噪声误报', () => {
    const b = baseBaseline({ fps: 140, frameTime: { p50: 6.9, p90: 6, p95: 7, p99: 7 } });
    const ok = evaluatePerfGate({
      measurement: baseMeasurement({
        fps: 140,
        fpsTypical: 140,
        frameTime: makeFrameTime({ p50: 7.14, p90: 10.9, p95: 12, p99: 15 }),
      }),
      baseline: b,
    });
    assert.equal(ok.passed, true, ok.reasons.join(','));
    const bad = evaluatePerfGate({
      measurement: baseMeasurement({
        fps: 140,
        fpsTypical: 140,
        frameTime: makeFrameTime({ p50: 7.14, p90: 11.2, p95: 12, p99: 15 }),
      }),
      baseline: b,
    });
    assert.equal(bad.passed, false);
    assert.deepEqual(bad.reasons, ['baseline-p90-regression']);
  });
  await test('性能门禁: 采样帧数不足 → frames-incomplete 失败', () => {
    const ev = evaluatePerfGate({
      measurement: baseMeasurement({ frames: 199 }),
      baseline: baseBaseline(),
    });
    assert.equal(ev.passed, false);
    assert.ok(ev.reasons.includes('frames-incomplete'));
    assert.equal(ev.verdict, 'fail');
  });
  await test('性能门禁: 软件/未知渲染器 (即使 FPS 很高) → renderer-not-hardware 失败', () => {
    const soft = evaluatePerfGate({
      measurement: baseMeasurement({
        fps: 200,
        fpsTypical: 200,
        frameTime: makeFrameTime({ p50: 5, p90: 5, p95: 5, p99: 5 }),
        gpu: { rendererClass: 'software', renderer: 'ANGLE (Google, SwiftShader Device)' },
      }),
      baseline: baseBaseline(),
    });
    assert.equal(soft.passed, false);
    assert.ok(soft.reasons.includes('renderer-not-hardware'));
    const unknown = evaluatePerfGate({
      measurement: baseMeasurement({ gpu: { rendererClass: 'unknown', renderer: '(WebGL unavailable)' } }),
      baseline: baseBaseline(),
    });
    assert.equal(unknown.passed, false);
    assert.ok(unknown.reasons.includes('renderer-not-hardware'));
  });
  await test('性能门禁: 基线场景或帧数不兼容 → baseline-incompatible 失败', () => {
    const wrongSeat = evaluatePerfGate({
      measurement: baseMeasurement(),
      baseline: baseBaseline({ url: 'http://127.0.0.1:19999/game.html?seat=1&name=PerfTest&dbg=1' }),
    });
    assert.equal(wrongSeat.passed, false);
    assert.deepEqual(wrongSeat.reasons, ['baseline-incompatible']);
    const wrongFrames = evaluatePerfGate({
      measurement: baseMeasurement(),
      baseline: baseBaseline({ framesRequested: 100 }),
    });
    assert.equal(wrongFrames.passed, false);
    assert.deepEqual(wrongFrames.reasons, ['baseline-incompatible']);
  });
  await test('性能门禁: 基线数值非法 (缺 P50/P90) → baseline-invalid 失败', () => {
    const ev = evaluatePerfGate({
      measurement: baseMeasurement(),
      baseline: baseBaseline({ frameTime: { p50: 0, p90: 7, p95: 7, p99: 7 } }),
    });
    assert.equal(ev.passed, false);
    assert.deepEqual(ev.reasons, ['baseline-invalid']);
  });
  await test('性能阈值校验: 非法 fpsMin/p95MaxMs/负容差抛错；默认 fpsMin=50/p95=50ms', () => {
    assert.throws(() => normalizePerfThresholds({ fpsMin: 0 }), /fpsMin/);
    assert.throws(() => normalizePerfThresholds({ p95MaxMs: -1 }), /p95MaxMs/);
    assert.throws(() => normalizePerfThresholds({ baselineFpsTolPct: -5 }), /baselineFpsTolPct/);
    assert.throws(() => normalizePerfThresholds({ baselineP90TolPct: -1 }), /baselineP90TolPct/);
    assert.throws(() => normalizePerfThresholds({ baselineP90FloorMs: -1 }), /baselineP90FloorMs/);
    assert.equal(normalizePerfThresholds().fpsMin, DEFAULT_PERF_THRESHOLDS.fpsMin);
    assert.equal(normalizePerfThresholds().fpsMin, 50);
    assert.equal(normalizePerfThresholds().p95MaxMs, 50);
  });
  await test('场景键: 忽略主机/端口差异，保留 pathname+query 差异', () => {
    assert.equal(
      perfScenarioKey('http://localhost:18080/game.html?seat=0&name=PerfTest&dbg=1'),
      perfScenarioKey('http://127.0.0.1:19999/game.html?seat=0&name=PerfTest&dbg=1')
    );
    assert.notEqual(
      perfScenarioKey('http://localhost:18080/game.html?seat=0&name=PerfTest&dbg=1'),
      perfScenarioKey('http://localhost:18080/game.html?seat=1&name=PerfTest&dbg=1')
    );
    assert.equal(perfScenarioKey('not a url'), 'not a url');
  });

  console.log('[platform-gates-selftest] 公共工具与浏览器探测');
  await test('classifyRenderer: NVIDIA D3D11=硬件; SwiftShader/llvmpipe/WARP/Basic Render=软件; 空=unknown', () => {
    assert.equal(
      classifyRenderer(
        'Google Inc. (NVIDIA) | ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002560) Direct3D11 vs_5_0 ps_5_0, D3D11)'
      ),
      'hardware'
    );
    assert.equal(
      classifyRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)'),
      'software'
    );
    assert.equal(classifyRenderer('Mesa/X.org | llvmpipe (LLVM 15.0.7, 256 bits)'), 'software');
    assert.equal(classifyRenderer('Microsoft | Microsoft Basic Render Driver'), 'software');
    assert.equal(
      classifyRenderer('ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)'),
      'software'
    );
    assert.equal(classifyRenderer(''), 'unknown');
    assert.equal(classifyRenderer('(WebGL unavailable)'), 'unknown');
  });
  await test('ensureDbgParam: 游戏 URL 自动补 dbg=1，已有 dbg 参数保持不变，非法 URL 原样返回', () => {
    assert.equal(
      ensureDbgParam('http://localhost:18081/game.html?seat=0&name=VisualTest'),
      'http://localhost:18081/game.html?seat=0&name=VisualTest&dbg=1'
    );
    assert.equal(
      ensureDbgParam('http://localhost:18081/game.html?dbg=0&seat=0'),
      'http://localhost:18081/game.html?dbg=0&seat=0'
    );
    assert.equal(ensureDbgParam('not a url'), 'not a url');
  });
  await test('严格浏览器策略: 默认严格；REQUIRE_CHROME=1 严格；仅显式 0/ALLOW_MISSING_BROWSER=1 宽松', () => {
    assert.equal(strictBrowserRequired({}), true);
    assert.equal(strictBrowserRequired({ REQUIRE_CHROME: '1' }), true);
    assert.equal(strictBrowserRequired({ REQUIRE_CHROME: '0' }), false);
    assert.equal(strictBrowserRequired({ ALLOW_MISSING_BROWSER: '1' }), false);
    assert.equal(strictBrowserRequired({ REQUIRE_CHROME: '1', ALLOW_MISSING_BROWSER: '1' }), true);
    assert.equal(softwareGlRequested({}), false);
    assert.equal(softwareGlRequested({ PERF_SOFTWARE: '1' }), true);
    assert.equal(envNumber(undefined, 5, 'X'), 5);
    assert.equal(envNumber('12.5', 5, 'X'), 12.5);
    assert.throws(() => envNumber('abc', 5, 'X'), /X=abc/);
  });
  await test('_chrome 候选: Windows 含 Edge x86/x64/用户级与 Chrome x86/x64，macOS/Linux 含常见路径', () => {
    const env = {
      LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
      PROGRAMFILES: 'C:\\Program Files',
      'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
    } as unknown as NodeJS.ProcessEnv;
    const win = systemCandidates(env, 'win32');
    assert.ok(
      win.some((p) => p.toLowerCase().endsWith('microsoft\\edge\\application\\msedge.exe') && p.includes('(x86)'))
    );
    assert.ok(
      win.some(
        (p) => p.toLowerCase().endsWith('microsoft\\edge\\application\\msedge.exe') && p.includes('Program Files\\')
      )
    );
    assert.ok(
      win.some((p) => p.toLowerCase().endsWith('microsoft\\edge\\application\\msedge.exe') && p.includes('AppData'))
    );
    assert.ok(
      win.some((p) => p.toLowerCase().endsWith('google\\chrome\\application\\chrome.exe') && p.includes('(x86)'))
    );
    assert.ok(
      win.some(
        (p) => p.toLowerCase().endsWith('google\\chrome\\application\\chrome.exe') && p.includes('Program Files\\')
      )
    );
    const mac = systemCandidates({}, 'darwin');
    assert.ok(mac.some((p) => p.includes('Google Chrome.app')));
    assert.ok(mac.some((p) => p.includes('Microsoft Edge.app')));
    const linux = systemCandidates({}, 'linux');
    assert.ok(linux.includes('/usr/bin/google-chrome'));
    assert.ok(linux.includes('/usr/bin/microsoft-edge'));
  });
  await test('_chrome 来源识别与显式无效 CHROME_PATH 不回退', async () => {
    assert.equal(browserKind('C:\\x\\msedge.exe'), 'edge');
    assert.equal(browserKind('/usr/bin/google-chrome'), 'chrome');
    assert.equal(browserKind('/usr/bin/chromium'), 'chromium');
    assert.equal(browserKind('/opt/weird'), 'unknown');
    const ok = await findChromeInfo({ CHROME_PATH: process.execPath });
    assert.equal(ok.path, process.execPath);
    assert.equal(ok.source, 'CHROME_PATH');
    const missing = await findChromeInfo({ CHROME_PATH: 'Z:\\definitely-missing\\chrome.exe' });
    assert.equal(missing.path, null);
    assert.ok(String(missing.reason || '').includes('CHROME_PATH'));
  });

  console.log(`\n[platform-gates-selftest] ${passedCount} 项通过, ${failures.length} 项失败`);
  if (failures.length > 0) {
    for (const f of failures) console.error('  FAIL: ' + f);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[platform-gates-selftest] 异常:', err);
  process.exit(1);
});

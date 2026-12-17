#!/usr/bin/env node
/**
 * 性能基线测试脚本
 * 用法: node scripts/perf-bench.mjs [url] [frames]
 * 默认: http://localhost:8080/game.html?seat=0&name=PerfTest 1000帧
 *
 * 输出: P50/P99 帧时间 + 内存占用 + 与基线对比
 * 依赖: puppeteer (npm install --save-dev puppeteer)
 *
 * CI 集成: 在 CI 中运行此脚本, 与 perf-baseline.json 对比,
 * 若 P99 帧时间超过基线 120% 则标记为 FAIL
 */
'use strict';

const GAME_URL = process.argv[2] || 'http://localhost:8080/game.html?seat=0&name=PerfTest';
const FRAMES = parseInt(process.argv[3] || '1000', 10);
const BASELINE_FILE = 'perf-baseline.json';

async function main() {
  // Chrome 探测在动态 import puppeteer 之前: 没有浏览器时打印清晰跳过原因并以 0 退出
  // (CI 设置 REQUIRE_CHROME=1 则视为失败, 不会静默放过性能门禁)
  const { requireChromeOrSkip } = await import('./_chrome.mjs');
  const chrome = await requireChromeOrSkip({ requireChrome: process.env.REQUIRE_CHROME === '1' });
  let browser;
  try {
    const puppeteer = (await import('puppeteer')).default;
    browser = await puppeteer.launch({
      executablePath: chrome,
      headless: true as any,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
      ],
    });
  } catch (e: any) {
    console.error('Puppeteer 启动失败 (依赖已安装但浏览器不可用?)');
    console.error('错误:', e.message);
    process.exit(2);
  }

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });

  // 收集性能数据
  const frameTimes = [];
  let lastFrameTime = 0;

  await page.evaluateOnNewDocument(() => {
    (window as any).__perfData = { frameTimes: [], memorySnapshots: [] };
    let prevTimestamp = 0;
    let frameCount = 0;
    const originalRAF = window.requestAnimationFrame;
    window.requestAnimationFrame = function (cb) {
      return originalRAF.call(window, (timestamp) => {
        if (prevTimestamp > 0) {
          const dt = timestamp - prevTimestamp;
          (window as any).__perfData.frameTimes.push(dt);
        }
        prevTimestamp = timestamp;
        frameCount++;
        // 每 100 帧采样一次内存
        if (frameCount % 100 === 0 && (performance as any).memory) {
          (window as any).__perfData.memorySnapshots.push({
            frame: frameCount,
            usedJSHeapSize: (performance as any).memory.usedJSHeapSize,
            totalJSHeapSize: (performance as any).memory.totalJSHeapSize,
          });
        }
        cb(timestamp);
      });
    };
  });

  console.log(`[perf-bench] 加载 ${GAME_URL}`);
  await page.goto(GAME_URL, { waitUntil: 'networkidle2', timeout: 30000 });

  console.log(`[perf-bench] 等待 ${FRAMES} 帧采样...`);
  // 等待 FRAMES 帧完成 (每帧 ~16ms, 1000帧 ≈ 16s)
  await new Promise((resolve) => setTimeout(resolve, (FRAMES * 16) / 60 + 5000));

  const perfData = await page.evaluate(() => (window as any).__perfData);
  await browser.close();

  if (perfData.frameTimes.length === 0) {
    console.error('[perf-bench] 未收集到帧数据');
    process.exit(1);
  }

  // 统计
  const times = perfData.frameTimes.sort((a: any, b: any) => a - b);
  const sum = times.reduce((a: number, b: number) => a + b, 0);
  const avg = sum / times.length;
  const p50 = times[Math.floor(times.length * 0.5)];
  const p99 = times[Math.floor(times.length * 0.99)];
  const min = times[0];
  const max = times[times.length - 1];
  const slowFrames = times.filter((t: any) => t > 33).length; // >33ms = 低于30fps
  const verySlowFrames = times.filter((t: any) => t > 100).length; // >100ms = 严重卡顿

  const result = {
    url: GAME_URL,
    frames: times.length,
    timestamp: new Date().toISOString(),
    frameTime: {
      avg: parseFloat(avg.toFixed(2)),
      p50: parseFloat(p50.toFixed(2)),
      p99: parseFloat(p99.toFixed(2)),
      min: parseFloat(min.toFixed(2)),
      max: parseFloat(max.toFixed(2)),
    },
    fps: parseFloat((1000 / avg).toFixed(1)),
    slowFrames: { '>33ms': slowFrames, '>100ms': verySlowFrames },
    memory:
      perfData.memorySnapshots.length > 0
        ? {
            first: perfData.memorySnapshots[0],
            last: perfData.memorySnapshots[perfData.memorySnapshots.length - 1],
            growth:
              perfData.memorySnapshots[perfData.memorySnapshots.length - 1].usedJSHeapSize -
              perfData.memorySnapshots[0].usedJSHeapSize,
          }
        : null,
  };

  console.log('\n============================================================');
  console.log('  性能基线测试结果');
  console.log('============================================================');
  console.log(`  URL:        ${GAME_URL}`);
  console.log(`  帧数:       ${result.frames}`);
  console.log(`  平均帧时:   ${result.frameTime.avg}ms`);
  console.log(`  P50 帧时:   ${result.frameTime.p50}ms`);
  console.log(`  P99 帧时:   ${result.frameTime.p99}ms`);
  console.log(`  最小帧时:   ${result.frameTime.min}ms`);
  console.log(`  最大帧时:   ${result.frameTime.max}ms`);
  console.log(`  平均 FPS:   ${result.fps}`);
  console.log(
    `  慢帧(>33ms): ${result.slowFrames['>33ms']} (${((result.slowFrames['>33ms'] / result.frames) * 100).toFixed(1)}%)`
  );
  console.log(`  严重卡顿(>100ms): ${result.slowFrames['>100ms']}`);
  if (result.memory) {
    console.log(`  内存增长:   ${(result.memory.growth / 1024 / 1024).toFixed(2)} MB`);
  }
  console.log('============================================================\n');

  // 与基线对比
  const fs = await import('node:fs');
  let baseline = null;
  try {
    baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf-8'));
  } catch {
    // 无基线文件
  }

  if (baseline) {
    console.log('[perf-bench] 与基线对比:');
    const p99Delta = (((result.frameTime.p99 - baseline.frameTime.p99) / baseline.frameTime.p99) * 100).toFixed(1);
    const p50Delta = (((result.frameTime.p50 - baseline.frameTime.p50) / baseline.frameTime.p50) * 100).toFixed(1);
    console.log(`  P50: ${result.frameTime.p50}ms vs ${baseline.frameTime.p50}ms (${p50Delta}%)`);
    console.log(`  P99: ${result.frameTime.p99}ms vs ${baseline.frameTime.p99}ms (${p99Delta}%)`);
    if (Math.abs(parseFloat(p99Delta)) > 20) {
      console.log(`  ⚠️  P99 帧时偏差超过 20%, 需排查性能回归`);
      process.exit(1);
    }
    console.log('  ✅ 性能基线对比通过');
  } else {
    console.log(`[perf-bench] 未找到基线文件 ${BASELINE_FILE}, 将当前结果保存为新基线`);
    fs.writeFileSync(BASELINE_FILE, JSON.stringify(result, null, 2));
    console.log(`[perf-bench] 基线已保存到 ${BASELINE_FILE}`);
  }

  // 保存详细结果
  fs.writeFileSync('perf-result.json', JSON.stringify(result, null, 2));
  console.log(`[perf-bench] 详细结果已保存到 perf-result.json`);

  process.exit(0);
}

main().catch((e) => {
  console.error('perf-bench 异常:', e);
  process.exit(2);
});

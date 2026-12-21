#!/usr/bin/env node
// ============================================================
// scripts/gates/fix-platform-browser-coverage.mjs — PERF-04 客户端浏览器侧覆盖采集 (V8 CDP)
// ------------------------------------------------------------
// 背景: c8/Node 单测只能统计服务端/内核与纯函数模块；客户端场景/交互/渲染从未被
// 纳入覆盖率，整体百分比会掩盖客户端盲区。本脚本用真实 Chromium(Edge/Chrome) +
// CDP Profiler.startPreciseCoverage 在 NODE_ENV=test 页面 (未压缩的 /src/*.ts 转译
// 脚本) 上采集客户端实际执行的 V8 function/range 覆盖，作为与 Node 覆盖率并列的
// 独立口径，而不是把两种度量拼成一个数字。
//
// 口径与限制 (同时写入 summary):
//   - 统计对象是浏览器实际加载的已转译 JS 脚本 (URL 为 /src/*、/lib/*、/proto/*),
//     不是 TypeScript 源行映射; functions/ranges 为 V8 原始函数/块范围覆盖；
//   - 仅 3 个冒烟场景: lobby 大厅 / game 联机等待页 / game 单机自动开局发牌约 7s；
//     不等同于全量客户端测试套件覆盖率，不覆盖全部交互分支/动画/回放页/异常路径；
//   - 同一 URL 跨场景按 V8 range 取并集 (函数按名称+范围键)，依赖 (/node_modules)
//     只汇总脚本数不逐文件计入；
//   - 每场景启动新页面/浏览器上下文, 保存原始 app scriptCoverage 到 raw/ 供核查。
//
// 用法: npm run test:coverage:browser (或 node scripts/gates/fix-platform-browser-coverage.mjs)
// 产物: test-results/platform-gates/browser-coverage/ (或 BROWSER_COVERAGE_OUT_DIR)
// 退出码: 0 采集完成并写出报告; 1 浏览器不可用/采集失败; 2 服务端/配置失败
// ============================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  DEFAULT_ARTIFACT_ROOT,
  ROOT,
  attachPageDiagnostics,
  launchGateBrowser,
  readGpuInfo,
  sleep,
  softwareGlRequested,
  strictBrowserRequired,
  waitForAppReady,
} from './platform-gates-common.mjs';
import { requireChromeOrSkip } from '../lib/chrome-launcher.mjs';

const OUT_DIR = path.resolve(
  process.env.BROWSER_COVERAGE_OUT_DIR || path.join(DEFAULT_ARTIFACT_ROOT, 'browser-coverage')
);
const RAW_DIR = path.join(OUT_DIR, 'raw');

const SCENARIOS = [
  { name: 'lobby', path: '/', requireScene: false, waitLoaderHidden: false, afterReadyMs: 600 },
  {
    name: 'game-online-waiting',
    path: '/game.html?seat=0&name=CoverageOnline&dbg=1',
    requireScene: true,
    waitLoaderHidden: false,
    afterReadyMs: 900,
  },
  {
    name: 'game-single-deal',
    path: '/game.html?mode=single&seat=0&name=CoverageSingle&dbg=1',
    requireScene: true,
    waitLoaderHidden: false,
    afterReadyMs: 7000,
  },
];

function getFreePort() {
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

async function waitForHealth(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return true;
    } catch {
      /* not ready */
    }
    await sleep(200);
  }
  return false;
}

function classifyUrl(rawUrl, origin) {
  try {
    const u = new URL(rawUrl);
    if (u.origin !== origin) return 'external';
    if (u.pathname.startsWith('/src/') || u.pathname.startsWith('/lib/') || u.pathname.startsWith('/proto/'))
      return 'app';
    if (u.pathname.startsWith('/node_modules/')) return 'dependency';
    return 'other';
  } catch {
    return 'external';
  }
}

function summarizeCoverageEntry(entry) {
  const fns = Array.isArray(entry.functions) ? entry.functions : [];
  const fnKeys = new Set();
  const rangeKeys = new Set();
  const coveredFnKeys = new Set();
  const coveredRangeKeys = new Set();
  for (const fn of fns) {
    const ranges = Array.isArray(fn.ranges) ? fn.ranges : [];
    const start = ranges.length ? Math.min(...ranges.map((r) => r.startOffset)) : 0;
    const end = ranges.length ? Math.max(...ranges.map((r) => r.endOffset)) : 0;
    const fnKey = `${fn.functionName || '(anonymous)'}@${start}-${end}`;
    fnKeys.add(fnKey);
    let fnCovered = false;
    for (const r of ranges) {
      const key = `${r.startOffset}-${r.endOffset}`;
      rangeKeys.add(key);
      if (r.count > 0) {
        coveredRangeKeys.add(key);
        fnCovered = true;
      }
    }
    if (fnCovered) coveredFnKeys.add(fnKey);
  }
  return { fnKeys, rangeKeys, coveredFnKeys, coveredRangeKeys };
}

function pct(covered, total) {
  return total > 0 ? Math.round((covered / total) * 10000) / 100 : 0;
}

function buildMarkdown(summary) {
  const lines = [];
  lines.push('# 客户端浏览器侧覆盖（V8 CDP Profiler，PERF-04 辅助口径）');
  lines.push('');
  lines.push(
    `生成时间：${summary.generatedAt}｜Node ${summary.environment.node}｜${summary.environment.chromeKind} / ${summary.environment.chromePath}`
  );
  lines.push('');
  lines.push(`GPU：${summary.environment.gpu.renderer} [${summary.environment.gpu.rendererClass}]`);
  lines.push('');
  lines.push('> **口径限制**：');
  for (const l of summary.limitations) lines.push(`> - ${l}`);
  lines.push('');
  lines.push('## 场景执行概况');
  lines.push('');
  lines.push(
    '| 场景 | 加载(ms) | app 脚本数 | app functions 覆盖 | app ranges 覆盖 | 依赖脚本数 | 控制台错误 | 页面异常 |'
  );
  lines.push('| --- | ---: | ---: | --- | --- | ---: | ---: | ---: |');
  for (const s of summary.scenarios) {
    const a = s.appAggregate;
    lines.push(
      `| ${s.name} | ${s.loadMs} | ${s.appScripts.length} | ${a.functionsCovered}/${a.functionsTotal} (${pct(a.functionsCovered, a.functionsTotal)}%) | ${a.rangesCovered}/${a.rangesTotal} (${pct(a.rangesCovered, a.rangesTotal)}%) | ${s.dependencyAggregate.scripts} | ${s.diagnostics.consoleErrors.length} | ${s.diagnostics.pageErrors.length} |`
    );
  }
  lines.push('');
  lines.push('## 跨 3 场景并集 — 已加载客户端模块 (app)');
  lines.push('');
  lines.push('| 模块 URL 路径 | functions 覆盖 | ranges 覆盖 | 出现场景 |');
  lines.push('| --- | --- | --- | --- |');
  for (const m of summary.aggregate.modules) {
    lines.push(
      `| ${m.path} | ${m.functionsCovered}/${m.functionsTotal} (${m.functionsPct}%) | ${m.rangesCovered}/${m.rangesTotal} (${m.rangesPct}%) | ${m.scenarios.join(', ')} |`
    );
  }
  lines.push('');
  lines.push(
    `合计：${summary.aggregate.appScriptCount} 个已加载 app 脚本；functions ${summary.aggregate.functionsCovered}/${summary.aggregate.functionsTotal} (${summary.aggregate.functionsPct}%)，ranges ${summary.aggregate.rangesCovered}/${summary.aggregate.rangesTotal} (${summary.aggregate.rangesPct}%)。`
  );
  lines.push('');
  lines.push(
    '原始 V8 scriptCoverage 见 `raw/<scenario>.json`；机器可读汇总见 `summary.json`。客户端其他未在 3 个场景加载的模块（如 replay 回放、异常/重连路径）未纳入该数字，不应外推为全客户端覆盖率。'
  );
  lines.push('');
  return lines.join('\n');
}

async function main() {
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(RAW_DIR, { recursive: true });
  const chrome = await requireChromeOrSkip({ requireChrome: strictBrowserRequired() });
  const software = softwareGlRequested(process.env);
  const port = await getFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const serverLog = path.join(OUT_DIR, 'server.log');
  const logFd = fs.openSync(serverLog, 'w');
  const recordsDir = path.join(OUT_DIR, 'records');
  fs.mkdirSync(recordsDir, { recursive: true });
  const server = spawn(process.execPath, ['server.ts'], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'test', PORT: String(port), GAME_RECORDS_DIR: recordsDir, LOG_LEVEL: 'error' },
    stdio: ['ignore', logFd, logFd],
  });
  const startedAt = Date.now();
  let browser = null;
  const scenarios = [];
  let environment = {};
  try {
    if (!(await waitForHealth(port, 25000))) {
      throw new Error(`隔离测试服务端未在 25s 内就绪 (port=${port})，见 ${serverLog}`);
    }
    const puppeteer = (await import('puppeteer')).default;
    browser = await launchGateBrowser(puppeteer, chrome, { software });
    const browserVersion = await browser.version();
    let gpu = null;
    for (const sc of SCENARIOS) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const diag = attachPageDiagnostics(page);
      try {
        await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
        const cdp = await page.createCDPSession();
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
        const t0 = Date.now();
        const url = origin + sc.path;
        await page.goto(url, { waitUntil: 'load', timeout: 90000 });
        const loadMs = Date.now() - t0;
        const ready = await waitForAppReady(page, {
          requireScene: sc.requireScene,
          waitLoaderHidden: sc.waitLoaderHidden,
          timeoutMs: 90000,
          label: `browser-coverage:${sc.name}`,
        });
        if (!gpu) gpu = { ...(await readGpuInfo(page)), softwareOptIn: software };
        await sleep(sc.afterReadyMs);
        const { result } = await cdp.send('Profiler.takePreciseCoverage');
        await cdp.send('Profiler.stopPreciseCoverage');
        await cdp.send('Profiler.disable');

        const appRaw = [];
        const appMap = new Map();
        const dep = {
          scripts: 0,
          fnKeys: new Set(),
          rangeKeys: new Set(),
          coveredFnKeys: new Set(),
          coveredRangeKeys: new Set(),
        };
        for (const entry of result || []) {
          const kind = classifyUrl(entry.url, origin);
          if (kind === 'app') {
            const s = summarizeCoverageEntry(entry);
            const pathname = new URL(entry.url).pathname;
            appRaw.push({ url: entry.url, pathname, functions: entry.functions });
            const agg = appMap.get(pathname) || {
              fnKeys: new Set(),
              rangeKeys: new Set(),
              coveredFnKeys: new Set(),
              coveredRangeKeys: new Set(),
            };
            for (const v of s.fnKeys) agg.fnKeys.add(v);
            for (const v of s.rangeKeys) agg.rangeKeys.add(v);
            for (const v of s.coveredFnKeys) agg.coveredFnKeys.add(v);
            for (const v of s.coveredRangeKeys) agg.coveredRangeKeys.add(v);
            appMap.set(pathname, agg);
          } else if (kind === 'dependency') {
            dep.scripts++;
            const s = summarizeCoverageEntry(entry);
            for (const v of s.fnKeys) dep.fnKeys.add(v);
            for (const v of s.rangeKeys) dep.rangeKeys.add(v);
            for (const v of s.coveredFnKeys) dep.coveredFnKeys.add(v);
            for (const v of s.coveredRangeKeys) dep.coveredRangeKeys.add(v);
          }
        }
        fs.writeFileSync(
          path.join(RAW_DIR, `${sc.name}.json`),
          JSON.stringify(
            {
              scenario: sc.name,
              url,
              collectedAt: new Date().toISOString(),
              note: 'V8 CDP Profiler.takePreciseCoverage 原始 app scripts (/src,/lib,/proto) 过滤结果；未包含 node_modules 依赖原始数据',
              appScripts: appRaw,
            },
            null,
            2
          )
        );
        const appScripts = [...appMap.entries()]
          .map(([pathname, a]) => ({
            path: pathname,
            functionsCovered: a.coveredFnKeys.size,
            functionsTotal: a.fnKeys.size,
            functionsPct: pct(a.coveredFnKeys.size, a.fnKeys.size),
            rangesCovered: a.coveredRangeKeys.size,
            rangesTotal: a.rangeKeys.size,
            rangesPct: pct(a.coveredRangeKeys.size, a.rangeKeys.size),
          }))
          .sort((x, y) => x.path.localeCompare(y.path));
        const appAgg = {
          functionsCovered: appScripts.reduce((n, x) => n + x.functionsCovered, 0),
          functionsTotal: appScripts.reduce((n, x) => n + x.functionsTotal, 0),
          rangesCovered: appScripts.reduce((n, x) => n + x.rangesCovered, 0),
          rangesTotal: appScripts.reduce((n, x) => n + x.rangesTotal, 0),
        };
        scenarios.push({
          name: sc.name,
          url,
          loadMs,
          readyWaitMs: ready.waitedMs,
          afterReadyMs: sc.afterReadyMs,
          appScripts,
          appAggregate: appAgg,
          dependencyAggregate: {
            scripts: dep.scripts,
            functionsCovered: dep.coveredFnKeys.size,
            functionsTotal: dep.fnKeys.size,
            functionsPct: pct(dep.coveredFnKeys.size, dep.fnKeys.size),
            rangesCovered: dep.coveredRangeKeys.size,
            rangesTotal: dep.rangeKeys.size,
            rangesPct: pct(dep.coveredRangeKeys.size, dep.rangeKeys.size),
          },
          diagnostics: diag,
          rawFile: path.join('raw', `${sc.name}.json`),
        });
        console.log(
          `[browser-coverage] ${sc.name}: app scripts=${appScripts.length}, functions ${appAgg.functionsCovered}/${appAgg.functionsTotal}, ranges ${appAgg.rangesCovered}/${appAgg.rangesTotal}, deps=${dep.scripts}, consoleErrors=${diag.consoleErrors.length}, pageErrors=${diag.pageErrors.length}`
        );
      } finally {
        try {
          await page.close();
          await context.close();
        } catch {
          /* ignore */
        }
      }
    }
    environment = {
      node: process.version,
      platform: process.platform,
      chromePath: chrome,
      chromeVersion: browserVersion,
      chromeKind: path.basename(chrome).toLowerCase().includes('msedge') ? 'edge' : 'chromium',
      softwareOptIn: software,
      gpu: gpu || { renderer: '(unknown)', rendererClass: 'unknown' },
      origin,
      port,
    };
  } finally {
    try {
      if (browser) await browser.close();
    } catch {
      /* ignore */
    }
    try {
      server.kill();
    } catch {
      /* ignore */
    }
    await sleep(300);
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

  // 跨场景并集
  const union = new Map();
  for (const s of scenarios) {
    for (const m of s.appScripts) {
      const u = union.get(m.path) || {
        path: m.path,
        fnKeys: new Set(),
        rangeKeys: new Set(),
        coveredFnKeys: new Set(),
        coveredRangeKeys: new Set(),
        scenarios: [],
      };
      u.scenarios.push(s.name);
      union.set(m.path, u);
    }
  }
  // 从各场景 raw 重建并集键 (避免仅靠计数丢并集关系)
  for (const s of scenarios) {
    const raw = JSON.parse(fs.readFileSync(path.join(OUT_DIR, s.rawFile), 'utf8'));
    for (const entry of raw.appScripts) {
      const pathname = new URL(entry.url).pathname;
      const u = union.get(pathname);
      if (!u) continue;
      const sum = summarizeCoverageEntry(entry);
      for (const v of sum.fnKeys) u.fnKeys.add(v);
      for (const v of sum.rangeKeys) u.rangeKeys.add(v);
      for (const v of sum.coveredFnKeys) u.coveredFnKeys.add(v);
      for (const v of sum.coveredRangeKeys) u.coveredRangeKeys.add(v);
    }
  }
  const modules = [...union.values()]
    .map((u) => ({
      path: u.path,
      scenarios: u.scenarios,
      functionsCovered: u.coveredFnKeys.size,
      functionsTotal: u.fnKeys.size,
      functionsPct: pct(u.coveredFnKeys.size, u.fnKeys.size),
      rangesCovered: u.coveredRangeKeys.size,
      rangesTotal: u.rangeKeys.size,
      rangesPct: pct(u.coveredRangeKeys.size, u.rangeKeys.size),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const aggregate = {
    appScriptCount: modules.length,
    functionsCovered: modules.reduce((n, m) => n + m.functionsCovered, 0),
    functionsTotal: modules.reduce((n, m) => n + m.functionsTotal, 0),
    rangesCovered: modules.reduce((n, m) => n + m.rangesCovered, 0),
    rangesTotal: modules.reduce((n, m) => n + m.rangesTotal, 0),
    modules,
  };
  aggregate.functionsPct = pct(aggregate.functionsCovered, aggregate.functionsTotal);
  aggregate.rangesPct = pct(aggregate.rangesCovered, aggregate.rangesTotal);
  const summary = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    environment,
    limitations: [
      '仅采集 3 个冒烟场景：大厅、联机等待页、单机自动开局发牌约 7s；不是全量客户端测试套件覆盖率，不覆盖回放页、异常/断线重连、全部交互分支与动画。',
      '统计对象为浏览器实际加载的已转译 JS 脚本 (/src/*.ts、/lib/*.ts、/proto/*.mjs 的服务端转译产物) 的 V8 function/range 覆盖，不做 TypeScript 源行映射，不等同于 c8 行覆盖率，也不可与 Node 覆盖率相加。',
      'functions 为 V8 报告的每个函数在其任一 range count>0 即计入覆盖；ranges 为 V8 块范围粒度；跨场景按 URL 对 function/range 键取并集，可反映"至少执行到过"，不代表每条分支/边界均被断言。',
      'node_modules 依赖 (three 等) 仅汇总 scripts/functions/ranges 计数，不逐文件计入 app 指标，原始数据未落盘依赖项。',
      '无头浏览器硬件 GPU 环境采集；采集本身验证页面确实能加载并执行客户端场景代码，不评价性能或视觉正确性。',
    ],
    scenarios,
    aggregate,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, 'summary.md'), buildMarkdown(summary) + '\n', 'utf8');
  console.log(
    `[browser-coverage] 合计 app 模块 ${aggregate.appScriptCount} 个，functions ${aggregate.functionsCovered}/${aggregate.functionsTotal} (${aggregate.functionsPct}%)，ranges ${aggregate.rangesCovered}/${aggregate.rangesTotal} (${aggregate.rangesPct}%)，用时 ${(summary.durationMs / 1000).toFixed(1)}s`
  );
  console.log(`[browser-coverage] 报告: ${path.join(OUT_DIR, 'summary.md')}`);
  console.log(
    '[browser-coverage] 注意: 这是 3 场景的 V8 粗粒度执行覆盖，不是 TS 行覆盖率或全客户端覆盖率；限制见 summary.md / summary.json。'
  );
  for (const s of scenarios) {
    if (s.diagnostics.pageErrors.length)
      console.warn(`[browser-coverage] 场景 ${s.name} 页面异常: ${s.diagnostics.pageErrors.slice(0, 2).join(' | ')}`);
  }
}

main().catch((err) => {
  console.error('[browser-coverage] 失败:', err && err.message ? err.message : err);
  process.exit(2);
});

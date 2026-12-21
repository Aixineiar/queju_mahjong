#!/usr/bin/env node
// ============================================================
// scripts/e2e/test-all.mjs — 一键全量回归 (unit + e2e + multi-round + anomaly)
// ------------------------------------------------------------
// 顺序执行并把失败聚合到退出码:
//   1. 单元测试 (npm test)
//   2. 起测试服务端 (NODE_ENV=test, 端口 TEST_PORT || PORT || 18080)
//   3. e2e 加速场景 (40 项)
//   4. 多局稳定性 (3 局)
//   5. 异常注入 (自行起停服务端)
// 端口可配置: TEST_PORT=18082 npm run test:all
// ============================================================
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = process.env.TEST_PORT || process.env.PORT || '18080';
const RESULTS = [];

function run(label, command, args, env = {}) {
  return new Promise((resolve) => {
    console.log(`\n──────── ${label} ────────`);
    const child = spawn(command, args, {
      cwd: ROOT,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: { ...process.env, ...env },
    });
    child.on('close', (code) => {
      RESULTS.push({ label, code: code ?? 1 });
      resolve(code === 0);
    });
  });
}

async function waitForHealth(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function main() {
  const unitOk = await run('单元测试', 'npm', ['test']);

  console.log(`\n──────── 启动测试服务端 :${PORT} ────────`);
  const server = spawn('node', ['server.ts'], {
    cwd: ROOT,
    stdio: 'ignore',
    env: { ...process.env, NODE_ENV: 'test', PORT, LOG_LEVEL: 'warn' },
  });
  const serverOk = await waitForHealth(PORT);
  if (serverOk) console.log(`测试服务端已就绪: http://127.0.0.1:${PORT}`);
  else console.error(`测试服务端未在超时内就绪 (:${PORT})`);

  let e2eOk = false;
  let multiOk = false;
  try {
    if (serverOk) {
      e2eOk = await run('e2e 加速场景', 'node', ['scripts/e2e/e2e-accelerated.ts'], { PORT, NODE_ENV: 'test' });
      multiOk = await run('多局稳定性', 'node', ['scripts/e2e/test-multi-round.ts'], { PORT, NODE_ENV: 'test' });
    }
  } finally {
    server.kill();
    // Windows 下 node 子进程可能不会立刻退出, 兜底强杀
    setTimeout(() => {
      try {
        server.kill('SIGKILL');
      } catch {
        /* 已退出 */
      }
    }, 1500).unref();
  }

  const anomalyOk = await run('异常注入', 'node', ['scripts/e2e/anomaly-tests.ts'], {
    TEST_PORT: String(Number(PORT) + 1),
    NODE_ENV: 'test',
  });

  console.log('\n════════ 汇总 ════════');
  for (const r of RESULTS) console.log(`${r.code === 0 ? '✓' : '✗'} ${r.label}`);
  const failed = RESULTS.filter((r) => r.code !== 0).length + (unitOk ? 0 : 0);
  if (failed > 0 || !unitOk || !e2eOk || !multiOk || !anomalyOk || !serverOk) {
    console.log(`\n全量回归失败: ${failed} 个步骤非零退出`);
    process.exit(1);
  }
  console.log('\n全量回归通过');
}

main().catch((err) => {
  console.error('[test-all] 异常:', err);
  process.exit(1);
});

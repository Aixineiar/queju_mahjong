// ============================================================
// test/records-path.test.ts — 战报目录不依赖进程 cwd
// ------------------------------------------------------------
// 用 systemd / pm2 / Docker 或从任意目录启动时, process.cwd() 未必是项目根。
// 战报目录必须锚定模块位置, 否则 /api/records 与回放页会读到空目录。
// 本用例先切到系统临时目录再动态 import records.ts —— 若实现仍读 cwd,
// recordsRoot() 会落在临时目录而不是项目根。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('records: 默认目录锚定项目根, 与启动 cwd 无关', async () => {
  const before = process.cwd();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'queju-cwd-'));
  let recordsRoot: () => string;
  try {
    // records.ts 在模块加载期求值 RECORDS_ROOT; 先切 cwd 再动态 import 才能验证
    process.chdir(tmp);
    ({ recordsRoot } = await import('../../server/records.ts'));
  } finally {
    process.chdir(before);
  }
  assert.equal(recordsRoot(), path.join(REPO_ROOT, 'game-records'), '默认战报目录应是项目根下的 game-records/');
  assert.ok(!recordsRoot().startsWith(tmp), '不得落在启动 cwd');
});

test('records: GAME_RECORDS_DIR 仍可覆盖默认目录', async () => {
  // 覆盖能力在 records-cache.test.ts 里已用临时目录验证 (写/读/列表全链路),
  // 这里只断言 override 的解析规则: 绝对路径原样使用。
  const custom = fs.mkdtempSync(path.join(os.tmpdir(), 'queju-records-override-'));
  const saved = process.env.GAME_RECORDS_DIR;
  process.env.GAME_RECORDS_DIR = custom;
  try {
    // 动态 import 带 cache-busting query, 确保重新求值
    const mod = await import(`../../server/records.ts?override=${Date.now()}`);
    assert.equal(mod.recordsRoot(), path.resolve(custom));
  } finally {
    if (saved === undefined) delete process.env.GAME_RECORDS_DIR;
    else process.env.GAME_RECORDS_DIR = saved;
  }
});

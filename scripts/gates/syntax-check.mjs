// ============================================================
// scripts/gates/syntax-check.mjs — node --check 批量语法检查 (跨平台)
// ------------------------------------------------------------
// 不要退回 package.json 里的 bash for 循环:
//   1. Windows npm (cmd shell) 下 for 循环语法直接报错, 本地永远跑不了;
//   2. node --check 对【无 import/export 的 .ts】走 CJS 解析路径, 不做
//      类型剥离, `as any` 等纯 TS 语法必报错 (如 perf-bench.ts) ——
//      ESM 检测路径才会剥离类型。
// 因此本脚本只对 .mjs 做 node --check; .ts 文件的语法/类型检查由
// tsc --noEmit 全量覆盖 (npm script 已串联, tsconfig include 涵盖
// lib/public/server/test/scripts 的全部 .ts/.mjs)。
// ------------------------------------------------------------
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');

/** 展开 'dir/*.ext' 形式的 glob (单层目录) */
function expand(glob) {
  const dir = path.join(root, path.dirname(glob));
  const ext = path.extname(glob);
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(ext))
    .map((f) => path.join(dir, f));
}

const files = [...expand('public/proto/*.mjs'), ...expand('scripts/*.mjs')];

let failed = false;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`[syntax-check] ${f} 未通过`);
    failed = true;
  }
}
if (failed) process.exit(1);
console.log(`[syntax-check] ${files.length} 个 .mjs 通过 node --check (.ts 由 tsc --noEmit 覆盖)`);

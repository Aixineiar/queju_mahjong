#!/usr/bin/env node
// ============================================================
// scripts/check-licenses.mjs — 生产依赖许可证合规门禁（无第三方依赖）
// ------------------------------------------------------------
// 从 package-lock.json 的 lockfileVersion 3 `packages` 清单读取
// 非 dev 依赖的 `license` 字段；禁止 GPL / AGPL / Unlicense / WTFPL。
// 不再依赖已停止维护的 license-checker 依赖链。
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
if (lock.lockfileVersion !== 3 || !lock.packages) {
  console.error('license:check 需要 lockfileVersion 3 的 package-lock.json');
  process.exit(1);
}

const idsOf = (expr) => String(expr).match(/[A-Za-z0-9][A-Za-z0-9.+-]*/g) ?? [];
const isForbidden = (expr) =>
  idsOf(expr).some((id) => {
    const u = id.toUpperCase();
    return (
      u === 'GPL' ||
      u === 'UNLICENSE' ||
      u === 'WTFPL' ||
      u.startsWith('GPL-') ||
      u.startsWith('AGPL-') ||
      u.startsWith('LGPL-')
    );
  });

const violations = [];
const licenses = new Map();
let checked = 0;
for (const [entry, pkg] of Object.entries(lock.packages)) {
  if (!entry || pkg.dev === true || pkg.devOptional === true) continue;
  checked += 1;
  const lic = typeof pkg.license === 'string' ? pkg.license.trim() : '';
  if (!lic) {
    violations.push(`${entry}: missing license field`);
    continue;
  }
  licenses.set(lic, (licenses.get(lic) ?? 0) + 1);
  if (isForbidden(lic)) violations.push(`${entry}: forbidden license ${lic}`);
}

if (violations.length) {
  console.error('❌ 检测到不兼容或许可证缺失：');
  for (const v of violations) console.error(' - ' + v);
  process.exit(1);
}
console.log(`✅ 许可证合规：${checked} 个生产依赖；` + [...licenses].map(([l, n]) => `${l} × ${n}`).join(', '));

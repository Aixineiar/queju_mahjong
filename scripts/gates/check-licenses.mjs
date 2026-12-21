#!/usr/bin/env node
// ============================================================
// scripts/gates/check-licenses.mjs — 依赖许可证合规门禁（无第三方依赖）
// ------------------------------------------------------------
// 从 package-lock.json 的 lockfileVersion 3 `packages` 清单读取许可证字段:
//   - 生产依赖 (dependencies): 禁止 GPL / AGPL / LGPL / Unlicense / WTFPL,
//     命中即非零退出 (阻断 CI)。
//   - 开发依赖 (devDependencies / devOptional): 一并扫描并报告, 仅作
//     提示不阻断 (开发/CI 侧合规口径; 生产镜像不安装 devDeps)。
// 不再依赖已停止维护的 license-checker 依赖链。
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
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

const runtimeViolations = [];
const devViolations = [];
const runtimeLicenses = new Map();
const devLicenses = new Map();
let runtimeChecked = 0;
let devChecked = 0;

for (const [entry, pkg] of Object.entries(lock.packages)) {
  if (!entry) continue;
  const isDev = pkg.dev === true || pkg.devOptional === true;
  const lic = typeof pkg.license === 'string' ? pkg.license.trim() : '';
  if (!lic) {
    const violation = `${entry}: missing license field`;
    if (isDev) devViolations.push(violation);
    else runtimeViolations.push(violation);
    continue;
  }
  if (isDev) {
    devChecked += 1;
    devLicenses.set(lic, (devLicenses.get(lic) ?? 0) + 1);
    if (isForbidden(lic)) devViolations.push(`${entry}: forbidden license ${lic}`);
  } else {
    runtimeChecked += 1;
    runtimeLicenses.set(lic, (runtimeLicenses.get(lic) ?? 0) + 1);
    if (isForbidden(lic)) runtimeViolations.push(`${entry}: forbidden license ${lic}`);
  }
}

const fmt = (map) => [...map].map(([l, n]) => `${l} × ${n}`).join(', ');

if (runtimeViolations.length) {
  console.error('❌ 生产依赖检测到不兼容或许可证缺失：');
  for (const v of runtimeViolations) console.error(' - ' + v);
  process.exit(1);
}

console.log(`✅ 许可证合规：${runtimeChecked} 个生产依赖；${fmt(runtimeLicenses)}`);
console.log(`ℹ️  开发依赖 ${devChecked} 个（仅报告不阻断）；${fmt(devLicenses)}`);
if (devViolations.length) {
  console.warn('⚠️  开发依赖许可证提示（不阻断生产门禁）：');
  for (const v of devViolations) console.warn(' - ' + v);
}

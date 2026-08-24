// 验证 RoundedBoxGeometry 的 groups 结构 (M1 修复的前提)
// 如果没有 6 个 group, mergeGeometries(geos, true) + 6 材质数组会渲染错误
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// 与 tile-factory.ts 一致的几何参数
const geo = new RoundedBoxGeometry(0.8, 1.1, 0.5, 4, 0.08);
console.log('=== RoundedBoxGeometry groups ===');
console.log('groups.length:', geo.groups.length);
geo.groups.forEach((g, i) => {
  console.log(`  group[${i}]: start=${g.start} count=${g.count} materialIndex=${g.materialIndex}`);
});

// 模拟 wall-ops 的合并: 2 个 clone + applyMatrix4 + mergeGeometries(true)
const geos = [];
for (let k = 0; k < 2; k++) {
  const g = geo.clone();
  g.applyMatrix4(new THREE.Matrix4().makeTranslation(k * 2, 0, 0));
  geos.push(g);
}
const merged = mergeGeometries(geos, true);
console.log('\n=== merged (useGroups=true) ===');
console.log('merged.groups.length:', merged ? merged.groups.length : 'null');
if (merged) {
  merged.groups.slice(0, 12).forEach((g, i) => {
    console.log(`  merged.group[${i}]: start=${g.start} count=${g.count} materialIndex=${g.materialIndex}`);
  });
}

// 对照: useGroups=false (旧行为)
const mergedOld = mergeGeometries(geos.map((g) => g.clone()), false);
console.log('\n=== merged (useGroups=false, 旧行为) ===');
console.log('mergedOld.groups.length:', mergedOld ? mergedOld.groups.length : 'null');

// 验证: 每个原始 geometry 的 group 在 merged 中保留
if (merged && geo.groups.length === 6 && merged.groups.length === 12) {
  console.log('\n✓ PASS: RoundedBoxGeometry 有 6 group, 合并后 2 tile × 6 = 12 group, 6 材质数组可行');
} else if (geo.groups.length === 0) {
  console.log('\n✗ FAIL: RoundedBoxGeometry 无 group! M1 修复方案需要调整');
} else {
  console.log(`\n? 意外: geo.groups=${geo.groups.length}, merged.groups=${merged?.groups.length}`);
}

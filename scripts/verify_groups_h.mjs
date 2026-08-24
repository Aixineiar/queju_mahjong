// 验证方案 H: mergeGeometries(geos, false) + 手动 addGroup
// 关键假设: merged index buffer 按输入顺序线性串联,
// tile i 的 group gi 绝对 start = i * IDX_PER_TILE + grp.start
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const geo = new RoundedBoxGeometry(0.8, 1.1, 0.5, 4, 0.08);
const IDX_PER_TILE = geo.attributes.position.count;
const tileGroups = geo.groups.map((g) => ({ ...g }));
console.log('IDX_PER_TILE:', IDX_PER_TILE, ' groups:', tileGroups.length);

// 模拟 wall-ops: 3 个 tile
const N = 3;
const geos = [];
for (let k = 0; k < N; k++) {
  const g = geo.clone();
  g.applyMatrix4(new THREE.Matrix4().makeTranslation(k * 2, 0, 0));
  geos.push(g);
}
const merged = mergeGeometries(geos, false);
console.log('merged index count:', merged.attributes.position.count, '(expect', IDX_PER_TILE * N + ')');
console.log('merged.groups (before clear):', merged.groups.length);

// 方案 H: 手动 addGroup
merged.clearGroups();
for (let i = 0; i < N; i++) {
  for (const grp of tileGroups) {
    merged.addGroup(i * IDX_PER_TILE + grp.start, grp.count, grp.materialIndex);
  }
}
console.log('merged.groups (after manual):', merged.groups.length, '(expect', N * 6 + ')');
console.log('前 12 个 group:');
merged.groups.slice(0, 12).forEach((g, i) => {
  console.log(`  [${i}] start=${g.start} count=${g.count} matIdx=${g.materialIndex}`);
});
console.log('后 6 个 group (tile 2):');
merged.groups.slice(-6).forEach((g, i) => {
  console.log(`  [${i}] start=${g.start} count=${g.count} matIdx=${g.materialIndex}`);
});

// 验证 group 总 count = index 总数
const totalGroupCount = merged.groups.reduce((s, g) => s + g.count, 0);
console.log('\ntotal group count:', totalGroupCount, '== index count:', merged.attributes.position.count,
  totalGroupCount === merged.attributes.position.count ? '✓ PASS' : '✗ FAIL');

// 验证 materialIndex 分布: 每个 tile 的 6 个 group matIdx 应为 0-5
let ok = true;
for (let i = 0; i < N; i++) {
  for (let gi = 0; gi < 6; gi++) {
    const g = merged.groups[i * 6 + gi];
    if (g.materialIndex !== gi) { ok = false; console.log(`✗ tile${i} group${gi} matIdx=${g.materialIndex}`); }
  }
}
console.log(ok ? '✓ PASS: 每 tile 6 group 的 materialIndex = 0-5, 6 材质数组可正确分配' : '✗ FAIL');

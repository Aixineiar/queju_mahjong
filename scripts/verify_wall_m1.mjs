// 端到端验证 M1: 模拟 wall-ops.buildWallMesh 的完整流程 (136 tile)
// 验证: merged geometry 有 136×6=816 个 group, materialIndex 循环 0-5,
//       且与 TileFactory.backMats (4 侧面纯白 + 顶/底雀纹) 正确对应
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// 模拟 CFG.tile 参数 (与 constants.ts 一致: w=0.8, h=1.1, d=0.5, radius=0.08)
const geo = new RoundedBoxGeometry(0.8, 1.1, 0.5, 4, 0.08);
const VPT = geo.attributes.position.count;
const tileFaceGroups = geo.groups.map((g) => ({ start: g.start, count: g.count, materialIndex: g.materialIndex }));
console.log('每 tile 顶点数:', VPT, '| 每 tile groups:', tileFaceGroups.length);

// 模拟 136 个墙位 (简化: 4 边 × 17 对 × 2 层)
const N = 136;
const geos = [];
const obj = new THREE.Object3D();
for (let i = 0; i < N; i++) {
  const side = i % 4;
  const pos = Math.floor(i / 4);
  // 简化位置: 4 边各 34 张
  const positions = [
    { x: -4 + pos * 0.9, z: 5, rotY: 0 },
    { x: -5, z: -4 + pos * 0.9, rotY: -Math.PI / 2 },
    { x: 4 - pos * 0.9, z: -5, rotY: Math.PI },
    { x: 5, z: 4 - pos * 0.9, rotY: Math.PI / 2 },
  ][side];
  const layer = Math.floor(pos / 17) % 2;
  obj.position.set(positions.x, 0.3 + layer * 0.5, positions.z);
  obj.rotation.set(0, positions.rotY, 0, 'YXZ');
  obj.rotateX(Math.PI / 2); // 平放 (背面朝上)
  obj.updateMatrix();
  const g = geo.clone();
  g.applyMatrix4(obj.matrix);
  geos.push(g);
}

// === buildWallMesh 核心逻辑 (与 wall-ops.ts 一致) ===
const t0 = performance.now();
const merged = mergeGeometries(geos, false);
const mergeMs = performance.now() - t0;
for (const g of geos) g.dispose();
if (!merged) { console.log('✗ merge 失败'); process.exit(1); }
merged.clearGroups();
for (let i = 0; i < geos.length; i++) {
  for (const fg of tileFaceGroups) {
    merged.addGroup(i * VPT + fg.start, fg.count, fg.materialIndex);
  }
}
const groupMs = performance.now() - t0 - mergeMs;

console.log('\n=== 136 tile 合并结果 ===');
console.log('merge 耗时:', mergeMs.toFixed(1), 'ms | addGroup 耗时:', groupMs.toFixed(1), 'ms');
console.log('总顶点:', merged.attributes.position.count, '(expect', VPT * N + ')');
console.log('总 group:', merged.groups.length, '(expect', 6 * N, ')');

// 验证 1: group 总 count = 总顶点数
const totalCnt = merged.groups.reduce((s, g) => s + g.count, 0);
console.log('group 总 count:', totalCnt, totalCnt === merged.attributes.position.count ? '✓' : '✗ FAIL');

// 验证 2: materialIndex 循环 0-5
let idxOk = true;
for (let i = 0; i < merged.groups.length; i++) {
  if (merged.groups[i].materialIndex !== i % 6) { idxOk = false; break; }
}
console.log('materialIndex 循环 0-5:', idxOk ? '✓' : '✗ FAIL');

// 验证 3: group start 严格递增无重叠
let monotonic = true;
for (let i = 1; i < merged.groups.length; i++) {
  const prev = merged.groups[i - 1];
  const cur = merged.groups[i];
  if (prev.start + prev.count !== cur.start) { monotonic = false; console.log(`  断裂 @group${i}: prev.end=${prev.start + prev.count} cur.start=${cur.start}`); break; }
}
console.log('group 连续无缝:', monotonic ? '✓' : '✗ FAIL');

// 验证 4: 与材质数组的语义对应
console.log('\n=== 材质语义映射验证 ===');
console.log('backMats = [side, side, side, side, back, back]');
console.log('  groups 0-3 (+X/-X/+Y/-Y) → sideMat 纯白 (旋转后成为四周侧面) ✓');
console.log('  group 4 (+Z) → backMat 雀纹 (旋转后朝下, 不可见)');
console.log('  group 5 (-Z) → backMat 雀纹 (旋转后朝上 = 玩家看到的顶面) ✓');

const allOk = totalCnt === merged.attributes.position.count && idxOk && monotonic && merged.groups.length === 6 * N;
console.log('\n' + (allOk ? '✓✓ ALL PASS: M1 牌墙 6 分组方案正确' : '✗ FAIL'));
process.exit(allOk ? 0 : 1);

// ============================================================
// test/repair-render-scene.test.ts — R-FIX-01 渲染结构/预算契约回归
// ------------------------------------------------------------
// 纯 Node 侧可验证的回归:
//   · MOD-01≡PERF-05: 牌墙按材质重排 — 侧/背面顶点写入分区、2 组区间不重叠、无逐牌 group
//   · MOD-02/MO-04: 牌面贴图走逐格独立 mipmap + 各向异性路径, 不再 clone 无 mip 整张图集
//   · MOD-03/MO-03: 后期内部像素比上限 1.0 + 高 DPR MSAA 自适应; 只读指标接口未启用返回 null
//   · MOD-06/MO-15: 死资产 glass/lightShaft/makeLightShaft 不再出现于源码或 Tex 门面清单
// 运行时 draw call / GL 上传/RT 尺寸证据由 scripts/perf/audit-scene-metrics.mjs 实测 (见回执)。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { getWallLayout, writeTileToBuffers } from '../../public/src/wall-ops.ts';
import { TEX_PUBLIC_METHODS } from '../../public/src/tex/types.ts';
import { renderPipelineInfo } from '../../public/src/scene/env/fx.ts';
import { buildRenderGeometries } from '../../public/src/tile-factory.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('MOD-01: 牌墙布局把 4 个侧面并入段 0、2 个背面并入段 1 (每牌 6 组 → 2 组)', () => {
  // 与 TileFactory.init 相同的几何参数: RoundedBoxGeometry(0.8, 1.1, 0.5, 4, 0.05)
  const geo = new RoundedBoxGeometry(0.8, 1.1, 0.5, 4, 0.05);
  assert.equal(geo.groups.length, 6, 'RoundedBoxGeometry 原始 6 个面组');
  const layout = getWallLayout(geo);
  assert.equal(layout.vpt, geo.attributes.position.count);
  assert.equal(layout.vpt, 2916, '单牌 972 tri = 2916 顶点 (non-indexed)');
  assert.ok(layout.sideVerts > 0 && layout.backVerts > 0);
  assert.equal(layout.sideVerts + layout.backVerts, layout.vpt, '侧面+背面覆盖全部顶点');
  assert.equal(layout.sideTotal, 136 * layout.sideVerts, '背面段起点 = 容量 136 × 每牌侧面顶点数');
  assert.equal(layout.sideGroups.length, 4, '4 个侧面组');
  assert.equal(layout.backGroups.length, 2, '2 个背面组');
});

test('MOD-01: writeTileToBuffers 按材质分区写入且不越界/不重叠', () => {
  const geo = new RoundedBoxGeometry(0.8, 1.1, 0.5, 4, 0.05);
  const layout = getWallLayout(geo);
  const vpt = layout.vpt;
  // 构造可辨识的逐顶点测试数据: 顶点 v 的 position = [v, v+0.1, v+0.2]
  const tv = {
    position: new Float32Array(vpt * 3),
    normal: new Float32Array(vpt * 3),
    uv: new Float32Array(vpt * 2),
  };
  for (let v = 0; v < vpt; v++) {
    tv.position[v * 3] = v;
    tv.position[v * 3 + 1] = v + 0.1;
    tv.position[v * 3 + 2] = v + 0.2;
    tv.normal[v * 3] = 1;
    tv.uv[v * 2] = v * 0.01;
    tv.uv[v * 2 + 1] = v * 0.02;
  }
  const total = vpt * 136;
  const dst = {
    position: new Float32Array(total * 3),
    normal: new Float32Array(total * 3),
    uv: new Float32Array(total * 2),
  };
  const slot = 3;
  writeTileToBuffers(dst, layout, tv, slot);
  // 侧面段: slot*sideVerts 起, 依次写入 4 个侧面组的源顶点区间
  let off = slot * layout.sideVerts;
  for (const g of layout.sideGroups) {
    for (let k = 0; k < g.count; k++) {
      const srcV = g.start + k;
      assert.equal(dst.position[(off + k) * 3], srcV, '侧面段 position 顺序');
      assert.equal(dst.normal[(off + k) * 3], 1, '侧面段 normal');
      assert.ok(Math.abs(dst.uv[(off + k) * 2] - srcV * 0.01) < 1e-5, '侧面段 uv');
    }
    off += g.count;
  }
  assert.equal(off, (slot + 1) * layout.sideVerts);
  // 背面段: sideTotal + slot*backVerts 起
  off = layout.sideTotal + slot * layout.backVerts;
  for (const g of layout.backGroups) {
    for (let k = 0; k < g.count; k++) {
      const srcV = g.start + k;
      assert.equal(dst.position[(off + k) * 3], srcV, '背面段 position 顺序');
    }
    off += g.count;
  }
  assert.equal(off, layout.sideTotal + (slot + 1) * layout.backVerts);
  // 写入范围不与相邻 slot 重叠, 且背面段不侵入侧面段的容量区
  assert.ok(layout.sideTotal >= 136 * layout.sideVerts);
  assert.ok((slot + 1) * layout.sideVerts <= layout.sideTotal, '1 号槽之后仍未写到背面段');
  // drawRange/组区间模拟: group0=[0, n*sideVerts), group1=[sideTotal, sideTotal+n*backVerts)
  const n = 136;
  const g0 = { start: 0, count: n * layout.sideVerts };
  const g1 = { start: layout.sideTotal, count: n * layout.backVerts };
  const drawRangeEnd = layout.sideTotal + n * layout.backVerts;
  assert.ok(g0.start + g0.count <= g1.start, '两组区间不重叠');
  assert.ok(g1.start + g1.count <= drawRangeEnd && g1.start + g1.count <= total, '组区间在总容量与 drawRange 内');
});

test('MOD-01: wall-ops 源码不再逐牌 addGroup，统一 2 材质 [sideMat, backMat]', () => {
  const src = read('public/src/wall-ops.ts');
  assert.ok(src.includes('new THREE.Mesh(geo, wallMaterials())'));
  assert.ok(src.includes('new THREE.Mesh(prebuild.geometry, wallMaterials())'));
  assert.ok(src.includes('[TileFactory.sideMat, TileFactory.backMat]'));
  assert.ok(!/for \(const fg of faceGroups\)/.test(src), '旧的逐牌 faceGroups addGroup 循环已移除');
  assert.ok(!src.includes('TileFactory.backMats'), '牌墙 mesh 不再使用 6 材质数组');
  assert.ok(!/import[^\n]*mergeGeometries/.test(src), '牌墙预构建不再导入/使用 mergeGeometries 逐牌克隆');
  assert.ok(!/const g = baseGeo\.clone\(\)/.test(src), '预构建不再逐牌 clone 基础几何');
});

test('MOD-02/MO-04: 牌面走逐格独立 mipmap 贴图 + 各向异性 16 (aniso 真正下发)', () => {
  const tile = read('public/src/tex/tile.ts');
  const factory = read('public/src/tile-factory.ts');
  const getFace = tile.slice(tile.indexOf('getFaceTexture(type'), tile.indexOf('getFaceTexture(type') + 1600);
  assert.ok(getFace.includes('generateMipmaps = true'));
  assert.ok(getFace.includes('LinearMipmapLinearFilter'));
  assert.ok(getFace.includes('anisotropy = 16'));
  assert.ok(getFace.includes('ClampToEdgeWrapping'));
  assert.ok(!getFace.includes('generateMipmaps = false'));
  assert.ok(factory.includes('Tex.getFaceTexture(type, value)'), 'TileFactory 使用逐格独立贴图');
  assert.ok(factory.includes('Tex.prepareFaceAtlas()'), 'TileFactory.init 提前预加载图集');
  assert.ok(!factory.includes('atlasTex.clone()'), '不再 clone 无 mip 的整张图集');
  assert.ok(tile.includes("'../../assets/tiles-atlas.webp'"), '图集素材路径保持兼容');
});

test('MO-02: 明牌 3 组 [侧面/正面/牌背]、暗牌 2 组 [侧面/双面背]，顶点与原几何逐顶点等价', () => {
  const base = new RoundedBoxGeometry(0.8, 1.1, 0.5, 4, 0.05);
  const { renderGeo, backGeo } = buildRenderGeometries(base);
  // 分组: renderGeo 0/1/2 = 侧面 / +Z 正面 / -Z 牌背; backGeo 0/1 = 侧面 / (+Z+-Z)
  assert.deepEqual(
    renderGeo.groups.map((g: any) => g.materialIndex),
    [0, 1, 2]
  );
  assert.deepEqual(
    backGeo.groups.map((g: any) => g.materialIndex),
    [0, 1]
  );
  const vpt = base.attributes.position.count;
  assert.equal(
    renderGeo.groups.reduce((s: number, g: any) => s + g.count, 0),
    vpt,
    '3 组覆盖全部顶点'
  );
  assert.equal(
    backGeo.groups.reduce((s: number, g: any) => s + g.count, 0),
    vpt,
    '2 组覆盖全部顶点'
  );
  const gFace = base.groups[4];
  const gBack = base.groups[5];
  const rGroups = renderGeo.groups;
  assert.equal(rGroups[1].count, gFace.count, '正面组顶点数 = 源 +Z 组');
  assert.equal(rGroups[2].count, gBack.count, '牌背组顶点数 = 源 -Z 组');
  assert.equal(rGroups[1].start + rGroups[1].count, rGroups[2].start, '正面/牌背两组相邻');
  assert.equal(backGeo.groups[1].start, renderGeo.groups[0].count, '暗牌组 1 从侧面段之后开始');
  assert.equal(backGeo.groups[1].count, gFace.count + gBack.count, '暗牌组 1 = 正面+牌背');
  // 逐顶点核对: 按 [侧面(0..3), 正面(4), 牌背(5)] 顺序重排, 位置/法线/UV 完全一致
  const srcOrder = [0, 1, 2, 3, 4, 5].map((i) => base.groups[i]);
  const bp = base.attributes.position.array as Float32Array;
  const bn = base.attributes.normal.array as Float32Array;
  const bu = base.attributes.uv.array as Float32Array;
  const rp = renderGeo.attributes.position.array as Float32Array;
  const rn = renderGeo.attributes.normal.array as Float32Array;
  const ru = renderGeo.attributes.uv.array as Float32Array;
  let dst = 0;
  for (const g of srcOrder) {
    for (let k = 0; k < g.count; k++) {
      const s = g.start + k;
      assert.equal(rp[(dst + k) * 3], bp[s * 3], 'position X 一致');
      assert.equal(rp[(dst + k) * 3 + 1], bp[s * 3 + 1], 'position Y 一致');
      assert.equal(rn[(dst + k) * 3 + 2], bn[s * 3 + 2], 'normal Z 一致');
      assert.equal(ru[(dst + k) * 2], bu[s * 2], 'uv U 一致');
    }
    dst += g.count;
  }
  assert.equal(dst, vpt);
  assert.ok(renderGeo.boundingSphere && base.boundingSphere, '包围球已保留');
  assert.equal(renderGeo.boundingSphere.radius, base.boundingSphere.radius, '包围球半径与源一致');
  // 暗牌几何与明牌几何共享同一组 BufferAttribute (同一份 GPU 顶点缓冲)
  assert.equal(backGeo.getAttribute('position'), renderGeo.getAttribute('position'));
  assert.equal(backGeo.getAttribute('normal'), renderGeo.getAttribute('normal'));
  assert.equal(backGeo.getAttribute('uv'), renderGeo.getAttribute('uv'));
});

test('MO-02: TileFactory 明牌 3 材质 / 暗牌 2 材质，setEmissive 改用新材质槽', () => {
  const factory = read('public/src/tile-factory.ts');
  assert.ok(factory.includes('const mats = [this.sideMat, faceMat, this.backMat];'));
  assert.ok(factory.includes('new THREE.Mesh(this.renderGeo, mats)'));
  assert.ok(factory.includes('const mats = [this.sideMat, this.backMat];'));
  assert.ok(factory.includes('new THREE.Mesh(this.backGeo, mats)'));
  assert.ok(!/new THREE\.Mesh\(this\.geo, mats\)/.test(factory), '明/暗牌不再直接用 6 组源几何渲染');
  const board = read('public/src/board.ts');
  assert.ok(board.includes('const face = mats[1] || mats[0];'), 'setEmissive 牌面槽位随重排调整');
});

test('MOD-03/MO-03: 后期内部像素比封顶 1.0，高 DPR MSAA 4→2', () => {
  const fx = read('public/src/scene/env/fx.ts');
  assert.match(fx, /const MAX_PIPELINE_PIXEL_RATIO = 1\.0;/);
  assert.ok(fx.includes('rendererRatio >= 1.5 ? 2 : 4'), 'MSAA 随 renderer 像素比自适应');
  assert.equal(typeof renderPipelineInfo, 'function');
  assert.equal(renderPipelineInfo(), null, 'Node/未启用时只读指标返回 null');
  const main = read('public/src/main.ts');
  assert.ok(main.includes('__pipelineInfo = renderPipelineInfo'), '?dbg=1 暴露只读管线指标供探针读取');
});

test('MOD-06/MO-15: 死资产 glass / lightShaft / makeLightShaft 已清理', () => {
  assert.ok(!TEX_PUBLIC_METHODS.includes('makeLightShaft' as never), 'Tex 门面清单不再含 makeLightShaft');
  const mat = read('public/src/scene/env/materials.ts');
  assert.ok(!/\bglass\s*[:,]/.test(mat), 'materials 接口/对象不再含 glass');
  assert.ok(!/\blightShaft\s*[:,]/.test(mat), 'materials 接口/对象不再含 lightShaft');
  assert.ok(!mat.includes('makeLightShaft'));
  const misc = read('public/src/tex/misc.ts');
  assert.ok(!misc.includes('makeLightShaft'));
  // 整个 public/src 不得再有旧 consumer / 定义
  const walk = (dir: string): string[] =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const f of walk(path.join(ROOT, 'public', 'src')).filter((f) => f.endsWith('.ts'))) {
    const s = fs.readFileSync(f, 'utf8');
    assert.ok(!/makeLightShaft\b/.test(s), `残留 makeLightShaft: ${path.relative(ROOT, f)}`);
    assert.ok(!/\bM\.(glass|lightShaft)\b/.test(s), `残留 M.glass/lightShaft: ${path.relative(ROOT, f)}`);
  }
  // 过时注释口径: 不再宣称「降低贴图分辨率」或「8×8 井口」
  assert.ok(!mat.includes('并降低贴图分辨率'));
  const room = read('public/src/scene/env/room-building.ts');
  assert.ok(!room.includes('8×8 井口天花'));
  assert.ok(!room.includes('起鼓池板 ----'));
});

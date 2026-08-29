// ============================================================
// wall-ops.ts — 牌墙合并 mesh 操作 (P1-3 修复的运行时层)
// ============================================================
// 把牌墙 136 张牌合并为单条 BufferGeometry, DrawCall 从 136 降到 1。
// 此模块独立于 scene.ts 与 board.ts, 避免二者相互 import 造成循环依赖。
// scene.ts 的 buildWalls/popWallTile*/setWallStart 通过 wall-ops 完成合并 mesh 的构建/重建;
// board.ts 的 resetBoard(animate) 通过 dissolveWallToMeshes/resetWallToCanonical 完成重整动画的拆解/收编;
// 重整动画飞行期间由 startWallPrebuild 分帧预构建新牌墙 (records+合并几何), finalize 零成本替换;
// dissolve 拆出的独立 back mesh 走对象池 (recycleWallMeshes 回收复用), 消除逐局 GC 尖峰。
// ------------------------------------------------------------
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TileFactory } from './tile-factory.ts';
import { sceneRefs } from './state/scene-refs.ts';
import { CFG } from './constants.ts';
import { generateWallPositions, generateWallBackPositions, type WallRecord } from './wall-positions.ts';

// 复用 Object3D 计算位姿矩阵, 避免逐张 new
const _wallTileObj = new THREE.Object3D();

export function wallTileMatrix(rec: WallRecord): THREE.Matrix4 {
  _wallTileObj.position.set(rec.x, rec.y, rec.z);
  _wallTileObj.rotation.set(0, rec.rotY, 0, 'YXZ');
  _wallTileObj.rotateX(Math.PI / 2); // 平放 (背面朝上)
  _wallTileObj.updateMatrix();
  return _wallTileObj.matrix;
}

// 基于未取的记录重建合并几何; 替换 sceneRefs.wallMesh.geometry
// M1 修复 (方案 H): mergeGeometries(geos, true) 会把每个输入 geometry 整体作为
// 1 个 group (materialIndex=输入序号), 不能保留 tile 内部的 6 个面分组。
// 故改用: mergeGeometries(geos, false) 无 group 合并 (顶点线性串联),
// 再按「tile i 的 group gi 绝对 start = i*VPT + grp.start」手动 addGroup,
// 让 materialIndex 0-5 正确映射到 TileFactory.backMats 6 材质数组:
//   0-3 (+X/-X/+Y/-Y) = sideMat 纯白, 4-5 (+Z/-Z) = backMat 雀纹。
// RoundedBoxGeometry 是 non-indexed, group.start/count 指顶点数组范围。
// DrawCall 1→6 仍远小于原 136, 不为合批牺牲视觉一致性。
export function buildWallMesh() {
  if (sceneRefs.wallMesh && sceneRefs.wallMesh.geometry) {
    sceneRefs.wallMesh.geometry.dispose();
    sceneRefs.wallMesh.geometry = new THREE.BufferGeometry();
  }
  const baseGeo = TileFactory.geo as THREE.BufferGeometry;
  // 每张 tile 的顶点数与 6 个面分组 (clone/applyMatrix4 不改变拓扑)
  const VPT = baseGeo.attributes.position.count;
  const tileFaceGroups = baseGeo.groups.map((g) => ({ start: g.start, count: g.count, materialIndex: g.materialIndex }));
  const geos: THREE.BufferGeometry[] = [];
  // wallRecords 是单一布局源 (canonical 136 个记录, 与 wallBackRecords 共享对象引用)
  for (const rec of sceneRefs.wallRecords) {
    if (rec.taken) continue;
    const g = baseGeo.clone();
    g.applyMatrix4(wallTileMatrix(rec));
    geos.push(g);
  }
  if (!geos.length) {
    // 牌墙全部取空: 隐藏 mesh 即可
    if (sceneRefs.wallMesh) sceneRefs.wallMesh.visible = false;
    return;
  }
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  if (!merged) return;
  // 手动重建 6×N 个 group: 第 i 张 tile 的面 gi → materialIndex gi
  merged.clearGroups();
  for (let i = 0; i < geos.length; i++) {
    for (const fg of tileFaceGroups) {
      merged.addGroup(i * VPT + fg.start, fg.count, fg.materialIndex);
    }
  }
  if (!sceneRefs.wallMesh) {
    // 首次构建: 创建 mesh + 加入 wallGroup
    if (!TileFactory.backMats) return; // init 前不应走到这里, 防御
    const mesh = new THREE.Mesh(merged, TileFactory.backMats);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    sceneRefs.wallMesh = mesh;
    if (sceneRefs.wallGroup) sceneRefs.wallGroup.add(mesh);
  } else {
    sceneRefs.wallMesh.geometry = merged;
    sceneRefs.wallMesh.visible = true;
  }
}

// 标记某记录为已取 + 重建合并 mesh, 返回该墙位的起始坐标 (供飞牌动画使用)
export function takeWallRecord(rec: WallRecord): { x: number; y: number; z: number } {
  rec.taken = true;
  buildWallMesh();
  return { x: rec.x, y: rec.y, z: rec.z };
}

// ============ 墙牌 back mesh 对象池 ============
// 每局重整动画 dissolve 需要 ~136 个独立 back mesh, finalize/doResetBoard 全部回收,
// 池化避免逐局 136 次 new Mesh 的 GC 尖峰 (上限 = 完整牌墙数)。
// 池内 mesh 的 geometry/材质均共享于 TileFactory, 无独占 GPU 资源, 无需 dispose。
const _backMeshPool: THREE.Mesh[] = [];
const BACK_MESH_POOL_MAX = CFG.wall.perSide * CFG.wall.layers * 4; // 136

// 回收墙牌 mesh 入池 (供下局 dissolveWallToMeshes 复用):
// 逐个从 parent 移除并隐藏; 池满则仅移除 (共享资源, 无需 dispose)
export function recycleWallMeshes(meshes: THREE.Mesh[]) {
  for (const m of meshes) {
    if (!m) continue;
    if (m.parent) m.parent.remove(m);
    m.visible = false;
    if (_backMeshPool.length < BACK_MESH_POOL_MAX) _backMeshPool.push(m);
  }
}

// 为再来一局重整动画提供「拆解合并 mesh 为独立 mesh」入口
// 返回每个未取记录对应的独立 back-tile mesh (位置已设), 同时移除合并 mesh
export function dissolveWallToMeshes(): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  for (const rec of sceneRefs.wallRecords) {
    if (rec.taken) continue;
    // 优先池取, 不足才新建
    const mesh = _backMeshPool.length ? _backMeshPool.pop()! : TileFactory.createBack();
    // 池取 mesh 残留上次位姿, 先复位到单位阵, 保证 applyMatrix4 的 premultiply 语义正确
    mesh.position.set(0, 0, 0);
    mesh.quaternion.identity();
    mesh.scale.set(1, 1, 1);
    mesh.visible = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    _wallTileObj.position.set(rec.x, rec.y, rec.z);
    _wallTileObj.rotation.set(0, rec.rotY, 0, 'YXZ');
    _wallTileObj.rotateX(Math.PI / 2);
    _wallTileObj.updateMatrix();
    mesh.applyMatrix4(_wallTileObj.matrix);
    // 关键修复: 恢复 matrixAutoUpdate, 否则矩阵被冻结 (matrix 不再从 position/quaternion 重算),
    // tweenBody 改 mesh.position/quaternion 对墙牌无效 (墙牌从不飞天)
    mesh.matrixAutoUpdate = true;
    meshes.push(mesh);
  }
  // 移除合并 mesh (不 dispose 共享 geometry, 它由 TileFactory 管理)
  if (sceneRefs.wallMesh) {
    if (sceneRefs.wallMesh.parent) sceneRefs.wallMesh.parent.remove(sceneRefs.wallMesh);
    if (sceneRefs.wallMesh.geometry) sceneRefs.wallMesh.geometry.dispose();
    sceneRefs.wallMesh = null;
  }
  return meshes;
}

// ============ 飞行期间分帧预构建 (P2 优化: finalize 零成本替换) ============
// 重整动画阶段2 期间后台分帧构建新牌墙的 records + 合并几何,
// finalize 时若已完成则直接采用 (resetWallToCanonical), 把原「finalize 单帧
// 136 次 clone+applyMatrix4 + mergeGeometries ≈20-50ms 阻塞」拆散到飞行期间,
// 消除"飞回后卡一下、牌墙像刷新一样替换"的跳变。
export interface WallPrebuild {
  records: WallRecord[];
  backRecords: WallRecord[];
  geometry: THREE.BufferGeometry | null;
  done: boolean;
  cancelled: boolean;
}

// 取消预构建: 停止后续 tick (tick 自行释放中间几何) 并释放已产出的最终几何
export function cancelWallPrebuild(p: WallPrebuild) {
  p.cancelled = true;
  if (p.geometry) {
    p.geometry.dispose();
    p.geometry = null;
  }
}

// 启动预构建: 记录生成逻辑与 resetWallToCanonical 完全一致
// (generateWallPositions(FULL) 映射 {…p,taken:false}、byPosKey 映射 backRecords、游标 0),
// 保证 finalize 采用预构建结果时与同步重建路径牌墙位置零偏差。
// 几何构建分帧: 每 tick (setTimeout(0) 链) 处理 ~10 条记录 clone+applyMatrix4;
// 每满 34 张做一次 mergeGeometries 批合并 (拆散单次 ~6ms 尖峰);
// 全部完成后合并各批 + clearGroups + 按 buildWallMesh 同一规则 addGroup。
export function startWallPrebuild(): WallPrebuild {
  const FULL = CFG.wall.perSide * CFG.wall.layers * 4;
  const positions = generateWallPositions(FULL);
  const records: WallRecord[] = positions.map((p) => ({ ...p, taken: false }));
  const byPosKey = new Map<string, WallRecord>();
  const keyOf = (p: { x: number; y: number; z: number }) =>
    `${Math.round(p.x * 1000)}_${Math.round(p.y * 1000)}_${Math.round(p.z * 1000)}`;
  for (const r of records) byPosKey.set(keyOf(r), r);
  const backRecords = generateWallBackPositions(FULL)
    .map((p) => byPosKey.get(keyOf(p))!)
    .filter(Boolean);
  const prebuild: WallPrebuild = { records, backRecords, geometry: null, done: false, cancelled: false };

  const baseGeo = TileFactory.geo as THREE.BufferGeometry;
  if (!baseGeo || !baseGeo.groups) return prebuild; // init 前不应走到这里, 防御: finalize 走同步回退
  // 每张 tile 的顶点数与 6 个面分组 (与 buildWallMesh 同源, clone/applyMatrix4 不改变拓扑)
  const VPT = baseGeo.attributes.position.count;
  const tileFaceGroups = baseGeo.groups.map((g) => ({
    start: g.start,
    count: g.count,
    materialIndex: g.materialIndex,
  }));

  const TICK_RECORDS = 10; // 每 tick 处理的记录数
  const BATCH_TILES = 34; // 每批合并的 tile 数 (136/4, 避免单次 merge 尖峰)
  const batches: THREE.BufferGeometry[] = [];
  let buf: THREE.BufferGeometry[] = [];
  let cursor = 0;

  const releaseBuf = () => {
    for (const g of buf) g.dispose();
    buf = [];
  };

  const finish = () => {
    if (buf.length) {
      const merged = mergeGeometries(buf, false);
      releaseBuf();
      if (merged) batches.push(merged);
    }
    if (!batches.length) {
      prebuild.done = true; // records 仍有效, geometry 为 null → 调用方回退同步重建
      return;
    }
    const finalGeo = batches.length === 1 ? batches[0] : mergeGeometries(batches, false);
    for (const b of batches) if (b !== finalGeo) b.dispose();
    if (!finalGeo) {
      prebuild.done = true;
      return;
    }
    // 手动重建 6×N 个 group (与 buildWallMesh 同一规则):
    // 第 i 张 tile 的面 fg 绝对 start = i*VPT + fg.start, materialIndex 不变
    finalGeo.clearGroups();
    for (let i = 0; i < records.length; i++) {
      for (const fg of tileFaceGroups) {
        finalGeo.addGroup(i * VPT + fg.start, fg.count, fg.materialIndex);
      }
    }
    prebuild.geometry = finalGeo;
    prebuild.done = true;
  };

  const tick = () => {
    if (prebuild.cancelled) {
      for (const b of batches) b.dispose();
      releaseBuf();
      return;
    }
    const end = Math.min(cursor + TICK_RECORDS, records.length);
    for (; cursor < end; cursor++) {
      const g = baseGeo.clone();
      g.applyMatrix4(wallTileMatrix(records[cursor]));
      buf.push(g);
      if (buf.length >= BATCH_TILES) {
        const merged = mergeGeometries(buf, false);
        releaseBuf();
        if (merged) batches.push(merged);
      }
    }
    if (cursor < records.length) {
      setTimeout(tick, 0);
      return;
    }
    finish();
  };
  setTimeout(tick, 0);
  return prebuild;
}

// 重整动画 finalize 后调用: 把 canonical records 重置为未取 + 重建合并 mesh
// (assign 中已飞的 mesh 由调用方在外部回收/销毁)
// P2 优化: 传入 prebuild (飞行期间分帧预构建) 且已完成时直接采用其 records/backRecords
// 与 geometry, 跳过同步的 136 次 clone+merge; 未完成则取消之并走原有同步重建路径 (回退)。
export function resetWallToCanonical(prebuild?: WallPrebuild | null) {
  const FULL = CFG.wall.perSide * CFG.wall.layers * 4;
  if (!sceneRefs.wallGroup) {
    sceneRefs.wallGroup = new THREE.Group();
    if (sceneRefs.seatPivot) sceneRefs.seatPivot.add(sceneRefs.wallGroup);
  }
  if (prebuild && prebuild.done && prebuild.geometry && TileFactory.backMats) {
    sceneRefs.wallRecords = prebuild.records;
    sceneRefs.wallBackRecords = prebuild.backRecords;
    sceneRefs.wallCursor = 0;
    sceneRefs.wallBackCursor = 0;
    if (sceneRefs.wallMesh) {
      if (sceneRefs.wallMesh.geometry) sceneRefs.wallMesh.geometry.dispose();
      sceneRefs.wallMesh.geometry = prebuild.geometry;
      sceneRefs.wallMesh.visible = true;
    } else {
      const mesh = new THREE.Mesh(prebuild.geometry, TileFactory.backMats);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      sceneRefs.wallMesh = mesh;
      sceneRefs.wallGroup.add(mesh);
    }
    prebuild.geometry = null; // 所有权已移交场景, 防止外部 cancel 误 dispose
    return;
  }
  if (prebuild) cancelWallPrebuild(prebuild);
  const positions = generateWallPositions(FULL);
  sceneRefs.wallRecords = positions.map((p) => ({ ...p, taken: false }));
  const byPosKey = new Map<string, WallRecord>();
  const keyOf = (p: { x: number; y: number; z: number }) =>
    `${Math.round(p.x * 1000)}_${Math.round(p.y * 1000)}_${Math.round(p.z * 1000)}`;
  for (const r of sceneRefs.wallRecords) byPosKey.set(keyOf(r), r);
  const backPositions = generateWallBackPositions(FULL);
  sceneRefs.wallBackRecords = backPositions.map((p) => byPosKey.get(keyOf(p))!).filter(Boolean);
  sceneRefs.wallCursor = 0;
  sceneRefs.wallBackCursor = 0;
  sceneRefs.wallMesh = null; // buildWallMesh 会重建
  buildWallMesh();
}

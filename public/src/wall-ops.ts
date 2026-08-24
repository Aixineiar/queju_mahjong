// ============================================================
// wall-ops.ts — 牌墙合并 mesh 操作 (P1-3 修复的运行时层)
// ============================================================
// 把牌墙 136 张牌合并为单条 BufferGeometry, DrawCall 从 136 降到 1。
// 此模块独立于 scene.ts 与 board.ts, 避免二者相互 import 造成循环依赖。
// scene.ts 的 buildWalls/popWallTile*/setWallStart 通过 wall-ops 完成合并 mesh 的构建/重建;
// board.ts 的 resetBoard(animate) 通过 dissolveWallToMeshes/resetWallToCanonical 完成重整动画的拆解/收编。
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

// 为再来一局重整动画提供「拆解合并 mesh 为独立 mesh」入口
// 返回每个未取记录对应的独立 back-tile mesh (位置已设), 同时移除合并 mesh
export function dissolveWallToMeshes(): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  for (const rec of sceneRefs.wallRecords) {
    if (rec.taken) continue;
    const mesh = TileFactory.createBack();
    _wallTileObj.position.set(rec.x, rec.y, rec.z);
    _wallTileObj.rotation.set(0, rec.rotY, 0, 'YXZ');
    _wallTileObj.rotateX(Math.PI / 2);
    _wallTileObj.updateMatrix();
    mesh.matrixAutoUpdate = false;
    mesh.applyMatrix4(_wallTileObj.matrix);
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

// 重整动画 finalize 后调用: 把 canonical records 重置为未取 + 重建合并 mesh
// (assign 中已飞的 mesh 由调用方在外部 dispose)
export function resetWallToCanonical() {
  const FULL = CFG.wall.perSide * CFG.wall.layers * 4;
  if (!sceneRefs.wallGroup) {
    sceneRefs.wallGroup = new THREE.Group();
    if (sceneRefs.seatPivot) sceneRefs.seatPivot.add(sceneRefs.wallGroup);
  }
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

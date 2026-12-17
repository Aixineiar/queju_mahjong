// ============================================================
// wall-ops.ts — 牌墙合并 mesh 操作 (运行时层)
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
import { CFG, IS_MOBILE } from './constants.ts';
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

// ============ 预分配合并几何 + 逐牌顶点缓存 ============
// 每张牌的位姿是固定的 (canonical 136 个位置), 变的只是"哪些还没被取走"。
// 由此两点成立:
//   1. 逐牌顶点数据只需算一次, 存进 WeakMap —— 每局重建 record 对象时旧缓存
//      随对象一起被回收, 不需要手动失效逻辑;
//   2. 合并几何可按完整牌墙容量一次性预分配, 重建时把未取牌的数据 memcpy 进
//      已有 buffer, 再调整 groups / drawRange —— 零几何分配、零 clone。
// 否则每取一张牌都要 clone 剩余牌的几何并重新 merge, 单帧开销足以掉帧,
// 一局累计下来还会产生上 GB 级的临时分配。
const WALL_CAPACITY = CFG.wall.perSide * CFG.wall.layers * 4; // 136

interface TileVertices {
  position: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
}
const _tileCache = new WeakMap<WallRecord, TileVertices>();

let _mergedGeo: THREE.BufferGeometry | null = null;
let _mergedVPT = 0; // 每张牌的顶点数, 变化时需重建预分配 buffer

// 固定包围球: 由 canonical 136 个位置推出, 与"还剩哪些牌"无关。避免每次重建遍历
// 全部 39 万顶点 (本身就是毫秒级), 也不会被 buffer 尾部的空顶点污染包围球。
let _wallBoundingSphere: THREE.Sphere | null = null;
function wallBoundingSphere(): THREE.Sphere {
  if (_wallBoundingSphere) return _wallBoundingSphere;
  const halfDiag = Math.hypot(CFG.tile.w / 2, CFG.tile.h / 2, CFG.tile.d / 2);
  let maxR = 0;
  for (const p of generateWallPositions(WALL_CAPACITY)) {
    maxR = Math.max(maxR, Math.hypot(p.x, p.y, p.z) + halfDiag);
  }
  _wallBoundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), maxR);
  return _wallBoundingSphere;
}

function ensureMergedGeometry(baseGeo: THREE.BufferGeometry): THREE.BufferGeometry {
  const VPT = baseGeo.attributes.position.count;
  if (_mergedGeo && _mergedVPT === VPT) return _mergedGeo;
  const mk = (itemSize: number) => {
    const a = new THREE.BufferAttribute(new Float32Array(VPT * WALL_CAPACITY * itemSize), itemSize);
    a.setUsage(THREE.DynamicDrawUsage);
    return a;
  };
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', mk(3));
  geo.setAttribute('normal', mk(3));
  geo.setAttribute('uv', mk(2));
  geo.boundingSphere = wallBoundingSphere().clone();
  _mergedGeo = geo;
  _mergedVPT = VPT;
  return geo;
}

const _tileV = new THREE.Vector3();
const _tileNormalMat = new THREE.Matrix3();

// 计算某张牌变换后的顶点数据 (每个位置每局只算一次, 之后走缓存)
function tileVertices(baseGeo: THREE.BufferGeometry, rec: WallRecord): TileVertices {
  const cached = _tileCache.get(rec);
  if (cached) return cached;
  const VPT = baseGeo.attributes.position.count;
  const sp = baseGeo.attributes.position;
  const sn = baseGeo.attributes.normal;
  const su = baseGeo.attributes.uv;
  const mat = wallTileMatrix(rec);
  _tileNormalMat.getNormalMatrix(mat);
  const position = new Float32Array(VPT * 3);
  const normal = new Float32Array(VPT * 3);
  const uv = new Float32Array(VPT * 2);
  for (let v = 0; v < VPT; v++) {
    _tileV.fromBufferAttribute(sp, v).applyMatrix4(mat);
    position[v * 3] = _tileV.x;
    position[v * 3 + 1] = _tileV.y;
    position[v * 3 + 2] = _tileV.z;
    // 与 BufferGeometry.applyMatrix4 一致: applyMatrix3 后归一化
    _tileV.fromBufferAttribute(sn, v).applyMatrix3(_tileNormalMat).normalize();
    normal[v * 3] = _tileV.x;
    normal[v * 3 + 1] = _tileV.y;
    normal[v * 3 + 2] = _tileV.z;
    uv[v * 2] = su.getX(v);
    uv[v * 2 + 1] = su.getY(v);
  }
  const tv: TileVertices = { position, normal, uv };
  _tileCache.set(rec, tv);
  return tv;
}

// 合并牌墙投/收阴影: 只是 1 个 draw call, 但能让牌墙在桌面与彼此之间有真实遮挡。
// 两条构建路径 (buildWallMesh 的共享几何 / resetWallToCanonical 的预构建几何)
// 必须用同一份标记 —— 漏掉预构建分支, "再来一局"后牌墙会永久失去影子, 且因为
// 阴影贴图是按需更新, 肉眼很难第一时间发现。
function applyWallShadowFlags(mesh: THREE.Mesh): void {
  mesh.castShadow = !IS_MOBILE;
  mesh.receiveShadow = !IS_MOBILE;
}

// 基于未取的记录重建合并几何; 替换 sceneRefs.wallMesh.geometry
//
// 材质分组: mergeGeometries(geos, true) 会把每个输入 geometry 整体
// 作为 1 个 group, 不能保留 tile 内部的 6 个面分组。故手工按
// 「tile i 的 group gi 绝对 start = i*VPT + grp.start」addGroup,
// 让 materialIndex 0-5 正确映射到 TileFactory.backMats 6 材质数组:
//   0-3 (+X/-X/+Y/-Y) = sideMat 纯白, 4-5 (+Z/-Z) = backMat 雀纹。
// RoundedBoxGeometry 是 non-indexed, group.start/count 指顶点数组范围。
// DrawCall 1→6 仍远小于原 136, 不为合批牺牲视觉一致性。
export function buildWallMesh() {
  const baseGeo = TileFactory.geo as THREE.BufferGeometry | null;
  if (!baseGeo || !baseGeo.attributes.position) return;
  const geo = ensureMergedGeometry(baseGeo);
  const VPT = _mergedVPT;
  const dp = geo.getAttribute('position') as THREE.BufferAttribute;
  const dn = geo.getAttribute('normal') as THREE.BufferAttribute;
  const du = geo.getAttribute('uv') as THREE.BufferAttribute;
  const faceGroups = baseGeo.groups;

  // 顺序 memcpy 未取牌的顶点 —— 跳过 taken 即实现"牌墙减少", 无需重新分配几何
  let n = 0;
  for (const rec of sceneRefs.wallRecords) {
    if (rec.taken) continue;
    if (n >= WALL_CAPACITY) break; // 防御: 记录数超出预留容量
    const tv = tileVertices(baseGeo, rec);
    (dp.array as Float32Array).set(tv.position, n * VPT * 3);
    (dn.array as Float32Array).set(tv.normal, n * VPT * 3);
    (du.array as Float32Array).set(tv.uv, n * VPT * 2);
    n++;
  }

  if (n === 0) {
    // 牌墙全部取空: 隐藏 mesh 即可
    if (sceneRefs.wallMesh) sceneRefs.wallMesh.visible = false;
    return;
  }

  geo.clearGroups();
  for (let i = 0; i < n; i++) {
    for (const fg of faceGroups) {
      geo.addGroup(i * VPT + fg.start, fg.count, fg.materialIndex);
    }
  }
  // drawRange 与 group 在 WebGLRenderer 中取交集, 这里等于把绘制限制在已写区间
  geo.setDrawRange(0, n * VPT);
  // 只上传实际用到的区间 —— 否则每次重建都要重传整块 136 张牌的 buffer
  const used = n * VPT;
  for (const a of [dp, dn, du]) {
    a.clearUpdateRanges();
    a.addUpdateRange(0, used * a.itemSize);
    a.needsUpdate = true;
  }

  if (!sceneRefs.wallMesh) {
    // 首次构建: 创建 mesh + 加入 wallGroup
    if (!TileFactory.backMats) return; // init 前不应走到这里, 防御
    const mesh = new THREE.Mesh(geo, TileFactory.backMats);
    applyWallShadowFlags(mesh);
    sceneRefs.wallMesh = mesh;
    if (sceneRefs.wallGroup) sceneRefs.wallGroup.add(mesh);
  } else {
    if (sceneRefs.wallMesh.geometry !== geo) {
      // 换回共享几何 (例如上局用的是预构建的独立几何), 旧的已不再引用, 释放之
      sceneRefs.wallMesh.geometry.dispose();
      sceneRefs.wallMesh.geometry = geo;
    }
    sceneRefs.wallMesh.visible = true;
  }
}

// 该几何是否为本模块持有的共享预分配几何 —— 调用方据此决定能否 dispose。
// 共享几何跨局复用, 误 dispose 会导致下局重建后要重新上传整块 buffer。
export function isSharedWallGeometry(geo: THREE.BufferGeometry | null | undefined): boolean {
  return !!geo && geo === _mergedGeo;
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
    _wallTileObj.position.set(rec.x, rec.y, rec.z);
    _wallTileObj.rotation.set(0, rec.rotY, 0, 'YXZ');
    _wallTileObj.rotateX(Math.PI / 2);
    _wallTileObj.updateMatrix();
    mesh.applyMatrix4(_wallTileObj.matrix);
    // 必须恢复 matrixAutoUpdate, 否则矩阵被冻结 (matrix 不再从 position/quaternion 重算),
    // tweenBody 改 mesh.position/quaternion 对墙牌无效 (墙牌从不飞天)
    mesh.matrixAutoUpdate = true;
    meshes.push(mesh);
  }
  // 移除合并 mesh。共享的预分配几何必须保留 (下局继续复用), 只从场景摘除;
  // 只有非共享的独立几何 (如预构建产物) 才 dispose。
  if (sceneRefs.wallMesh) {
    if (sceneRefs.wallMesh.parent) sceneRefs.wallMesh.parent.remove(sceneRefs.wallMesh);
    if (!isSharedWallGeometry(sceneRefs.wallMesh.geometry)) {
      if (sceneRefs.wallMesh.geometry) sceneRefs.wallMesh.geometry.dispose();
    }
    sceneRefs.wallMesh = null;
  }
  return meshes;
}

// ============ 飞行期间分帧预构建 (阶段2 优化: finalize 零成本替换) ============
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
// 阶段2 优化: 传入 prebuild (飞行期间分帧预构建) 且已完成时直接采用其 records/backRecords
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
      // 共享的预分配几何保留复用; 只有旧的独立几何 (上一局预构建产物) 才释放
      if (!isSharedWallGeometry(sceneRefs.wallMesh.geometry)) {
        if (sceneRefs.wallMesh.geometry) sceneRefs.wallMesh.geometry.dispose();
      }
      sceneRefs.wallMesh.geometry = prebuild.geometry;
      sceneRefs.wallMesh.visible = true;
    } else {
      const mesh = new THREE.Mesh(prebuild.geometry, TileFactory.backMats);
      applyWallShadowFlags(mesh);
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

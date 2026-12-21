// ============================================================
// scene/wall-view.ts — 牌墙取牌视图层 (从 scene.ts 拆出)
// ------------------------------------------------------------
// 职责: 把服务端权威的摸牌事件映射到客户端牌墙 mesh 上 —
// buildWalls (canonical 记录), setWallStart (骰子定起点),
// popWallTile* (发牌/摸牌取牌位), popWallTileBack (杠后补牌)。
// 权威状态 (dealCursor/backCursor) 在服务端 GameCore, 本模块只做
// 视觉消耗; 合并 mesh 的构建/重建在 wall-ops.ts。
// ------------------------------------------------------------
import * as THREE from 'three';
import { sceneRefs } from '../state/scene-refs.ts';
import { CFG, LAYER_Y, dlog } from '../constants.ts';
import { generateWallPositions, generateWallBackPositions, type WallRecord } from '../core/wall-positions.ts';
import { buildWallMesh, takeWallRecord } from '../wall-ops.ts';
import { setShadowDirty } from './shadow.ts';

// 牌墙坐标键 (浮点舍入到毫米级, 用于正反两份记录互相查表)
export function wallPosKey(p: { x: number; y: number; z: number }): string {
  return `${Math.round(p.x * 1000)}_${Math.round(p.y * 1000)}_${Math.round(p.z * 1000)}`;
}

export function buildWalls() {
  sceneRefs.wallCursor = 0;
  sceneRefs.wallBackCursor = 0;
  // 重建前先清理旧 wallGroup (如果存在), 避免新旧 wallGroup 叠加
  if (sceneRefs.wallGroup && sceneRefs.wallGroup.parent) {
    sceneRefs.wallGroup.parent.remove(sceneRefs.wallGroup);
  }
  sceneRefs.wallGroup = new THREE.Group();
  sceneRefs.seatPivot!.add(sceneRefs.wallGroup as THREE.Group);
  sceneRefs.wallMesh = null; // 重置 mesh 引用, buildWallMesh 会重建

  // 用 generateWallPositions 生成 canonical 136 个记录 (与原 buildWalls 网格顺序一致),
  // wallBackRecords 通过位置 key 反查引用同一组 WallRecord 对象, 保证 taken 标记双向同步
  const FULL = CFG.wall.perSide * CFG.wall.layers * 4; // 136
  const positions = generateWallPositions(FULL);
  sceneRefs.wallRecords = positions.map((p) => ({ ...p, taken: false }));
  const byPosKey = new Map<string, WallRecord>();
  for (const r of sceneRefs.wallRecords) byPosKey.set(wallPosKey(r), r);
  const backPositions = generateWallBackPositions(FULL);
  sceneRefs.wallBackRecords = backPositions.map((p) => byPosKey.get(wallPosKey(p))!).filter(Boolean);

  buildWallMesh();
  // 牌墙换了几何 (136 张合并 mesh): 阴影贴图必须重算
  setShadowDirty();
}

// popWallTile: 取牌墙下一张 (正常发牌/摸牌用)
export function popWallTile() {
  while (sceneRefs.wallCursor < sceneRefs.wallRecords.length && sceneRefs.wallRecords[sceneRefs.wallCursor]?.taken)
    sceneRefs.wallCursor++;
  const rec = sceneRefs.wallRecords[sceneRefs.wallCursor++];
  if (!rec || rec.taken) return { x: 0, y: LAYER_Y[0] + 1, z: 0 };
  return takeWallRecord(rec);
}

// setWallStart — 按骰子点数确定发牌起点 (数人数列)
//
// 口径必须与服务端一致: 服务端 deck 是线性数组, dealCursor 从 0 递增,
// 骰子点数只决定"视觉上的起点", 不会少发牌。因此这里**不能**把骰子跳过
// 的那几张标记为 taken —— 那会让客户端可取的记录比服务端少 2~12 张,
// 每局最后几张摸牌会从桌心凭空冒出, 3D 牌墙也比 UI 余牌数少。
// 正确做法: 把这批牌重排到数组末尾, 当作"牌尾"(dice 决定的留牌段),
// wallCursor 归 0; 前端 wallCursor 语义 = "已取数", 与服务端 dealCursor 对齐。
export function setWallStart(dealerSeat: number, diceSum: number, diceMin: number) {
  const tilesPerSide = CFG.wall.perSide * CFG.wall.layers; // 34
  const targetSeat = (dealerSeat + diceSum - 1) % 4;
  const startSide = targetSeat;

  const skipTiles = Math.min(diceMin * 2, tilesPerSide);

  // 两份记录必须是彼此的排列 (引用同一批 WallRecord 对象)。集合对不上时,
  // 杠后补牌会退化成桌面中心凭空冒出、牌墙视觉上不减少, 且症状只在部分点数下
  // 出现, 极难排查 —— 所以这里显式报警而不是静默出错。
  if (sceneRefs.wallBackRecords.length !== sceneRefs.wallRecords.length) {
    console.error(
      `[wall] wallBackRecords(${sceneRefs.wallBackRecords.length}) 与 wallRecords(${sceneRefs.wallRecords.length}) 数量不一致, ` +
        `杠后补牌会从桌面中心冒出。检查 generateWallBackPositions 是否仍是 generateWallPositions 的排列。`
    );
  }

  // 重排 records, 让目标面排到最前面, 后续面按顺时针跟在后面
  if (startSide > 0) {
    const newRecords: WallRecord[] = [];
    const newBackRecords: WallRecord[] = [];
    for (let si = 0; si < 4; si++) {
      const srcSide = (startSide + si) % 4;
      const srcStart = srcSide * tilesPerSide;
      for (let i = 0; i < tilesPerSide; i++) {
        const rec = sceneRefs.wallRecords[srcStart + i];
        if (rec) newRecords.push(rec);
      }
    }
    // 不能假设能被 4 整除: 一旦 wallBackRecords 少了几条, length/4 会得到
    // 小数步长, arr[小数] 取到 undefined 后又原样写回数组, 于是每次杠的补牌
    // 都从桌面中心冒出。向上取整 + 逐项判空兜底。
    const wallBackPerSide = Math.ceil(sceneRefs.wallBackRecords.length / 4);
    for (let si = 0; si < 4; si++) {
      const srcSide = (startSide + 3 - si) % 4;
      const srcStart = srcSide * wallBackPerSide;
      for (let i = 0; i < wallBackPerSide; i++) {
        const rec = sceneRefs.wallBackRecords[srcStart + i];
        if (rec) newBackRecords.push(rec);
      }
    }
    for (let i = 0; i < sceneRefs.wallRecords.length; i++) {
      const rec = newRecords[i];
      if (rec) sceneRefs.wallRecords[i] = rec;
    }
    for (let i = 0; i < sceneRefs.wallBackRecords.length; i++) {
      const rec = newBackRecords[i];
      if (rec) sceneRefs.wallBackRecords[i] = rec;
    }
  }

  // 骰子点出的"留作牌尾"段: 从队首挪到队尾 (不标记 taken)
  if (skipTiles > 0) {
    const head = sceneRefs.wallRecords.splice(0, skipTiles);
    sceneRefs.wallRecords.push(...head);
    // wallBackRecords 同步轮换: 把这组头记录按相同顺序移到队尾,
    // 保持两数组互为同一批 WallRecord 对象的排列 (杠后摸牌不错位)。
    const headSet = new Set(head);
    sceneRefs.wallBackRecords = [...sceneRefs.wallBackRecords.filter((r) => !headSet.has(r)), ...head];
  }

  sceneRefs.wallCursor = 0;
  buildWallMesh();
  dlog(
    `[wall] 摸牌规则: 庄家seat=${dealerSeat} 点数和=${diceSum} 最小=${diceMin} → 数到seat=${targetSeat}(面${startSide}) 牌尾${skipTiles}张+records重排(起始面${startSide}), wallCursor=0`
  );
}

// 跳牌取牌顺序 (相对于跳牌开始时的 wallCursor):
//   wallRecords 顺序: [top0, bot0, top1, bot1, top2, bot2, ...]
//   跳牌5张顺序: top0(庄), top2(庄), bot0(闲1), top1(闲2), bot1(闲3)
//   即 offset: [0, 4, 1, 2, 3]
let _jumpDealOffsets: number[] | null = null;
let _jumpDealIndex = 0;
let _jumpDealBaseCursor = 0;

export function startJumpDeal() {
  _jumpDealOffsets = [0, 4, 1, 2, 3];
  _jumpDealIndex = 0;
  _jumpDealBaseCursor = sceneRefs.wallCursor;
  while (_jumpDealBaseCursor < sceneRefs.wallRecords.length && sceneRefs.wallRecords[_jumpDealBaseCursor]?.taken)
    _jumpDealBaseCursor++;
}

export function popWallTileJumpDeal() {
  if (!_jumpDealOffsets || _jumpDealIndex >= _jumpDealOffsets.length) {
    return popWallTile();
  }
  const offset = _jumpDealOffsets[_jumpDealIndex];
  const idx = _jumpDealBaseCursor + offset;
  _jumpDealIndex++;
  if (_jumpDealIndex >= _jumpDealOffsets.length) {
    _jumpDealOffsets = null;
  }
  if (idx >= sceneRefs.wallRecords.length || !sceneRefs.wallRecords[idx] || sceneRefs.wallRecords[idx].taken) {
    return popWallTile();
  }
  return takeWallRecord(sceneRefs.wallRecords[idx]);
}

export function popWallTileBack() {
  while (
    sceneRefs.wallBackCursor < sceneRefs.wallBackRecords.length &&
    sceneRefs.wallBackRecords[sceneRefs.wallBackCursor]?.taken
  )
    sceneRefs.wallBackCursor++;
  const rec = sceneRefs.wallBackRecords[sceneRefs.wallBackCursor++];
  if (!rec || rec.taken) return { x: 0, y: LAYER_Y[0] + 1, z: 0 };
  return takeWallRecord(rec);
}

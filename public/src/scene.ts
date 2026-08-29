// ============================================================
// scene.ts — 桌子 / 牌墙 / 骰子 / 灯光 / 环境场景
// ============================================================
import * as THREE from 'three';
import * as CANNON from './physics.ts';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { TileFactory } from './tile-factory.ts';
import { Tex } from './tex.ts';
import { world } from './physics.ts';
import { sceneRefs } from './state/scene-refs.ts';
import { CFG, LAYER_Y, MY_SEAT, DIR_NAME, pivotRotYForSeat, IS_MOBILE, dlog } from './constants.ts';
import { showDiceResult } from './animation/dice-anims.ts';
import { generateWallPositions, generateWallBackPositions, type WallRecord } from './wall-positions.ts';
import { buildWallMesh, takeWallRecord } from './wall-ops.ts';

// C2 清理: 原 const _tmpQ = new THREE.Quaternion() 是 P1-4 删除 buildTablePhysics
// 时遗留的孤儿对象, 0 引用, 删除。animation/core.ts:20 有同名独立 _tmpQ, 那边才在用。

function setCam(dist: any, polarDeg: any, aziDeg: any) {
  const p = (polarDeg * Math.PI) / 180,
    a = (aziDeg * Math.PI) / 180;
  sceneRefs.camera!.position.set(
    dist * Math.sin(p) * Math.cos(a),
    dist * Math.cos(p),
    dist * Math.sin(p) * Math.sin(a)
  );
}

// buildTableMesh 独立构建桌面 mesh (P1-4 修复后物理体已删除, 无需共享 layout 给物理层)
// 视觉与物理各自独立修改, 职责单一
function tableLayout() {
  const { outerSize, holeSize, feltHeight, woodHeight, rimWidth } = CFG.table;
  const { trayBottomY, glassY } = CFG.dice;
  const halfOuter = outerSize / 2,
    halfHole = holeSize / 2;
  const feltWidth = (outerSize - holeSize - 2 * rimWidth) / 2;
  const feltY = feltHeight / 2,
    frameY = woodHeight / 2,
    frameThickness = rimWidth;
  const trayDepth = 0.6;
  const trayBottomCenterY = trayBottomY - trayDepth / 2;
  const wallH = glassY - trayBottomY,
    wallCenterY = trayBottomY + wallH / 2,
    wallThick = 0.15;
  return {
    outerSize,
    holeSize,
    feltHeight,
    woodHeight,
    rimWidth,
    trayBottomY,
    glassY,
    halfOuter,
    halfHole,
    feltWidth,
    feltY,
    frameY,
    frameThickness,
    trayDepth,
    trayBottomCenterY,
    wallH,
    wallCenterY,
    wallThick,
  };
}

// 渲染几何: 桌面 + 骰子盘 + 桌腿 (Three.js Mesh)
function buildTableMesh(layout: any, materials: any) {
  const {
    outerSize,
    holeSize,
    woodHeight,
    feltHeight,
    halfOuter,
    halfHole,
    feltWidth,
    feltY,
    frameY,
    frameThickness,
    trayBottomY: _trayBottomY,
    glassY,
    trayBottomCenterY,
    wallH,
    wallCenterY,
    wallThick,
  } = layout;
  const { woodMat, feltMat, trayMat, glassMat, goldMat } = materials;
  const g = new THREE.Group();

  // 桌框改用圆角盒 (倒角木框, 比直角更精致); 半径小于最短边一半
  const frameRadius = 0.09;
  for (const sz of [1, -1]) {
    const m = new THREE.Mesh(new RoundedBoxGeometry(outerSize, woodHeight, frameThickness, 3, frameRadius), woodMat);
    m.position.set(0, frameY, sz * (halfOuter - frameThickness / 2));
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  }
  for (const sx of [1, -1]) {
    const m = new THREE.Mesh(
      new RoundedBoxGeometry(frameThickness, woodHeight, outerSize - 2 * frameThickness, 3, frameRadius),
      woodMat
    );
    m.position.set(sx * (halfOuter - frameThickness / 2), frameY, 0);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  }
  for (const sz of [1, -1]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(outerSize - 2 * frameThickness, feltHeight, feltWidth), feltMat);
    m.position.set(0, feltY, sz * (halfHole + feltWidth / 2));
    m.receiveShadow = true;
    g.add(m);
  }
  for (const sx of [1, -1]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(feltWidth, feltHeight, holeSize), feltMat);
    m.position.set(sx * (halfHole + feltWidth / 2), feltY, 0);
    m.receiveShadow = true;
    g.add(m);
  }

  // 骰子盘
  const trayBottom = new THREE.Mesh(new THREE.BoxGeometry(holeSize, layout.trayDepth, holeSize), trayMat);
  trayBottom.position.set(0, trayBottomCenterY, 0);
  g.add(trayBottom);

  for (const sz of [1, -1]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(holeSize, wallH, wallThick), trayMat);
    m.position.set(0, wallCenterY, sz * (halfHole - wallThick / 2));
    g.add(m);
  }
  for (const sx of [1, -1]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(wallThick, wallH, holeSize - 2 * wallThick), trayMat);
    m.position.set(sx * (halfHole - wallThick / 2), wallCenterY, 0);
    g.add(m);
  }
  const glass = new THREE.Mesh(new THREE.BoxGeometry(holeSize, 0.05, holeSize), glassMat);
  glass.position.set(0, glassY, 0);
  g.add(glass);

  // 金边镶饰 (点缀高光, 提升桌面档次)
  const inlayY = feltHeight + 0.02;
  // 矩形金边工具: 在 ±half 处围一圈细金条
  const goldRing = (half: number, w: number, h: number) => {
    for (const sz of [1, -1]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(half * 2 + w, h, w), goldMat);
      m.position.set(0, inlayY, sz * half);
      m.castShadow = true;
      g.add(m);
    }
    for (const sx of [1, -1]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, half * 2 - w), goldMat);
      m.position.set(sx * half, inlayY, 0);
      m.castShadow = true;
      g.add(m);
    }
  };
  // 骰盘洞口金边
  goldRing(halfHole + 0.07, 0.14, 0.06);
  // 台面外圈金边 (绒布与木框交界处, 框住整个牌桌)
  goldRing(halfOuter - frameThickness - 0.1, 0.14, 0.05);

  const legSize = 0.8,
    legH = 4,
    legOff = outerSize / 2 - 1.5;
  for (let i = 0; i < 4; i++) {
    const sx = i & 1 ? 1 : -1,
      sz = i & 2 ? 1 : -1;
    const leg = new THREE.Mesh(new RoundedBoxGeometry(legSize, legH, legSize, 3, 0.1), woodMat);
    leg.position.set(sx * legOff, -legH / 2 + 0.2, sz * legOff);
    leg.castShadow = true;
    g.add(leg);
  }
  sceneRefs.seatPivot!.add(g);
}

// P1-4 修复: 删除 buildTablePhysics (14 个无效碰撞体 + 4 组 ContactMaterial)。
// physics.ts 的 world.step 是 no-op, 所有 KINEMATIC Body 位置由动画系统驱动,
// 这些物理体对渲染与动画零影响, 只增加内存与维护误导。下文 buildTable 仅构建 mesh。
function buildTable() {
  const layout = tableLayout();
  // 木框: 深色胡桃木纹 + 清漆罩光 (clearcoat), 高档漆面质感
  const woodTex = Tex.makeWood();
  woodTex.repeat.set(2, 2);
  const woodMat = new THREE.MeshPhysicalMaterial({
    map: woodTex,
    color: '#7a4a26',
    roughness: 0.38,
    metalness: 0.12,
    clearcoat: 0.7,
    clearcoatRoughness: 0.28,
  });
  // 台面绒布: 沉稳的赌桌绿 + 细噪点织物纹
  const feltTex = Tex.makeFelt();
  feltTex.repeat.set(6, 6);
  const feltMat = new THREE.MeshStandardMaterial({
    map: feltTex,
    color: '#2c8c54',
    roughness: 0.95,
    metalness: 0.0,
  });
  const trayMat = new THREE.MeshStandardMaterial({ color: '#1c1c1c', roughness: 0.7, metalness: 0.15 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    transparent: true,
    opacity: 0.18,
    roughness: 0.08,
    metalness: 0.6,
  });
  // 金边镶饰: 抛光黄铜质感
  const goldMat = new THREE.MeshStandardMaterial({
    color: '#d4af37',
    roughness: 0.28,
    metalness: 0.9,
    emissive: '#3a2c08',
  });
  buildTableMesh(layout, { woodMat, feltMat, trayMat, glassMat, goldMat });
  return { feltMat };
}

function buildDice() {
  const size = CFG.dice.size;
  // 圆角骰子 (真实骰子倒角), 与物理体 (仍为直角 Box) 尺寸一致, 不影响点数判定
  const geo = new RoundedBoxGeometry(size, size, size, 4, size * 0.14);
  const halfExtents = new CANNON.Vec3(size / 2, size / 2, size / 2);
  const startY = CFG.dice.trayBottomY + size / 2 + 0.02;
  const { diceMeshes, diceBodies } = sceneRefs;
  // 共享 6 个骰子面材质 (两个骰子的相同点数面复用同一纹理, 节省 6×65KB = 390KB GPU 内存)
  const sharedDiceMats = [1, 2, 3, 4, 5, 6].map(
    (n: any) => new THREE.MeshStandardMaterial({ map: Tex.makeDiceFace(n), roughness: 0.3, metalness: 0.04 })
  );
  for (let i = 0; i < 2; i++) {
    const mesh = new THREE.Mesh(geo, sharedDiceMats);
    mesh.castShadow = true;
    sceneRefs.seatPivot!.add(mesh);
    diceMeshes.push(mesh);
    const body = new CANNON.Body({
      mass: 0,
      type: CANNON.Body.KINEMATIC,
      shape: new CANNON.Box(halfExtents),
      position: new CANNON.Vec3(-0.55 + i * 1.1, startY, 0),
    });
    world.addBody(body);
    diceBodies.push(body);
  }
}

// showDiceResult 的实现在 animation/dice-anims.ts, 此处 re-export 保持调用方 (handlers/dice-deal.ts) 兼容

// ============ 方位标 + 庄家位标记 (桌面四边中点) ============
// 东南西北四个方位字平贴在中央骰盘与弃牌区之间的绒布空档上;
// 庄家标记 ("庄" 金底圆牌) 由 setDealerMark 随 PHASE.DEAL / 重连恢复定位。
// 位置避让: 方位字半径 2.5 / 庄标半径 3.35, 均小于弃牌区内沿 3.8,
// 不与弃牌、牌墙 (7.6)、中央骰盘 (1.7) 任何一方重叠。
const SEAT_MARK_R = 2.5;
const DEALER_MARK_R = 3.35;
// 平贴姿态: 先绕自身法线自旋 (rotation.z / group rotation.y), 再绕 X 放平
// seat 0=南(z+) 1=西(x-) 2=北(z-) 3=东(x+), 与 SEAT_TRACK 方位一致
const SEAT_MARK_ROT = [0, -Math.PI / 2, Math.PI, Math.PI / 2];

function _seatMarkPos(seat: number, r: number): { x: number; z: number } {
  if (seat === 0) return { x: 0, z: r };
  if (seat === 1) return { x: -r, z: 0 };
  if (seat === 2) return { x: 0, z: -r };
  return { x: r, z: 0 };
}

function _makeCharTexture(ch: string, coin: boolean): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d')!;
  if (coin) {
    // 庄家标记: 深底圆牌 + 金环
    ctx.beginPath();
    ctx.arc(128, 128, 116, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(20,16,12,0.88)';
    ctx.fill();
    ctx.lineWidth = 10;
    ctx.strokeStyle = '#d4a04c';
    ctx.stroke();
  }
  ctx.font = 'bold 150px "PingFang SC","Microsoft YaHei",serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = coin ? '#f4d999' : 'rgba(212,160,76,0.92)';
  ctx.fillText(ch, 128, 138);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function buildSeatMarks() {
  const y = CFG.table.feltHeight + 0.015;
  for (let s = 0; s < 4; s++) {
    const p = _seatMarkPos(s, SEAT_MARK_R);
    const mat = new THREE.MeshBasicMaterial({
      map: _makeCharTexture(DIR_NAME[s], false),
      transparent: true,
      depthWrite: false,
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.0), mat);
    m.position.set(p.x, y, p.z);
    m.rotation.x = -Math.PI / 2;
    m.rotation.z = SEAT_MARK_ROT[s];
    m.renderOrder = 1;
    sceneRefs.seatPivot!.add(m);
  }
  // 庄家位标记 (初始隐藏, setDealerMark 定位)
  const mark = new THREE.Group();
  const d = new THREE.Mesh(
    new THREE.PlaneGeometry(0.7, 0.7),
    new THREE.MeshBasicMaterial({ map: _makeCharTexture('庄', true), transparent: true, depthWrite: false })
  );
  d.rotation.x = -Math.PI / 2;
  d.renderOrder = 1;
  mark.add(d);
  mark.visible = false;
  sceneRefs.seatPivot!.add(mark);
  sceneRefs.dealerMark = mark;
}

// 庄家位标记定位 (seat 0-3; 无效值隐藏)
function setDealerMark(seat: number) {
  const mark = sceneRefs.dealerMark;
  if (!mark) return;
  if (seat == null || seat < 0 || seat > 3) {
    mark.visible = false;
    return;
  }
  const p = _seatMarkPos(seat, DEALER_MARK_R);
  mark.position.set(p.x, CFG.table.feltHeight + 0.015, p.z);
  mark.rotation.y = SEAT_MARK_ROT[seat];
  mark.visible = true;
}

// ============ 牌墙 (P1-3 修复: 合并 mesh 模型) ============
// 墙牌始终面朝下, 观众永远看不到正面, 全部用共享背面材质。
// P1-3 改造: 136 张墙牌不再逐张 createBack() 为独立 mesh, 而是合并为
// 单条 BufferGeometry + 共享 backMat, DrawCall 从 136 降到 1。
// 取牌墙某张时, 标记对应 WallRecord.taken=true 并 buildWallMesh() 重建合并几何。

function buildWalls() {
  sceneRefs.wallCursor = 0;
  sceneRefs.wallBackCursor = 0;
  // 重建前先清理旧 wallGroup (如果存在), 避免新旧 wallGroup 叠加
  if (sceneRefs.wallGroup && sceneRefs.wallGroup.parent) {
    sceneRefs.wallGroup.parent.remove(sceneRefs.wallGroup);
  }
  sceneRefs.wallGroup = new THREE.Group();
  sceneRefs.seatPivot!.add(sceneRefs.wallGroup);
  sceneRefs.wallMesh = null; // 重置 mesh 引用, buildWallMesh 会重建

  // P1-3: 用 generateWallPositions 生成 canonical 136 个记录 (与原 buildWalls 网格顺序一致),
  // wallBackRecords 通过位置 key 反查引用同一组 WallRecord 对象, 保证 taken 标记双向同步
  const FULL = CFG.wall.perSide * CFG.wall.layers * 4; // 136
  const positions = generateWallPositions(FULL);
  sceneRefs.wallRecords = positions.map((p) => ({ ...p, taken: false }));
  const byPosKey = new Map<string, WallRecord>();
  const keyOf = (p: { x: number; y: number; z: number }) =>
    `${Math.round(p.x * 1000)}_${Math.round(p.y * 1000)}_${Math.round(p.z * 1000)}`;
  for (const r of sceneRefs.wallRecords) byPosKey.set(keyOf(r), r);
  const backPositions = generateWallBackPositions(FULL);
  sceneRefs.wallBackRecords = backPositions.map((p) => byPosKey.get(keyOf(p))!).filter(Boolean);

  buildWallMesh();
}

// popWallTile: 取牌墙下一张 (正常发牌/摸牌用)
function popWallTile() {
  while (
    sceneRefs.wallCursor < sceneRefs.wallRecords.length &&
    sceneRefs.wallRecords[sceneRefs.wallCursor]?.taken
  )
    sceneRefs.wallCursor++;
  const rec = sceneRefs.wallRecords[sceneRefs.wallCursor++];
  if (!rec || rec.taken) return { x: 0, y: LAYER_Y[0] + 1, z: 0 };
  return takeWallRecord(rec);
}

// setWallStart — 按骰子点数确定发牌起点 (数人数列), 详见上方注释
function setWallStart(dealerSeat: any, diceSum: any, diceMin: any) {
  const tilesPerSide = CFG.wall.perSide * CFG.wall.layers; // 34
  const targetSeat = (dealerSeat + diceSum - 1) % 4;
  const startSide = targetSeat;
  const sideStart = startSide * tilesPerSide;
  const sideEnd = sideStart + tilesPerSide;

  const skipTiles = diceMin * 2;
  let actualSkip = 0;
  for (let i = sideStart; i < sideStart + skipTiles && i < sideEnd; i++) {
    const rec = sceneRefs.wallRecords[i];
    if (rec && !rec.taken) {
      rec.taken = true;
      actualSkip++;
    }
  }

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
    // 不能假设能被 4 整除: 历史上 wallBackRecords 只有 130 条, 130/4 = 32.5
    // 会让 srcStart 变成小数, arr[32.5] 取到 undefined 后又原样写回数组,
    // 于是约 3/4 的局面里每次杠的补牌都从中心冒出。向上取整 + 逐项判空兜底。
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

  sceneRefs.wallCursor = skipTiles;
  buildWallMesh();
  dlog(
    `[wall] 摸牌规则: 庄家seat=${dealerSeat} 点数和=${diceSum} 最小=${diceMin} → 数到seat=${targetSeat}(面${startSide}) 跳过${actualSkip}张+records重排(起始面${startSide}), wallCursor=${sceneRefs.wallCursor}`
  );
}

// 跳牌取牌顺序 (相对于跳牌开始时的 wallCursor):
//   wallRecords 顺序: [top0, bot0, top1, bot1, top2, bot2, ...]
//   跳牌5张顺序: top0(庄), top2(庄), bot0(闲1), top1(闲2), bot1(闲3)
//   即 offset: [0, 4, 1, 2, 3]
let _jumpDealOffsets: number[] | null = null;
let _jumpDealIndex = 0;
let _jumpDealBaseCursor = 0;

function startJumpDeal() {
  _jumpDealOffsets = [0, 4, 1, 2, 3];
  _jumpDealIndex = 0;
  _jumpDealBaseCursor = sceneRefs.wallCursor;
  while (_jumpDealBaseCursor < sceneRefs.wallRecords.length && sceneRefs.wallRecords[_jumpDealBaseCursor]?.taken)
    _jumpDealBaseCursor++;
}

function popWallTileJumpDeal() {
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

function popWallTileBack() {
  while (
    sceneRefs.wallBackCursor < sceneRefs.wallBackRecords.length &&
    sceneRefs.wallBackRecords[sceneRefs.wallBackCursor]?.taken
  )
    sceneRefs.wallBackCursor++;
  const rec = sceneRefs.wallBackRecords[sceneRefs.wallBackCursor++];
  if (!rec || rec.taken) return { x: 0, y: LAYER_Y[0] + 1, z: 0 };
  return takeWallRecord(rec);
}

// ============ 灯光 / 环境场景 ============
function buildLights() {
  // 柔和补光: 避免暗部死黑, 又不过曝 (配合 IBL 环境反射)
  const amb = new THREE.AmbientLight('#7d6c4c', 0.62);
  const hemi = new THREE.HemisphereLight('#fff4dd', '#5c4c36', 0.72);
  const key = new THREE.DirectionalLight('#ffe6bc', 1.55);
  key.position.set(6, 14, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -12;
  key.shadow.camera.right = 12;
  key.shadow.camera.top = 12;
  key.shadow.camera.bottom = -12;
  key.shadow.camera.near = 1;
  key.shadow.camera.far = 40;
  key.shadow.bias = -0.0005;
  key.shadow.radius = 4;
  const fill = new THREE.PointLight('#ffb27a', 0.5, 34, 2);
  fill.position.set(-7, 5, -5);
  const rim = new THREE.PointLight('#8fd0b4', 0.4, 34, 2);
  rim.position.set(7, 4, 7);
  // 桌面顶部聚光: 让牌桌成为视觉焦点 (强度降低, 避免牌面过曝)
  const spot = new THREE.SpotLight('#fff3da', 1.7, 32, Math.PI * 0.34, 0.5, 1.3);
  spot.position.set(0, 12, 0);
  spot.target.position.set(0, 0, 0);
  sceneRefs.scene!.add(amb, hemi, key, fill, rim, spot, spot.target);
  return { key, fill, rim, spot, amb };
}

// 环境场景: 木地板 + 暖色房间墙面 + 渐变天幕 + IBL 环境光
// 取代原本纯黑背景, 营造温暖的麻将茶室氛围
function buildEnvironment() {
  const scene = sceneRefs.scene!;
  // 暖色渐变天幕 (替代纯黑背景)
  scene.background = Tex.makeBackground();
  // 基于图像的环境光 (RoomEnvironment): 柔和补光 + 材质反射, 消除死黑暗部
  const pmrem = new THREE.PMREMGenerator(sceneRefs.renderer!);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.5; // 降低 IBL 强度, 避免牌面/绒布过曝
  pmrem.dispose();

  const env = new THREE.Group();
  const floorY = -3.85; // 桌腿底部约 -3.8, 地板紧贴其下
  const roomHalf = 70,
    wallDist = 58,
    wallH = 46;

  // 木地板
  const floorTex = Tex.makeFloor();
  floorTex.repeat.set(8, 8);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(roomHalf * 2, roomHalf * 2),
    new THREE.MeshStandardMaterial({ map: floorTex, color: '#8a5f38', roughness: 0.75, metalness: 0.04 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = floorY;
  floor.receiveShadow = true;
  env.add(floor);

  // 四面墙 (暖色灰泥), 法线朝内
  const wallMat = new THREE.MeshStandardMaterial({
    color: '#8d7658',
    roughness: 0.9,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  const wallGeo = new THREE.PlaneGeometry(roomHalf * 2, wallH);
  const mkWall = (x: number, z: number, ry: number) => {
    const w = new THREE.Mesh(wallGeo, wallMat);
    w.position.set(x, floorY + wallH / 2, z);
    w.rotation.y = ry;
    env.add(w);
  };
  mkWall(0, -wallDist, 0);
  mkWall(0, wallDist, Math.PI);
  mkWall(-wallDist, 0, Math.PI / 2);
  mkWall(wallDist, 0, -Math.PI / 2);

  // 顶棚 (暖色, 遮住上方天幕硬边)
  const ceil = new THREE.Mesh(
    new THREE.PlaneGeometry(roomHalf * 2, roomHalf * 2),
    new THREE.MeshStandardMaterial({ color: '#493c2d', roughness: 1.0 })
  );
  ceil.rotation.x = Math.PI / 2;
  ceil.position.y = floorY + wallH;
  env.add(ceil);

  scene.add(env);
  return env;
}

// 初始化整个 Three.js 场景
function initScene() {
  const t0 = performance.now();
  const app = document.getElementById('app') as any;
  sceneRefs.scene = new THREE.Scene();
  // 背景与环境场景在 buildEnvironment() 中设置 (暖色天幕 + 房间, 不再是纯黑 + 浓雾)
  sceneRefs.camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.1, 200);
  setCam(26, 50, 42);
  const tRenderer = performance.now();
  // 移动端渲染降级 (关闭抗锯齿/限制 pixelRatio/关阴影, 提升 FPS), 判定统一走 constants.IS_MOBILE
  const isMobile = IS_MOBILE;
  sceneRefs.renderer! = new THREE.WebGLRenderer({
    antialias: !isMobile, // 移动端关闭抗锯齿 (GPU 开销大)
    powerPreference: isMobile ? 'low-power' : 'high-performance',
  });
  sceneRefs.renderer!.setSize(innerWidth, innerHeight);
  // 移动端限制 pixelRatio 为 1 (避免高 DPI 屏幕 GPU 过载), 桌面端允许 2
  sceneRefs.renderer!.setPixelRatio(isMobile ? 1 : Math.min(devicePixelRatio, 2));
  // 移动端关闭阴影 (GPU 开销大), 桌面端启用 PCFSoftShadowMap
  sceneRefs.renderer!.shadowMap.enabled = !isMobile;
  sceneRefs.renderer!.shadowMap.type = THREE.PCFSoftShadowMap;
  sceneRefs.renderer!.outputColorSpace = THREE.SRGBColorSpace;
  sceneRefs.renderer!.toneMapping = THREE.ACESFilmicToneMapping;
  sceneRefs.renderer!.toneMappingExposure = 0.98;
  app.appendChild(sceneRefs.renderer!.domElement);
  dlog(
    `[perf] WebGLRenderer init: ${(performance.now() - tRenderer).toFixed(1)}ms${isMobile ? ' (移动端降级)' : ''}`
  );

  const controls = new OrbitControls(sceneRefs.camera, sceneRefs.renderer!.domElement);
  sceneRefs.controls = controls;
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.minDistance = 12;
  controls.maxDistance = 42;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.target.set(0, 1.0, 0);
  controls.mouseButtons = {
    LEFT: THREE.MOUSE.ROTATE,
    MIDDLE: THREE.MOUSE.DOLLY,
    RIGHT: null,
  };

  // 监听 controls 交互, 设置 dirty 标记, 主循环仅在交互后 500ms 内调用 update
  controls.addEventListener('start', () => {
    sceneRefs._controlsDirty = true;
    sceneRefs._controlsIdle = 0;
  });
  controls.addEventListener('change', () => {
    sceneRefs._controlsDirty = true;
    sceneRefs._controlsIdle = 0;
  });

  sceneRefs.seatPivot! = new THREE.Group();
  sceneRefs.scene!.add(sceneRefs.seatPivot);

  const tTileFactory = performance.now();
  TileFactory.init();
  dlog(`[perf] TileFactory.init: ${(performance.now() - tTileFactory).toFixed(1)}ms`);

  const tTable = performance.now();
  sceneRefs.table = buildTable();
  dlog(`[perf] buildTable: ${(performance.now() - tTable).toFixed(1)}ms`);

  const tDice = performance.now();
  buildDice();
  dlog(`[perf] buildDice: ${(performance.now() - tDice).toFixed(1)}ms`);

  const tMarks = performance.now();
  buildSeatMarks();
  dlog(`[perf] buildSeatMarks: ${(performance.now() - tMarks).toFixed(1)}ms`);

  const tWalls = performance.now();
  buildWalls();
  dlog(
    `[perf] buildWalls: ${(performance.now() - tWalls).toFixed(1)}ms (${CFG.wall.perSide * CFG.wall.layers * 4} mesh)`
  );

  const tLights = performance.now();
  sceneRefs.lights! = buildLights();
  dlog(`[perf] buildLights: ${(performance.now() - tLights).toFixed(1)}ms`);

  const tEnv = performance.now();
  buildEnvironment();
  dlog(`[perf] buildEnvironment: ${(performance.now() - tEnv).toFixed(1)}ms`);

  // 应用座位视角
  sceneRefs.seatPivot!.rotation.y = pivotRotYForSeat(MY_SEAT);

  // Three.js 默认懒编译: 首次 render 时为每个 material 编译 shader + 上传纹理到 GPU,
  // 一次性触发导致首帧 render=232ms。
  // 策略: 在 initScene 阶段 (主循环尚未启动, perf 不计帧) 做一次真正的 render(),
  // 把 shader 编译 + 纹理上传开销移到这里。用户感知为 "loader 多停留 200ms",
  // 而非 "进游戏后卡一下"。compile() 单独不够 — 它不渲染, 纹理不上传。
  const tCompile = performance.now();
  try {
    sceneRefs.renderer!.compile(sceneRefs.scene, sceneRefs.camera);
    // 真正渲染一次到屏幕 (触发纹理上传), 但此时主循环未启动, 不会被 perf 计为慢帧
    sceneRefs.renderer!.render(sceneRefs.scene, sceneRefs.camera);
  } catch (e: any) {
    console.warn('[perf] 预渲染失败 (非致命):', e.message);
  }
  dlog(`[perf] compile + 预渲染 (shader 编译 + 纹理上传): ${(performance.now() - tCompile).toFixed(1)}ms`);

  dlog(`[perf] initScene total: ${(performance.now() - t0).toFixed(1)}ms`);
}

export {
  initScene,
  setCam,
  buildTable,
  buildDice,
  buildWalls,
  buildLights,
  buildEnvironment,
  showDiceResult,
  setDealerMark,
  popWallTile,
  popWallTileJumpDeal,
  popWallTileBack,
  startJumpDeal,
  setWallStart,
};

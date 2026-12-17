// ============================================================
// board.ts — 牌实例管理 (创建/移动/高亮/副露渲染/弃牌抛出)
// ============================================================
// board 通过 events.ts 触发事件, 不直接调用 interaction / scene (避免循环依赖)
// 牌墙位置生成在独立模块 wall-positions.ts:
//   - generateWallPositions / generateWallBackPositions / generateQuadrantGridPositions
// 本文件保留牌实例创建/高亮/出牌/副露渲染/重置编排职责.
import * as THREE from 'three';
import { TileFactory } from './tile-factory.ts';
import { world, matTile } from './physics.ts';
import { gameState } from './state/game-state.ts';
import { handState, myTotalTiles } from './state/hand-state.ts';
import { interactionState } from './state/interaction-state.ts';
import { sceneRefs } from './state/scene-refs.ts';
import {
  MY_SEAT,
  MSG,
  STAND_TILE_Y,
  HALF_W,
  HALF_H,
  HALF_D,
  CFG,
  EMISSIVE,
  handTrack,
  alongToWorld,
  discardCell,
} from './constants.ts';
import { tossDiscard } from './animation/tile-anims.ts';
import { flyToGrid, flyFromGridToWall } from './animation/wall-anims.ts';
import { _X_AXIS } from './animation/core.ts';
import { scheduleAt, cancelTask, type ScheduledTask } from './animation/scheduler.ts';
import { toast, hideClaimBar, updateDiscardBtn, hideWinOverlay } from './ui.ts';
import { T } from './i18n/index.ts';
import { emit, EV } from './events.ts';
import { send as wsSend } from './network.ts';
import { makeTileBody, yawQuat } from './geo.ts';
import { setShadowDirty } from './scene/shadow.ts';
import { playSound } from './audio.ts';
import { generateWallPositions, generateWallBackPositions, generateQuadrantGridPositions } from './wall-positions.ts';
import {
  dissolveWallToMeshes,
  resetWallToCanonical,
  startWallPrebuild,
  cancelWallPrebuild,
  recycleWallMeshes,
} from './wall-ops.ts';

// re-export 拆分后的函数, 保持外部调用方兼容
export { generateWallPositions, generateWallBackPositions, generateQuadrantGridPositions };

// ============ 牌实例创建 (makeTileBody 工厂) ============
const _TILE_DEPS = { HALF_W, HALF_H, HALF_D, matTile, world };

function createStandTile(type: any, value: any, id: any) {
  return makeTileBody(TileFactory.create(type, value) as any, { id, type, value } as any, _TILE_DEPS as any);
}

function createStandTileBack(id: any) {
  return makeTileBody(TileFactory.createBack(), { id, type: 'back', value: 0, isOpponent: true }, _TILE_DEPS);
}

// 别人手牌: 按座位分组重排
function relayoutOpp(seat: number) {
  const arr = handState.oppHands[seat];
  if (!arr) return;
  const tr = handTrack(seat);
  const sp = CFG.tile.w + CFG.spacing.handGap;
  const q = yawQuat(tr.rotY);
  for (let i = 0; i < arr.length; i++) {
    const along = (i - (arr.length - 1) / 2) * sp;
    const { x, z } = alongToWorld(seat as number, along as number);
    const o = arr[i];
    o.body.position.set(x as number, STAND_TILE_Y, z as number);
    o.body.quaternion.set(q.x, q.y, q.z, q.w);
    interactionState.dirtyBodies.set(o.body, o.mesh);
  }
}

// ============ 弃牌高亮 ============
function ensureArrow() {
  if (interactionState.discardArrow) return interactionState.discardArrow;
  const s = 64,
    c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const x: any = c.getContext('2d');
  // 颜色与桌体木色一致 (scene.ts railMat color #a87848), 描边用深一档木色
  x.fillStyle = '#a87848';
  x.strokeStyle = 'rgba(74,50,26,.75)';
  x.lineWidth = 3;
  x.lineJoin = 'round';
  x.beginPath();
  x.moveTo(32, 54);
  x.lineTo(12, 24);
  x.lineTo(24, 24);
  x.lineTo(24, 10);
  x.lineTo(40, 10);
  x.lineTo(40, 24);
  x.lineTo(52, 24);
  x.closePath();
  x.fill();
  x.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  sp.scale.set(0.32, 0.32, 0.32);
  sp.renderOrder = 999;
  sp.visible = false;
  sceneRefs.scene!.add(sp);
  interactionState.discardArrow = sp;
  return sp;
}

function setEmissive(mesh: any, color: any) {
  if (!mesh.material) return;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const face = mats[4] || mats[0];
  if (!face || !face.emissive) return;
  // 必须跳过 TileFactory 的共享单例材质: 它们是所有牌共用的, 改 emissive 会让
  // 整面牌墙和所有暗牌一起发光, 而且永远无法还原。典型触发路径是胡牌高亮 —— 它
  // 会遍历副露 objs, 而暗杠的背面牌材质槽 4 正是共享的 backMat。
  if (face === TileFactory.sideMat || face === TileFactory.backMat) return;
  face.emissive.setHex(color);
}

function highlightLastDiscard() {
  gameState.lastDiscardObj = null;
  for (const d of handState.discardTiles) {
    const on = d.id === gameState.lastDiscardId;
    setEmissive(d.obj.mesh, on ? EMISSIVE.HIGHLIGHT : EMISSIVE.OFF);
    if (on) gameState.lastDiscardObj = d.obj;
  }
  const a = ensureArrow();
  a.visible = false;
  const tok = ++interactionState.arrowToken;
  if (gameState.lastDiscardObj) {
    setTimeout(() => {
      if (tok === interactionState.arrowToken && gameState.lastDiscardObj) a.visible = true;
    }, 480);
  }
}

// ============ 出牌 (抛牌动画 + 发送 DISCARD) ============
function finalizeThrow(obj: any) {
  if (gameState.currentTurn !== MY_SEAT) {
    toast(T.toastNotYourTurn, 1200);
    return;
  }
  if (myTotalTiles() < 14) {
    toast(T.toastDrawFirst, 1500);
    return;
  }
  const idx = handState.myHand.indexOf(obj);
  if (idx < 0) return;
  const count = handState.discardTiles.filter((d: any) => d.bySeat === MY_SEAT).length;
  const placed = discardCell(MY_SEAT, count);
  const rotY = handTrack(MY_SEAT).rotY;
  handState.myHand.splice(idx, 1);
  // 通知 interaction 重算 slot 与重排
  emit(EV.HAND_CHANGED);
  handState.discardTiles.push({ id: obj.id, obj, bySeat: MY_SEAT });
  gameState.lastDiscardId = obj.id;
  gameState.lastDiscardBy = MY_SEAT;
  if (obj.mesh.parent !== sceneRefs.seatPivot) sceneRefs.seatPivot!.add(obj.mesh);
  tossDiscard(obj, placed.x, placed.z, rotY);
  playSound('discard');
  // 弃牌坐标改由服务端按 idx 推导 (单一布局源), 客户端不再发送 x/z/rotY
  wsSend({ type: MSG.DISCARD, tileId: obj.id });
  highlightLastDiscard();
  // 通知 interaction 清除选中
  emit(EV.DISCARD_DONE);
  updateDiscardBtn();
}

// ============ 取牌对象 (用于副露渲染) ============
function obtainTileObj(seat: any, tv: any, isBack: any) {
  // 注意: 这里不能按 isBack 跳过 MY_SEAT 分支。暗杠时 play.ts 会把首尾两张标为
  // isBack, 若因此不从 myHand 移除, 手牌会永久残留幽灵牌 —— myTotalTiles() 虚高,
  // 之后每次打出真牌都会被服务端拒绝"你没有这张牌"。暗牌必须离开手牌, 只是改以牌背呈现。
  if (seat === MY_SEAT) {
    // 关键: 用 id 匹配 (不是 type/value), 保证 splice 的牌与服务端 takeFromHand 取的是同一张
    // 否则手里有多张同牌时, 客户端 splice 的 id 可能与服务端不一致,
    // 导致后续打出剩余牌时服务端报"你没有这张牌"
    let i = -1;
    if (tv.id != null) {
      i = handState.myHand.findIndex((o: any) => o.id === tv.id);
    }
    // 原 fallback 到 type/value 匹配会掩盖客户端与服务端状态不同步的 bug
    // 现在 fallback 触发时, 上报错误日志 (便于排查), 但仍尝试 fallback 让游戏不卡死
    if (i < 0) {
      console.error('[sync] obtainTileObj: id 匹配失败, 客户端与服务端状态可能不同步', {
        tileId: tv.id,
        tileType: tv.type,
        tileValue: tv.value,
        myHandIds: handState.myHand.map((o: any) => o.id),
      });
      i = handState.myHand.findIndex((o: any) => o.type === tv.type && o.value === tv.value);
    }
    if (i >= 0) {
      const o = handState.myHand.splice(i, 1)[0];
      // 手牌变化, 通知 interaction
      emit(EV.HAND_CHANGED);
      if (isBack) {
        // 暗杠暗牌: 复用同一 id 换成背面牌实例, 继承原位置避免视觉跳变
        sceneRefs.seatPivot?.remove(o.mesh);
        if (o.body) world.removeBody(o.body);
        const back: any = createStandTileBack(o.id);
        sceneRefs.seatPivot!.add(back.mesh);
        back.body.position.copy(o.body.position);
        back.body.quaternion.copy(o.body.quaternion);
        back.mesh.position.copy(back.body.position);
        back.mesh.quaternion.copy(back.body.quaternion);
        interactionState.dirtyBodies.set(back.body, back.mesh);
        return back;
      }
      return o;
    }
    if (tv.id != null) {
      console.error('[sync] obtainTileObj: id 与 type/value 均匹配失败, 手牌计数将与服务端不一致', {
        tileId: tv.id,
        myHandIds: handState.myHand.map((o: any) => o.id),
      });
    }
  }
  if (seat !== MY_SEAT) {
    if (handState.oppHands[seat].length) {
      const b = handState.oppHands[seat].pop();
      sceneRefs.seatPivot!.remove(b!.mesh);
      if (b!.body) world.removeBody(b!.body);
    }
  }
  const id = tv.id ?? ++handState.myIdCounter;
  const o = isBack ? createStandTileBack(id) : createStandTile(tv.type, tv.value, id);
  sceneRefs.seatPivot!.add(o.mesh);
  const tr = handTrack(seat);
  if (tr.axis === 'z') {
    o.body.position.set(0, STAND_TILE_Y, tr.constZ);
  } else {
    o.body.position.set(tr.constX, STAND_TILE_Y, 0);
  }
  // 关键: 立即同步 mesh 到 body 位置
  o.mesh.position.copy(o.body.position);
  o.mesh.quaternion.copy(o.body.quaternion);
  return o;
}

// animate=true 时播放飞到天上矩阵→飞回牌墙的两阶段动画 (仅用于胡牌后重开)
// animate=false 时直接清理 (首次进入/重连)
// 设计约束 — 重整动画与发牌消息可能竞态 (发牌在 finalize 之前到达):
//   (1) everything/wallPositions/tasks 存到模块级 _resetAnimState,
//       forceCompleteResetAnim 真正执行 finalize (先把所有 mesh 吸附到最终牌墙位姿,
//       再轻量替换), 避免发牌从旧数组/空数组的位置飞出 (虚空发牌),
//       也避免中途删牌跳变 (提前强杀零跳变);
//   (2) wallPositions 始终用 136 张标准布局, 不根据 N 截断 (避免牌墙缺牌);
//   (3) 多余的手牌/弃牌/副露 mesh 在 finalize 时 kill 释放, 不混入新牌墙;
//   (4) 阶段2 启动时 startWallPrebuild 分帧预构建新牌墙 (records+合并几何),
//       finalize 命中时零重建替换; 未完成则回退同步重建 (见 wall-ops.ts)
//   (5) 分波起飞不再用 setTimeout (原实现两个循环里生成约 274 个定时器,
//       后台标签页只被节流不被暂停, 切回时整段重整挤在一帧里塌缩),
//       改由 animation/scheduler.ts 的 rAF 任务队列按 startAt 驱动,
//       与补间共用 performance.now() 时间轴, 后台冻结/恢复无缝。
let _resetAnimState: any = null; // { everything, wallPositions, assignments, tasks, prebuild, finalized, onComplete }

// 就近原则匹配 — 贪心算法为每张牌找最近的牌墙位置
// 返回 assignments: [{ obj, wallPos, gridPos, dist }]
function _assignNearestPositions(everything: any, gridPositions: any, wallPositions: any) {
  const N = everything.length;
  const assignments = new Array(N);
  // 收集每张牌的当前位置
  const currentPositions = everything.map((obj: any) => {
    if (!obj || !obj.mesh) return { x: 0, y: 0, z: 0 };
    return { x: obj.mesh.position.x, y: obj.mesh.position.y, z: obj.mesh.position.z };
  });

  // 阶段1就近: 每张牌飞到最近的 gridPosition
  // gridPositions 已按方位分组(generateQuadrantGridPositions), 这里进一步细化:
  // 对每张牌, 找离它最近的 gridPosition
  const usedGrid = new Set();
  for (let i = 0; i < N; i++) {
    const cp = currentPositions[i];
    let bestGrid = -1,
      bestGridDist = Infinity;
    for (let j = 0; j < gridPositions.length; j++) {
      if (usedGrid.has(j)) continue;
      const gp = gridPositions[j];
      const dx = cp.x - gp.x,
        dz = cp.z - gp.z;
      const d = dx * dx + dz * dz;
      if (d < bestGridDist) {
        bestGridDist = d;
        bestGrid = j;
      }
    }
    if (bestGrid >= 0) {
      usedGrid.add(bestGrid);
      assignments[i] = {
        obj: everything[i],
        gridPos: gridPositions[bestGrid],
        gridIdx: bestGrid,
        wallPos: null,
        currentPos: cp,
      };
    }
  }

  // 阶段2就近: 每张牌(此时在天上矩阵)飞到最近的 wallPosition
  // 用贪心匹配: 把所有 (牌当前位置, wallPosition) 距离排序, 从小到大依次匹配
  const usedWall = new Set();
  const pairs: any[] = [];
  for (let i = 0; i < N; i++) {
    if (!assignments[i]) continue;
    const gp = assignments[i].gridPos;
    for (let j = 0; j < wallPositions.length; j++) {
      const wp = wallPositions[j];
      const dx = gp.x - wp.x,
        dz = gp.z - wp.z;
      pairs.push({ assignIdx: i, wallIdx: j, dist: dx * dx + dz * dz });
    }
  }
  pairs.sort((a: any, b: any) => a.dist - b!.dist);
  for (const p of pairs) {
    if (assignments[p.assignIdx].wallPos) continue;
    if (usedWall.has(p.wallIdx)) continue;
    usedWall.add(p.wallIdx);
    assignments[p.assignIdx].wallPos = wallPositions[p.wallIdx];
    assignments[p.assignIdx].wallIdx = p.wallIdx;
  }

  return assignments;
}

function resetBoard(animate = false, onComplete?: any) {
  // 牌桌整体重建 (清空手牌/弃牌/副露/牌墙) 会改变大量牌的位姿, 阴影贴图
  // 自动更新已关闭, 这里必须显式标脏, 否则影子会停在上一局。
  setShadowDirty();
  // 两次重置可能重叠 (例如胡牌后 4 家几乎同时点"再来一局", 两条 PHASE.DICE 相继
  // 到达)。_resetAnimState 是单槽, 若不先收尾上一次就直接覆盖, 上一次的定时器
  // 仍会触发, 而它的守卫 `if (_resetAnimState && !_resetAnimState.finalized)`
  // 读到的已是新状态 —— 于是旧定时器动画新对象、并提前 finalize 新流程,
  // 表现为动画错乱和牌墙 mesh 泄漏。进入前强制收尾。
  if (_resetAnimState && !_resetAnimState.finalized) {
    forceCompleteResetAnim();
  }
  if (!animate) {
    doResetBoard();
    if (typeof onComplete === 'function') onComplete();
    return;
  }

  // 收集所有牌 (手牌 + 弃牌 + 副露) — 这些是"桌面上的牌", 重整后要回到牌墙
  const allTiles: any[] = [];
  for (const o of handState.myHand) allTiles.push(o);
  for (const s of [0, 1, 2, 3]) for (const o of handState.oppHands[s]) allTiles.push(o);
  for (const d of handState.discardTiles) allTiles.push(d.obj);
  for (const s of [0, 1, 2, 3]) for (const g of handState.meldGroups[s]) for (const o of g.objs) allTiles.push(o);

  // 牌墙也飞(剩余未取的牌墙): 拆解合并 mesh 为独立 mesh 供飞行动画使用
  let wallMeshes: any[] = [];
  if (sceneRefs.wallGroup) {
    wallMeshes = dissolveWallToMeshes();
  }

  if (allTiles.length === 0 && wallMeshes.length === 0) {
    doResetBoard();
    if (typeof onComplete === 'function') onComplete();
    return;
  }

  const wallObjs = wallMeshes.map((m: any) => ({ mesh: m }));
  const everything = allTiles.concat(wallObjs);

  // 把牌墙 mesh 从 wallGroup 移到 seatPivot
  gameState._flyingWallMeshes = wallMeshes.slice();
  if (sceneRefs.wallGroup) {
    for (const m of wallMeshes) {
      sceneRefs.wallGroup!.remove(m);
      sceneRefs.seatPivot!.add(m);
    }
    sceneRefs.seatPivot!.remove(sceneRefs.wallGroup);
    (sceneRefs as any).wallGroup = null;
  }

  const FULL_WALL_COUNT = CFG.wall.perSide * CFG.wall.layers * 4; // 136
  const gridPositions = generateQuadrantGridPositions(everything);
  const wallPositions = generateWallPositions(FULL_WALL_COUNT);

  // 就近原则匹配 — 每张牌飞到最近的矩阵位置, 再飞到最近的牌墙位置
  const assignments = _assignNearestPositions(everything, gridPositions, wallPositions);

  // 按距离排序启动顺序 — 离目标近的先飞, 远的后飞(更有规律, 不杂乱)
  // 阶段1: 按到 gridPos 的距离排序
  const phase1Order = assignments
    .map((a: any, i: any) => ({
      idx: i,
      dist: a ? (a.currentPos.x - a.gridPos.x) ** 2 + (a.currentPos.z - a.gridPos.z) ** 2 : Infinity,
    }))
    .filter((x: any) => x.dist < Infinity)
    .sort((a: any, b: any) => a.dist - b!.dist)
    .map((x: any) => x.idx);

  // 阶段2: 按到 wallPos 的距离排序(从天上矩阵到牌墙, 近的先落)
  const phase2Order = assignments
    .map((a: any, i: any) => ({
      idx: i,
      dist: a && a.wallPos ? (a.gridPos.x - a.wallPos.x) ** 2 + (a.gridPos.z - a.wallPos.z) ** 2 : Infinity,
    }))
    .filter((x: any) => x.dist < Infinity)
    .sort((a: any, b: any) => a.dist - b!.dist)
    .map((x: any) => x.idx);

  // 记录动画状态, 供 forceCompleteResetAnim 使用
  // tasks: scheduler 任务队列引用 (替代原 timers, finalize 时统一 cancel)
  const tasks: ScheduledTask[] = [];
  // finalize 用 assignments 的 wallPos 信息组装牌墙(无缝衔接)
  _resetAnimState = { everything, wallPositions, assignments, tasks, prebuild: null, finalized: false, onComplete };

  // 分波错峰参数 — 按"目标方位"分 4 波依次起飞, 波内保持就近排序:
  // 相比全局均匀错峰 (原 8ms/6ms 混杂), 分波产生明确的方位流水感
  const PHASE1_WAVE_GAP = 160; // 阶段1波间隔
  const PHASE1_STEP = 16; // 阶段1波内启动步长
  const PHASE1_FLY = 520; // 阶段1飞行时长 (与 animation/wall-anims.flyToGrid 一致)
  const PHASE2_WAVE_GAP = 160; // 阶段2波间隔
  const PHASE2_STEP = 12; // 阶段2波内启动步长
  const PHASE2_FLY = 440; // 阶段2飞行时长 (与 animation/wall-anims.flyFromGridToWall 一致)

  // 象限分组: quad 0..3 (东/南/西/北), 阶段1按 gridPos、阶段2按 wallPos 计算方位
  const quadOf = (p: { x: number; z: number }) =>
    Math.floor(((Math.atan2(p.z, p.x) + Math.PI / 4 + 2 * Math.PI) % (2 * Math.PI)) / (Math.PI / 2));

  // 阶段1分波: 按 gridPos 方位 (波内保持现有"距离近的先飞"排序)
  const phase1Waves: number[][] = [[], [], [], []];
  for (const idx of phase1Order) {
    const a = assignments[idx];
    if (!a || !a.gridPos) continue;
    phase1Waves[quadOf(a.gridPos)].push(idx);
  }

  // === 阶段1: 按方位分波飞到天上矩阵 (波序固定 0→3) ===
  // 精确计算: 逐牌记录 startTime, phase1Time = max(startTime) + FLY
  let phase1Time = 0;
  for (let w = 0; w < 4; w++) {
    const wave = phase1Waves[w];
    for (let k = 0; k < wave.length; k++) {
      const assign = assignments[wave[k]];
      if (!assign || !assign.gridPos) continue;
      const start = w * PHASE1_WAVE_GAP + k * PHASE1_STEP;
      phase1Time = Math.max(phase1Time, start + PHASE1_FLY);
      tasks.push(
        scheduleAt(start, () => {
          if (_resetAnimState && !_resetAnimState.finalized) {
            flyToGrid(assign.obj, assign.gridPos);
          }
        })
      );
    }
  }

  // 阶段2分波: 按 wallPos 方位 (波内保持现有"距离近的先落"排序)
  const phase2Waves: number[][] = [[], [], [], []];
  for (const idx of phase2Order) {
    const a = assignments[idx];
    if (!a || !a.wallPos) continue;
    phase2Waves[quadOf(a.wallPos)].push(idx);
  }
  // 精确计算: phase2Time = max(波起点 + 波内序号×步长) + FLY
  let phase2Time = 0;
  for (let w = 0; w < 4; w++) {
    const wave = phase2Waves[w];
    for (let k = 0; k < wave.length; k++) {
      phase2Time = Math.max(phase2Time, w * PHASE2_WAVE_GAP + k * PHASE2_STEP + PHASE2_FLY);
    }
  }

  tasks.push(
    scheduleAt(phase1Time, () => {
      if (!_resetAnimState || _resetAnimState.finalized) return;
      // 阶段2启动: 同时开始分帧预构建新牌墙 (records+合并几何), 供 finalize 零成本采用
      // (若上一轮竞态残留未消费的 prebuild, 先取消避免泄漏)
      if (_resetAnimState.prebuild) cancelWallPrebuild(_resetAnimState.prebuild);
      _resetAnimState.prebuild = startWallPrebuild();
      // === 阶段2: 按方位分波从矩阵飞到牌墙位置 (波序固定 0→3) ===
      for (let w = 0; w < 4; w++) {
        const wave = phase2Waves[w];
        for (let k = 0; k < wave.length; k++) {
          const assign = assignments[wave[k]];
          if (!assign || !assign.wallPos) continue;
          const start = w * PHASE2_WAVE_GAP + k * PHASE2_STEP;
          tasks.push(
            scheduleAt(start, () => {
              if (_resetAnimState && !_resetAnimState.finalized) {
                flyFromGridToWall(assign.obj, assign.wallPos);
              }
            })
          );
        }
      }
      tasks.push(
        scheduleAt(phase2Time, () => {
          if (_resetAnimState && !_resetAnimState.finalized) {
            _finalizeResetAnim();
          }
        })
      );
    })
  );

  const totalTime = phase1Time + phase2Time + 100;
  gameState.boardAnimEndTime = Date.now() + totalTime;
}

// finalize 逻辑 — 用 assignments 的 wallPos 信息组装牌墙(无缝衔接)
// 飞回动画完成后, mesh 已在 wallPos 位置, finalize 直接把它们收编为新 wallGroup
// 不 kill 不替换, 实现真正的无缝过渡(无闪烁)
// 阶段2 优化: 吸附到终末位姿 → 轻量替换 (飞行期间预构建的 geometry) → 延迟分批销毁,
// finalize 同帧只剩 O(136) 次引用操作, 不再有单帧 20-50ms 的重建阻塞
function _finalizeResetAnim() {
  if (!_resetAnimState) return;
  const { assignments, onComplete, prebuild } = _resetAnimState;
  _resetAnimState.finalized = true;

  // 取消所有未触发的编排任务 (scheduler 队列, 替代原 clearTimeout)
  for (const t of _resetAnimState.tasks) cancelTask(t);
  _resetAnimState.tasks = [];

  // 取消所有进行中的飞牌动画
  for (const a of interactionState.animations) a.dead = true;
  interactionState.animations.length = 0;

  const FULL_WALL_COUNT = CFG.wall.perSide * CFG.wall.layers * 4; // 136

  // 延迟分批 dispose 队列 (手牌/弃牌/副露 mesh, 已脱离场景, 见下方分批调度)
  const lateDispose: THREE.Mesh[] = [];

  // 检查是否有足够的 assignment(至少 136 个)用于组装完整牌墙
  const validAssignments = assignments.filter((a: any) => a && a.wallPos && a.obj && a.obj.mesh);
  if (validAssignments.length >= FULL_WALL_COUNT) {
    // 墙牌 mesh (dissolve 来源) 回收入池复用; 其余 (手牌/弃牌/副露) 延迟分批 dispose
    const flyingWallSet = new Set<any>(gameState._flyingWallMeshes ?? []);
    const recycled: THREE.Mesh[] = [];
    // 吸附用终末姿态 (与 flyFromGridToWall 终点一致): yawQuat(rotY)·Rx(π/2)
    const flatQ = new THREE.Quaternion().setFromAxisAngle(_X_AXIS, Math.PI / 2);
    const snapQ = new THREE.Quaternion();
    for (const assign of validAssignments) {
      const obj = assign.obj;
      const wp = assign.wallPos;
      // 先把 mesh/body 吸附到最终牌墙位姿 — 即使被竞态强杀 (发牌提前到达) 中途触发
      // finalize, 删牌替换也发生在终末位姿上, 杜绝"中途删牌跳变"
      snapQ.copy(yawQuat(wp.rotY)).multiply(flatQ);
      obj.mesh.position.set(wp.x, wp.y, wp.z);
      obj.mesh.quaternion.copy(snapQ);
      if (obj.body) {
        obj.body.position.set(wp.x, wp.y, wp.z);
        obj.body.quaternion.set(snapQ.x, snapQ.y, snapQ.z, snapQ.w);
        world.removeBody(obj.body);
        obj.body = null;
      }
      if (obj.mesh.parent) obj.mesh.parent.remove(obj.mesh);
      if (flyingWallSet.has(obj.mesh)) recycled.push(obj.mesh);
      else lateDispose.push(obj.mesh);
    }
    recycleWallMeshes(recycled);

    // 清理 handState/discardTiles/meldGroups
    handState.myHand.length = 0;
    for (const s of [0, 1, 2, 3]) handState.oppHands[s].length = 0;
    handState.discardTiles.length = 0;
    for (const s of [0, 1, 2, 3]) handState.meldGroups[s] = [];
    gameState._flyingWallMeshes = null;

    // 重建 canonical records + 合并 mesh:
    // prebuild 命中 (飞行期间已分帧构建完成) 时零重建直接采用, 未完成则回退同步重建
    resetWallToCanonical(prebuild);
    gameState.gameEnded = false;
    hideWinOverlay(); // 同时取消 4s 自动关闭定时器, 否则"再来一局"会弹到新一局中间
  } else {
    // 异常情况: assignment 不足 136, fallback 到 doResetBoard + buildWalls
    if (prebuild) cancelWallPrebuild(prebuild);
    doResetBoard();
    emit(EV.BOARD_RESET);
    gameState._flyingWallMeshes = null;
    gameState.gameEnded = false;
    hideWinOverlay(); // 同时取消 4s 自动关闭定时器, 否则"再来一局"会弹到新一局中间
  }

  // 延迟分批 dispose 手牌/弃牌/副露 mesh 的独立材质 (3 批 × 0/30/60ms):
  // 这些 mesh 已脱离场景, 延迟销毁无视觉影响, 消除单帧百余次 dispose 的 GC 尖峰
  const batch = Math.ceil(lateDispose.length / 3);
  for (let i = 0; i < 3 && i * batch < lateDispose.length; i++) {
    const part = lateDispose.slice(i * batch, (i + 1) * batch);
    setTimeout(() => {
      for (const m of part) disposeMeshMaterials(m);
    }, i * 30);
  }

  // 清理状态
  gameState.lastDiscardId = null;
  gameState.lastDiscardObj = null;
  if (interactionState.discardArrow) interactionState.discardArrow.visible = false;

  gameState.boardAnimEndTime = 0;
  _resetAnimState = null;
  if (typeof onComplete === 'function') onComplete();
}

// 强制同步完成重整动画 — 真正执行 finalize, 而非只清空 boardAnimEndTime,
// 防止发牌在 finalize 之前到达时从旧牌墙位置飞出 (虚空发牌)
// finalize 内部先把所有 mesh 吸附到最终牌墙位姿再轻量替换, 提前强杀也零跳变
function forceCompleteResetAnim() {
  if (_resetAnimState && !_resetAnimState.finalized) {
    _finalizeResetAnim();
  } else {
    // 无动画在进行, 仅清空 boardAnimEndTime(原行为)
    gameState.boardAnimEndTime = 0;
  }
}

// generateWallPositions / generateWallBackPositions 已迁到 wall-positions.ts
// (board.ts 顶部 import, 不再在此定义)

// 实际清理牌桌
// 释放材质时只 dispose 每张牌独立持有的 faceMat 与其 clone 的 faceTex;
// 共享资源 (geometry/sideMat/backMat/atlas 纹理) 守护不释放, 否则其他牌会失效
function disposeMeshMaterials(mesh: THREE.Mesh | { material: unknown }) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const mat of mats as any[]) {
    // 共享材质 (侧面 / 牌背 / 按牌型缓存的牌面) 不能随单张牌释放, 否则其他牌会
    // 立刻失去材质; 它们的生命周期由 TileFactory 统一管理。
    if (!mat || TileFactory.isShared(mat)) continue;
    // 只 dispose 材质本身, 绝不 dispose 其 map:
    // 所有 faceMat 的 map 都是 atlas 的 clone, 共享同一个 source。three.js 按
    // source 引用计数, 若把 clone 全部 dispose 掉, 计数归零会删除 2304×1536
    // (~14MB) 的 GPU 纹理, 下一局又要重新上传一次 —— 正好抵消掉共享 atlas 的意义,
    // 表现为每局开始时的明显卡顿。atlas 的生命周期归 Tex 管。
    if (typeof mat.dispose === 'function') mat.dispose();
  }
}

function doResetBoard() {
  const kill = (o: any) => {
    if (!o) return;
    if (o.mesh) {
      sceneRefs.seatPivot!.remove(o.mesh);
      disposeMeshMaterials(o.mesh);
      // geometry 共享于 TileFactory.geo, 不在此 dispose (TileFactory 自身管理生命周期)
    }
    if (o.body) world.removeBody(o.body);
  };
  for (const o of handState.myHand) kill(o);
  handState.myHand.length = 0;
  for (const s of [0, 1, 2, 3]) {
    for (const o of handState.oppHands[s]) kill(o);
    handState.oppHands[s].length = 0;
  }
  for (const d of handState.discardTiles) kill(d.obj);
  handState.discardTiles.length = 0;
  for (const s of [0, 1, 2, 3]) {
    for (const g of handState.meldGroups[s]) for (const o of g.objs) kill(o);
    handState.meldGroups[s] = [];
  }
  // 不 kill 会导致孤儿 mesh 残留, 新建墙叠在老墙上, 视觉上"牌墙不同步"
  if (gameState._flyingWallMeshes) {
    // 墙牌 mesh 入池复用 (dissolve 来源, 材质/几何共享于 TileFactory, 无需 dispose)
    recycleWallMeshes(gameState._flyingWallMeshes);
    gameState._flyingWallMeshes = null;
  }
  if (interactionState.discardArrow) interactionState.discardArrow.visible = false;
  gameState.lastDiscardId = null;
  gameState.lastDiscardObj = null;

  // 牌墙处理: 「合并 mesh + records」模型, 复用判断基于 records 是否完整且全未取
  // 复用完整牌墙可避免 136 张几何的重复合并 (首次进入/刷新掉帧的根源)
  const FULL_WALL_COUNT = CFG.wall.perSide * CFG.wall.layers * 4; // 136
  if (
    sceneRefs.wallGroup &&
    sceneRefs.wallRecords.length === FULL_WALL_COUNT &&
    sceneRefs.wallRecords.every((r) => !r.taken)
  ) {
    // 牌墙完整 (initScene 建的, 首次进入/刷新场景): 只重置游标 (records 已全未取)
    sceneRefs.wallCursor = 0;
    sceneRefs.wallBackCursor = 0;
  } else {
    // 牌墙残缺 (重连时消耗过) 或不存在 (再来一局 animate 阶段清理了): 重建
    if (sceneRefs.wallGroup) {
      sceneRefs.seatPivot!.remove(sceneRefs.wallGroup);
      if (sceneRefs.wallMesh && sceneRefs.wallMesh.geometry) sceneRefs.wallMesh.geometry.dispose();
      sceneRefs.wallMesh = null;
    }
    sceneRefs.wallRecords.length = 0;
    sceneRefs.wallBackRecords.length = 0;
    emit(EV.BOARD_RESET);
  }

  gameState.gameEnded = false;
  hideWinOverlay(); // 取消 4s 自动关闭定时器, 否则"再来一局"会弹到新一局中间
  hideClaimBar();
}

export {
  createStandTile,
  createStandTileBack,
  relayoutOpp,
  ensureArrow,
  setEmissive,
  highlightLastDiscard,
  finalizeThrow,
  obtainTileObj,
  resetBoard,
  forceCompleteResetAnim,
};

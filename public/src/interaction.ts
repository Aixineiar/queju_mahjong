// ============================================================
// interaction.ts — 鼠标交互 (选中 / 拖拽整理 / 右键打出)
// ============================================================
import * as THREE from 'three';
import { gameState } from './state/game-state.ts';
import { handState } from './state/hand-state.ts';
import { interactionState } from './state/interaction-state.ts';
import { sceneRefs } from './state/scene-refs.ts';
import {
  PHASE,
  MY_SEAT,
  STAND_TILE_Y,
  HAND_HALF_RANGE,
  TILE_RISE,
  DRAG_THRESH,
  EMISSIVE,
  handTrack,
  alongToWorld,
  CFG,
  IS_MOBILE,
  dlog,
  tileSortKey,
} from './constants.ts';
import { setEmissive, finalizeThrow } from './board.ts';
import { toast, updateDiscardBtn } from './ui.ts';
import { ZH } from './i18n/zh.ts';
import { animateTo } from './animation/tile-anims.ts';
import { yawQuatCached, restBody, _Y_AXIS } from './geo.ts';

const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();
const dragPlane = new THREE.Plane();
const intersectPt = new THREE.Vector3();
const _localPt = new THREE.Vector3();

function getNDC(e: any) {
  const r = sceneRefs.renderer!.domElement.getBoundingClientRect();
  mouse.x = ((e.clientX - r.left) / r.width) * 2 - 1;
  mouse.y = -((e.clientY - r.top) / r.height) * 2 + 1;
}

function handMeshes() {
  return handState.myHand.map((o: any) => o.mesh);
}

function selectHand(obj: any) {
  for (const o of handState.myHand) setEmissive(o.mesh, EMISSIVE.OFF);
  interactionState.selected = obj;
  setEmissive(obj.mesh, EMISSIVE.SELECT);
  updateDiscardBtn();
}

function clearSelect() {
  if (interactionState.selected) {
    setEmissive(interactionState.selected.mesh, EMISSIVE.OFF);
  }
  interactionState.selected = null;
  updateDiscardBtn();
}

function onPointerDown(e: any) {
  if (e.button !== 0 && e.button !== 2) return;
  if (gameState.phase !== PHASE.PLAY && gameState.phase !== PHASE.DEAL) return;
  // 手牌推倒后 (胡牌/流局) 禁止操作手牌
  if (gameState.gameEnded) return;
  if (e.button === 2) {
    // 右键 = 打出已选中的牌
    if (gameState.currentTurn !== MY_SEAT) {
      toast(ZH.toastNotYourTurn, 1200);
      return;
    }
    if (!interactionState.selected || !handState.myHand.includes(interactionState.selected)) {
      toast(ZH.toastSelectFirstRight, 1600);
      return;
    }
    finalizeThrow(interactionState.selected);
    return;
  }
  // 左键: 选中高亮
  getNDC(e);
  raycaster.setFromCamera(mouse, sceneRefs.camera!);
  const hits = raycaster.intersectObjects(handMeshes());
  if (!hits.length) return;
  const obj = handState.myHand.find((o: any) => o.mesh === hits[0].object);
  if (!obj) return;
  selectHand(obj);
  interactionState.pending = { obj, sx: e.clientX, sy: e.clientY };
  if (sceneRefs.controls) sceneRefs.controls.enabled = false;
  // 指针捕获: 拖到画布外才松手时仍能收到 pointerup / pointercancel。
  // 缺了它, 在画布外释放就永远等不到 onPointerUp —— dragging 卡在 true、
  // controls 永久禁用、牌悬在半空, 相机再也不能转动。
  const target = e.currentTarget as HTMLElement | null;
  if (target && typeof target.setPointerCapture === 'function') {
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      /* 个别浏览器对已释放的 pointerId 会抛错, 忽略即可 */
    }
  }
}

function makeGhost(srcObj: any, x: any, z: any, rotY: any) {
  const src = srcObj.mesh;
  const g = src.clone();
  g.material = (Array.isArray(src.material) ? src.material : [src.material]).map((mm: any) => {
    const c = mm.clone();
    c.transparent = true;
    c.opacity = 0.25;
    c.depthWrite = false;
    return c;
  });
  g.position.set(x, STAND_TILE_Y, z);
  g.quaternion.setFromAxisAngle(_Y_AXIS, rotY);
  sceneRefs.seatPivot!.add(g);
  return g;
}

function removeGhost() {
  if (interactionState.ghost) {
    sceneRefs.seatPivot!.remove(interactionState.ghost);
    // ghost 的材质是 clone 出来的半透明副本, 需要释放
    const mats = Array.isArray(interactionState.ghost.material)
      ? interactionState.ghost.material
      : [interactionState.ghost.material];
    for (const m of mats as any[]) {
      if (m && typeof m.dispose === 'function') m.dispose();
    }
    interactionState.ghost = null;
  }
}

function localDragPoint() {
  if (!raycaster.ray.intersectPlane(dragPlane, intersectPt)) return null;
  _localPt.copy(intersectPt);
  sceneRefs.seatPivot!.worldToLocal(_localPt);
  return _localPt;
}

function recomputeSlots() {
  handState.handSlotPos.length = 0;
  for (let i = 0; i < handState.myHand.length; i++) {
    handState.handSlotPos[i] = (i - (handState.myHand.length - 1) / 2) * (CFG.tile.w + CFG.spacing.handGap);
  }
}

/**
 * 按牌面顺序整理自家手牌 (只改数组顺序, 不重排坐标)。
 * 「整理」按钮与开局的自动理牌共用这一份, 避免两处各写一次比较器后漂移。
 */
function sortMyHand(): void {
  handState.myHand.sort((a: any, b: any) => tileSortKey(a) - tileSortKey(b));
}

/** 整理 + 重算槽位 + 重新布局, 一步到位 */
function sortAndRelayoutHand(animated: any): void {
  sortMyHand();
  recomputeSlots();
  relayoutHand(animated);
}

function relayoutHand(animated: any, except?: any) {
  const tr = handTrack(MY_SEAT);
  for (let i = 0; i < handState.myHand.length; i++) {
    const o = handState.myHand[i];
    if (o === except) continue;
    const along = handState.handSlotPos[i];
    const { x, z } = alongToWorld(MY_SEAT as number, along as number);
    if (animated) {
      animateTo(o.body, x as number, STAND_TILE_Y, z as number, tr.rotY, CFG.anim.rearrange);
    } else {
      o.body.position.set(x as number, STAND_TILE_Y, z as number);
      const q = yawQuatCached(tr.rotY);
      o.body.quaternion.set(q.x, q.y, q.z, q.w);
      restBody(o.body);
      interactionState.dirtyBodies.set(o.body, o.mesh);
    }
  }
}

function beginArrangeDrag(obj: any) {
  interactionState.dragMode = 'move';
  interactionState.dragging = true;
  sceneRefs.renderer!.domElement.style.cursor = 'grabbing';
  dragPlane.setFromNormalAndCoplanarPoint(_Y_AXIS, new THREE.Vector3(0, STAND_TILE_Y, 0));
  const tr = handTrack(MY_SEAT);
  recomputeSlots();
  const idx = handState.myHand.indexOf(obj);
  const { x: gx, z: gz } = alongToWorld(MY_SEAT, handState.handSlotPos[idx]);
  removeGhost();
  interactionState.ghost = makeGhost(obj, gx, gz, tr.rotY);
  const q = yawQuatCached(tr.rotY);
  obj.body.quaternion.set(q.x, q.y, q.z, q.w);
  obj.body.position.set(gx, STAND_TILE_Y + TILE_RISE, gz);
  interactionState.dirtyBodies.set(obj.body, obj.mesh);
}

function onPointerMove(e: any) {
  // 手牌推倒后禁止拖拽
  if (gameState.gameEnded) return;
  if (interactionState.pending && !interactionState.dragging) {
    if (Math.hypot(e.clientX - interactionState.pending.sx, e.clientY - interactionState.pending.sy) < DRAG_THRESH)
      return;
    beginArrangeDrag(interactionState.pending.obj);
  }
  if (!interactionState.dragging || !interactionState.selected || interactionState.dragMode !== 'move') return;
  getNDC(e);
  raycaster.setFromCamera(mouse, sceneRefs.camera!);
  const lp = localDragPoint();
  if (!lp) return;
  const tr = handTrack(MY_SEAT);
  let along = tr.axis === 'z' ? lp.x : lp.z;
  along = Math.max(-HAND_HALF_RANGE, Math.min(HAND_HALF_RANGE, along));
  const { x, z } = alongToWorld(MY_SEAT as number, along as number);
  // pointermove 每秒 60-120 次触发, 用 yawQuatCached 避免每次 new Quaternion+Vector3 (消除 GC 压力)
  const q = yawQuatCached(tr.rotY);
  interactionState.selected.body.quaternion.set(q.x, q.y, q.z, q.w);
  interactionState.selected.body.position.set(x as number, STAND_TILE_Y + TILE_RISE, z as number);
  interactionState.dirtyBodies.set(interactionState.selected.body, interactionState.selected.mesh);
  if (interactionState.ghost) interactionState.ghost.position.set(x as number, STAND_TILE_Y, z as number);
  reorderDuringDrag();
}

function reorderDuringDrag() {
  if (!interactionState.selected) return;
  const tr = handTrack(MY_SEAT);
  const along = tr.axis === 'z' ? interactionState.selected.body.position.x : interactionState.selected.body.position.z;
  const sp = CFG.tile.w + CFG.spacing.handGap;
  const n = handState.myHand.length;
  let want = Math.round(along / sp + (n - 1) / 2);
  want = Math.max(0, Math.min(n - 1, want));
  const cur = handState.myHand.indexOf(interactionState.selected);
  if (want !== cur && cur >= 0) {
    handState.myHand.splice(cur, 1);
    handState.myHand.splice(want, 0, interactionState.selected);
    recomputeSlots();
    // 拖拽中用非动画重排 (消除每帧 ~28 个动画闭包)
    relayoutHand(false, interactionState.selected);
  }
}

function onPointerUp() {
  if (interactionState.pending && !interactionState.dragging) {
    interactionState.pending = null;
    if (sceneRefs.controls) sceneRefs.controls.enabled = true;
    return;
  }
  interactionState.pending = null;
  if (!interactionState.dragging || !interactionState.selected) {
    if (sceneRefs.controls) sceneRefs.controls.enabled = true;
    sceneRefs.renderer!.domElement.style.cursor = 'grab';
    return;
  }
  if (interactionState.dragMode === 'move') {
    removeGhost();
    recomputeSlots();
    const idx = handState.myHand.indexOf(interactionState.selected);
    const { x, z } = alongToWorld(MY_SEAT, handState.handSlotPos[idx]);
    animateTo(interactionState.selected.body, x as number, STAND_TILE_Y, z as number, handTrack(MY_SEAT).rotY, 180);
    relayoutHand(true, interactionState.selected);
  }
  interactionState.dragging = false;
  interactionState.dragMode = null;
  if (sceneRefs.controls) sceneRefs.controls.enabled = true;
  sceneRefs.renderer!.domElement.style.cursor = 'grab';
}

function onContext(e: any) {
  e.preventDefault();
}

// 移动端触摸手势 (双指捏合缩放视角, 单指拖拽手牌)
// 设备判定统一走 constants.IS_MOBILE
let _touchPinchDist = 0;
let _isPinching = false;

function onTouchStart(e: TouchEvent) {
  if (e.touches.length === 2) {
    // 双指捏合: 计算初始距离
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    _touchPinchDist = Math.hypot(dx, dy);
    _isPinching = true;
    // 禁用 OrbitControls, 让 pinch 事件控制
    if (sceneRefs.controls) sceneRefs.controls.enabled = false;
  }
}

function onTouchMove(e: TouchEvent) {
  if (_isPinching && e.touches.length === 2 && sceneRefs.camera && sceneRefs.controls) {
    e.preventDefault();
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    const dist = Math.hypot(dx, dy);
    // 捏合改用「围绕 controls.target 缩放距离」, 与 OrbitControls 内部球坐标体系保持一致,
    // 手指抬起重新启用 controls 时不再出现视角突跳; 同时置 dirty 标记让主循环立即 resync
    const target = sceneRefs.controls.target;
    const offset = sceneRefs.camera.position.clone().sub(target);
    const factor = _touchPinchDist > 0 ? dist / _touchPinchDist : 1;
    offset.multiplyScalar(factor);
    const len = offset.length();
    const clamped = Math.max(12, Math.min(42, len));
    offset.setLength(clamped);
    sceneRefs.camera.position.copy(target).add(offset);
    sceneRefs._controlsDirty = true;
    sceneRefs._controlsIdle = 0;
    _touchPinchDist = dist;
  }
}

function onTouchEnd(e: TouchEvent) {
  if (e.touches.length < 2) {
    _isPinching = false;
    // 恢复 OrbitControls
    if (sceneRefs.controls) sceneRefs.controls.enabled = true;
  }
}

function bindInteraction() {
  const el = sceneRefs.renderer!.domElement;
  el.addEventListener('pointerdown', onPointerDown);
  el.addEventListener('pointermove', onPointerMove);
  el.addEventListener('pointerup', onPointerUp);
  // 浏览器手势/失焦会发 pointercancel 而不是 pointerup, 必须与 up 同等处理,
  // 否则拖动状态残留 (相机锁死)。与 onPointerDown 的 setPointerCapture 配合。
  el.addEventListener('pointercancel', onPointerUp);
  el.addEventListener('contextmenu', onContext);
  el.style.cursor = 'grab';

  // 移动端触摸手势 (双指捏合缩放)
  if (IS_MOBILE) {
    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: false });
    // 移动端隐藏鼠标光标
    el.style.cursor = 'default';
    // 移动端模式提示也走 dlog (默认静默, ?dbg=1 时输出)
    dlog('[interaction] 移动端模式已启用: 触摸手势 + 降低渲染质量');
  }
}

export {
  bindInteraction,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onContext,
  selectHand,
  clearSelect,
  recomputeSlots,
  relayoutHand,
  sortMyHand,
  sortAndRelayoutHand,
};

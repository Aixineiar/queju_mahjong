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
  tileLabel,
} from './constants.ts';
import { setEmissive, finalizeThrow } from './board.ts';
import { toast, updateDiscardBtn, claimBarActive } from './ui.ts';
import { T, fmtFill } from './i18n/index.ts';
import { animateTo } from './animation/tile-anims.ts';
import { yawQuatCached, restBody, _Y_AXIS } from './core/geo.ts';
import { playSound } from './core/audio.ts';
import { CAMERA } from './scene/env/layout.ts';

const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();
const dragPlane = new THREE.Plane();
const intersectPt = new THREE.Vector3();
const _localPt = new THREE.Vector3();

// 长按悬空: 按住手牌超过该时长且未拖动/未松手, 牌直接提起 (不用等拖动 6px)
const HOLD_LIFT_MS = 120;
let _holdTimer: ReturnType<typeof setTimeout> | null = null;

function clearHoldTimer() {
  if (_holdTimer !== null) {
    clearTimeout(_holdTimer);
    _holdTimer = null;
  }
}

function getNDC(e: any) {
  const r = sceneRefs.renderer!.domElement.getBoundingClientRect();
  mouse.x = ((e.clientX - r.left) / r.width) * 2 - 1;
  mouse.y = -((e.clientY - r.top) / r.height) * 2 + 1;
}

function handMeshes() {
  return handState.myHand.map((o: any) => o.mesh);
}

/**
 * 选中牌的文字回显 (HUD 可见 + aria-live 播报)。
 * 纯键盘/读屏用户看不到 3D 高亮, 必须有一条文字告诉他们"当前选中的是哪张、
 * 第几张", 否则方向键移动选择是完全不可感知的。
 */
function echoSelection() {
  const node = document.getElementById('selectionEcho');
  if (!node) return;
  const sel = interactionState.selected;
  const idx = sel ? handState.myHand.indexOf(sel) : -1;
  node.textContent =
    sel && idx >= 0
      ? fmtFill(T.selectionEchoFmt, { tile: tileLabel(sel as any), idx: idx + 1, total: handState.myHand.length })
      : '';
}

function selectHand(obj: any) {
  for (const o of handState.myHand) setEmissive(o.mesh, EMISSIVE.OFF);
  interactionState.selected = obj;
  setEmissive(obj.mesh, EMISSIVE.SELECT);
  playSound('select');
  echoSelection();
  updateDiscardBtn();
}

function clearSelect() {
  if (interactionState.selected) {
    setEmissive(interactionState.selected.mesh, EMISSIVE.OFF);
  }
  interactionState.selected = null;
  echoSelection();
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
      toast(T.toastNotYourTurn, 1200);
      return;
    }
    if (!interactionState.selected || !handState.myHand.includes(interactionState.selected)) {
      toast(T.toastSelectFirstRight, 1600);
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
  // 长按悬空: 按住不动超过 HOLD_LIFT_MS 直接起牌, 不必先拖动 6px
  clearHoldTimer();
  _holdTimer = setTimeout(() => {
    _holdTimer = null;
    if (!interactionState.pending || interactionState.dragging) return;
    if (interactionState.pending.obj !== obj) return;
    beginArrangeDrag(obj);
  }, HOLD_LIFT_MS);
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

/**
 * 发牌结束 (DEAL_END) 的手牌落位: 在 myHand 已按需排好序、handSlotPos 已重算之后调用。
 * 发牌步进 (55/80ms) 短于发牌飞行 (110ms), DEAL_END 时最后 1~2 张可能还在空中:
 *   1) 先把落在手牌 body 上的发牌补间就地收尾 (finish -> applyEnd/onDone) 并移出队列;
 *   2) 再把所有手牌直接吸附到最终槽位 (relayoutHand(false))。
 * 不能只 relayoutHand(false): 旧发牌补间后续帧的 update()/applyEnd() 仍会把 body
 * 拉回发牌顺序的旧终点, 排序结果看起来就"没生效"。
 */
function settleDealHand(): void {
  const handBodies = new Set<any>();
  for (let i = 0; i < handState.myHand.length; i++) handBodies.add(handState.myHand[i].body);
  for (let k = interactionState.animations.length - 1; k >= 0; k--) {
    const a: any = interactionState.animations[k];
    if (!a.body || !handBodies.has(a.body)) continue;
    // finish 幂等: 吸附到旧终点并触发 onDone (发牌补间没有 onDone 也无妨), 然后丢弃该补间。
    if (typeof a.finish === 'function') a.finish();
    interactionState.animations.splice(k, 1);
  }
  relayoutHand(false);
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
    // 未满长按时长就开始拖动: 走快速拖拽路径, 取消长按计时
    clearHoldTimer();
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
  clearHoldTimer();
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
    // 上限/下限与 OrbitControls (scene/init.ts 按视口档位设进 controls) 对齐:
    // 超过 maxDistance 时相机穿出房间墙外, 会看见墙背面/场景空洞。
    // 第六轮: 改用 controls.maxDistance (桌面 30 / 竖屏 38 / 短屏 40), 不再用桌面档 CAMERA.maxDist 误夹竖屏。
    const maxD = sceneRefs.controls.maxDistance || CAMERA.maxDist;
    const clamped = Math.max(CAMERA.minDist, Math.min(maxD, len));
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

// ============ 键盘操作 (无鼠标完成选牌 + 出牌) ============
// 手牌选中的唯一入口原本是指针射线拾取, 纯键盘用户能进牌桌但永远打不出牌
// (WCAG 2.1.1)。这里补上: ←/→ 移动选中、Enter/Space 打出、Esc 取消。
// 输入框/对话框/原生按钮聚焦时不抢占按键 (避免与原生行为重复触发)。
function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function isNativeInteractive(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return /^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
}

function onKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || isTypingTarget(e.target)) return;
  // 结算/错误弹窗打开期间不抢键盘: 交给 <dialog> 的原生焦点陷阱与 Esc
  if (document.querySelector('dialog[open]')) return;
  if (gameState.phase !== PHASE.PLAY || gameState.gameEnded) return;
  const hand = handState.myHand;
  if (!hand.length) return;
  const myTurn = gameState.currentTurn === MY_SEAT;

  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const dir = e.key === 'ArrowRight' ? 1 : -1;
    const cur = interactionState.selected ? hand.indexOf(interactionState.selected) : -1;
    const next = cur < 0 ? (dir > 0 ? 0 : hand.length - 1) : (cur + dir + hand.length) % hand.length;
    selectHand(hand[next]);
    e.preventDefault();
    return;
  }

  if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
    if (isNativeInteractive(e.target)) return; // 焦点在按钮上: 走原生 click, 避免双重出牌
    if (!myTurn) {
      toast(T.toastNotYourTurn, 1200);
      e.preventDefault();
      return;
    }
    const sel = interactionState.selected;
    if (!sel || !hand.includes(sel)) {
      toast(T.toastSelectFirst, 1500);
      e.preventDefault();
      return;
    }
    finalizeThrow(sel);
    e.preventDefault();
    return;
  }

  if (e.key === 'Escape') {
    // U-08: 限时认领条存活期间 Esc 归认领条处理, 不连带清空选牌;
    // 工具弹卡的 Esc 收起由 ui.ts 另行处理。
    if (claimBarActive()) return;
    clearSelect();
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
  // 键盘: 挂在 document 上, 这样焦点在 body/画布/任意非输入控件时都生效
  document.addEventListener('keydown', onKeyDown);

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
  settleDealHand,
  sortMyHand,
  sortAndRelayoutHand,
  onKeyDown,
};

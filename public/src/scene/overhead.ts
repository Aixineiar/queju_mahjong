// ============================================================
// scene/overhead.ts — 俯视硬隐藏 (天花板/吊灯/壁灯)
// ------------------------------------------------------------
// 视角往上拖 (极角变小) 时, 顶棚梁架与吊灯会挡住牌桌。这里只做**硬隐藏**:
//   · 极角 < 28° → 整组 visible=false
//   · 相机高于顶棚 (y > CEIL_Y - 0.25) → 同样隐藏, 避免从上方看到梁架顶面
//   · 其余时间整组完全不透明 (visible=true, 材质保持 opaque)
//
// 为什么不再做透明度淡出:
//   旧实现把天花/梁/灯笼材质强制 transparent=true 并在 20°~48° 调 opacity,
//   相机贴近/穿过天花时半透明面片按深度排序会产生整块暗色覆盖 (用户截图里的
//   "灯周围暗块")。改成立即隐藏后, 透明队列里不再有建筑材质, 从根上消除该问题。
//
// 点光源不进隐藏子树, 灯光计数恒定, 受光材质的 shader program 走缓存,
// 俯视切换无重编译卡顿 (主循环每帧只做几次数值比较)。
//
// 注册接口 (供 room.ts / props.ts 调用):
//   registerOverheadGroup(group)          顶棚整体 / 吊灯 / 壁灯组
// ------------------------------------------------------------
import * as THREE from 'three';
import { sceneRefs } from '../state/scene-refs.ts';
import { CEIL_Y } from './env/layout.ts';

interface OverheadEntry {
  obj: THREE.Object3D;
}

export const _overhead: {
  entries: OverheadEntry[];
  visibleNow: boolean;
  lastPolar: number;
  lastAbove: boolean;
} = { entries: [], visibleNow: true, lastPolar: -1, lastAbove: false };

/** 极角阈值: <28° 时硬隐藏 (仅正上方附近) */
const OVERHEAD_HIDE_POLAR = (28 * Math.PI) / 180;
/** 相机高于顶棚时的安全余量 */
const CEIL_MARGIN = 0.25;
const _polarV = new THREE.Vector3(); // 极角计算复用向量 (避免每帧 new)

/**
 * 注册一个需要俯视隐藏的物体。
 * @param obj 顶棚构件 (梁架 / 井口天花 / 吊灯视觉体 / 四角宫灯组)
 * @param _mats 兼容旧签名保留, 不再使用 (建筑材质必须保持 opaque)
 * @param _hardHide 兼容旧签名保留, 现在恒为硬隐藏
 */
export function registerOverheadGroup(obj: THREE.Object3D, _mats?: THREE.Material[], _hardHide = true): OverheadEntry {
  const entry: OverheadEntry = { obj };
  _overhead.entries.push(entry);
  return entry;
}

/** 清空注册表 (场景重建时调用, 防止旧对象被引用) */
export function clearOverheadGroups() {
  _overhead.entries.length = 0;
  _overhead.visibleNow = true;
  _overhead.lastPolar = -1;
  _overhead.lastAbove = false;
}

/** 每帧调用 (main tick): 按极角/相机高度硬隐藏顶棚与灯, 其余时间完全不透明。 */
export function updateOverheadFade() {
  const cam = sceneRefs.camera;
  const controls = sceneRefs.controls;
  if (!cam || !controls || _overhead.entries.length === 0) return;
  // 极角: 0 = 正顶俯视, π/2 = 平视。每帧由相机实际位置反推, 跟随阻尼平滑变化
  _polarV.copy(cam.position).sub(controls.target);
  const dist = _polarV.length();
  const polar = dist > 1e-6 ? Math.acos(Math.max(-1, Math.min(1, _polarV.y / dist))) : 0;
  const aboveCeil = cam.position.y > CEIL_Y - CEIL_MARGIN;
  const visNow = polar > OVERHEAD_HIDE_POLAR && !aboveCeil;
  // 量化极角避免每帧写 visible; 相机高度跨越顶棚时才重新判断
  if (
    visNow === _overhead.visibleNow &&
    Math.abs(polar - _overhead.lastPolar) < 0.002 &&
    aboveCeil === _overhead.lastAbove
  )
    return;
  _overhead.lastPolar = polar;
  _overhead.lastAbove = aboveCeil;
  _overhead.visibleNow = visNow;
  for (const e of _overhead.entries) e.obj.visible = visNow;
}

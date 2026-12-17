// ============================================================
// scene/environment.ts — 场景环境编排层
// ------------------------------------------------------------
// 本文件**只做编排**, 不再内联任何几何 —— 这是 2026-09 场景重构的核心变化:
//
//   env/room.ts      房间建筑 (地板/地毯/墙裙/格栅窗/顶棚梁架/角柱)
//   env/props.ts     家具道具 (屏风/茶席/圆凳/盆景几/矮柜/香几/行灯/宫灯/四角宫灯)
//   env/plants.ts    程序化植物 (盆景/大盆栽)
//   env/wall-art.ts  墙面字画 (横卷 + 立轴)
//   env/fx.ts        窗光光池 / 体积光柱 / 后期管线
//   lights.ts        三段式布光 + 实时阴影
//
// 这里负责:
//   1. 背景天幕 + IBL 环境光 + 雾
//   2. 按固定顺序调用上面各模块 (顺序影响重叠件的绘制次序, 不要随意打乱)
//   3. 顶层 env Group 挂到 scene
//
// 坐标系与锚点全部来自 env/layout.ts (唯一数值源), 本文件不含魔法数字。
// ------------------------------------------------------------
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Tex } from '../tex.ts';
import { sceneRefs } from '../state/scene-refs.ts';
import { IS_MOBILE, dlog } from '../constants.ts';
import { buildRoom } from './env/room.ts';
import { buildProps } from './env/props.ts';
import { buildWallArt } from './env/wall-art.ts';
import { buildFx } from './env/fx.ts';
import { clearOverheadGroups } from './overhead.ts';
import { ROOM_HALF, CEIL_Y, FOG, LIGHTS, CAMERA } from './env/layout.ts';

/** 环境构建耗时打点 (dlog 门控, 生产零开销) */
function timed<T>(label: string, fn: () => T): T {
  const t0 = performance.now();
  const r = fn();
  dlog(`[perf]   env/${label}: ${(performance.now() - t0).toFixed(1)}ms`);
  return r;
}

export function buildEnvironment() {
  const scene = sceneRefs.scene!;
  const t0 = performance.now();

  // 场景重建时先清空俯视淡出注册表, 避免残留指向已释放对象
  clearOverheadGroups();

  // ---- 背景天幕: 房间几何之外的兜底视野 (等距柱状暖褐渐变) ----
  scene.background = Tex.makeBackground();

  // ---- IBL 环境光: RoomEnvironment 给材质柔和的漫反射与反射细节 ----
  // 强度 0.55 是"够用但不冲淡明暗"的平衡点: 再高会把阴影洗掉, 再低金属会发黑。
  const pmrem = new THREE.PMREMGenerator(sceneRefs.renderer!);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = LIGHTS.intensity.environment;
  pmrem.dispose();

  // ---- 轻雾: 让 3780 mm 见方厅堂的远角自然沉暗, 增加进深 ----
  // 起点 74 单位 (2.6 m) / 终点 200 单位: 相机最远 44, 房间对角 ≈ 152,
  // 远处墙面刚好被雾压暗, 又不会把牌桌 (半径 ~11.5) 染上雾色。
  scene.fog = new THREE.Fog(FOG.color, FOG.near, FOG.far);

  const env = new THREE.Group();
  env.name = 'environment';

  // ---- 按层次构建: 先建筑 → 再墙面装饰 → 再家具道具 → 最后光效 ----
  // 顺序有意义: 透明/加色光效必须最后加, 保证其在透明队列里的排序稳定。
  timed('room', () => buildRoom(env));
  timed('wallArt', () => buildWallArt(env));
  timed('props', () => buildProps(env));
  timed('fx', () => buildFx(env));

  scene.add(env);

  // 房间尺寸自检 (只在调试模式输出):
  //   · 水平: 拉到最远时相机与墙之间要留余量, 否则会穿出墙外, 看到被背面剔除后的空洞;
  //   · 垂直: 最远距离 + 最高极角下的相机高度必须低于顶棚, 否则会穿过天花看到梁架顶面。
  const maxDist = CAMERA.maxDist;
  const camMaxY = CAMERA.targetY + Math.cos(CAMERA.minPolar) * maxDist;
  if (ROOM_HALF - maxDist < 6) {
    console.warn(
      `[env] ROOM_HALF(${ROOM_HALF}) 与相机 maxDistance(${maxDist}) 的余量不足 6 单位, ` +
        `拉远视角会贴墙/穿墙。请调整 env/layout.ts 的 CAMERA.maxDist。`
    );
  }
  if (camMaxY > CEIL_Y - 4) {
    console.warn(
      `[env] 相机最高点 y=${camMaxY.toFixed(1)} 太接近顶棚 ${CEIL_Y.toFixed(1)}, ` +
        `会穿过天花看到梁架顶面。请调整 CAMERA.maxDist / minPolar。`
    );
  }

  dlog(
    `[perf] buildEnvironment 内部合计: ${(performance.now() - t0).toFixed(1)}ms ` +
      `(移动端=${IS_MOBILE}, 房间半边长=${ROOM_HALF})`
  );
  return env;
}

// ============================================================
// geo.ts — 几何与物理体辅助工具
// ============================================================
// 集中管理 yawQuat 构造 / restBody / makeTileBody 工厂, 减少各处重复与 GC 压力。
// 几何布局函数 (alongToWorld / discardCell / seatFromRotY / tileLabel) 的唯一所有者是 constants.ts。
import * as THREE from 'three';
import * as CANNON from './physics.ts';
import { IS_MOBILE } from '../constants.ts';

// 共享 Y 轴单位向量 (避免每次 new THREE.Vector3(0, 1, 0))
export const _Y_AXIS = new THREE.Vector3(0, 1, 0);

// yawQuat 工厂 — 消除散落各处的 new Quaternion+new Vector3 GC 压力
export function yawQuat(rotY: number): THREE.Quaternion {
  return new THREE.Quaternion().setFromAxisAngle(_Y_AXIS, rotY);
}

// 缓存常用 rotY 的 yawQuat (90° 整数倍)
// 牌桌四个方位 seat 0/1/2/3 对应 rotY 0/-90/180/90, 缓存命中率高
const _yawQuatCache = new Map<number, THREE.Quaternion>();
export function yawQuatCached(rotY: number) {
  let q = _yawQuatCache.get(rotY);
  if (!q) {
    q = yawQuat(rotY);
    _yawQuatCache.set(rotY, q);
  }
  return q;
}

// restBody — 清零速度并休眠 (牌安放到位后调用);
export function restBody(body: CANNON.Body) {
  body.velocity.setZero();
  body.angularVelocity.setZero();
  body.sleep();
}

// makeTileBody 工厂 — createStandTile / createStandTileBack 的公共实现
//   mesh: 已创建的 Three.js mesh (TileFactory.create 或 createBack)
//   extra: 附加到返回对象的字段 (如 { id, type, value } 或 { id, isOpponent: true })
//   deps:  { HALF_W, HALF_H, HALF_D, matTile, world }
export interface MakeTileBodyDeps {
  HALF_W: number;
  HALF_H: number;
  HALF_D: number;
  matTile: CANNON.Material;
  world: CANNON.World;
}
export function makeTileBody<T extends Record<string, unknown>>(
  mesh: THREE.Mesh,
  extra: T,
  deps: MakeTileBodyDeps
): T & { mesh: THREE.Mesh; body: CANNON.Body } {
  const { HALF_W, HALF_H, HALF_D, matTile, world } = deps;
  const body = new CANNON.Body({
    mass: 0,
    type: CANNON.Body.KINEMATIC,
    shape: new CANNON.Box(new CANNON.Vec3(HALF_W, HALF_H, HALF_D)),
    material: matTile,
  });
  // 把 mesh 引用存到 body.userData, 主循环 dirty 同步时直接取出, 无需遍历全量手牌
  (body as BodyWithUserData).userData = { _mesh: mesh };
  world.addBody(body);
  // 牌是桌面上的主角: 必须有接触影并接收彼此/家具的遮挡, 否则写实感差一截。
  // 移动端不开 (GPU 与带宽都不允许, 与阴影贴图整体关闭保持一致)。
  mesh.castShadow = !IS_MOBILE;
  mesh.receiveShadow = !IS_MOBILE;
  mesh.position.copy(body.position);
  mesh.quaternion.copy(body.quaternion);
  return { mesh, body, ...extra };
}

// CANNON.Body 默认不带 userData, 此处为其扩展 (见 types.d.ts 模块增强)
export interface BodyWithUserData extends CANNON.Body {
  userData: Record<string, unknown> | undefined;
}

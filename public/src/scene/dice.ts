// ============================================================
// scene/dice.ts — 骰子构建 (从 scene.ts 拆出)
// ------------------------------------------------------------
// 圆角骰子 mesh + KINEMATIC 物理体 (动画驱动, 无真实物理)。
// showDiceResult 的实现在 animation/dice-anims.ts。
// ------------------------------------------------------------
import * as THREE from 'three';
import * as CANNON from '../core/physics.ts';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Tex } from '../tex.ts';
import { sceneRefs } from '../state/scene-refs.ts';
import { CFG, IS_MOBILE } from '../constants.ts';
import { world } from '../core/physics.ts';

export function buildDice() {
  const size = CFG.dice.size;
  // 圆角骰子 (真实骰子倒角), 与物理体 (仍为直角 Box) 尺寸一致, 不影响点数判定
  const geo = new RoundedBoxGeometry(size, size, size, 4, size * 0.14);
  const halfExtents = new CANNON.Vec3(size / 2, size / 2, size / 2);
  const startY = CFG.dice.trayBottomY + size / 2 + 0.02;
  const { diceMeshes, diceBodies } = sceneRefs;
  // 共享 6 个骰子面材质 (两个骰子的相同点数面复用同一纹理, 节省 6×65KB = 390KB GPU 内存)
  const sharedDiceMats = [1, 2, 3, 4, 5, 6].map(
    (n: any) =>
      new THREE.MeshPhysicalMaterial({
        map: Tex.makeDiceFace(n),
        roughness: 0.24,
        metalness: 0.02,
        clearcoat: 0.6,
        clearcoatRoughness: 0.25,
      })
  );
  for (let i = 0; i < 2; i++) {
    const mesh = new THREE.Mesh(geo, sharedDiceMats);
    // 骰子投出/落桌时需要真实投影, 否则会像贴纸一样浮在桌面上
    mesh.castShadow = !IS_MOBILE;
    mesh.receiveShadow = !IS_MOBILE;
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

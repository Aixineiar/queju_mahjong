// ============================================================
// animation/dice-anims.ts — 骰子动画 (showDiceResult)
// ============================================================
// 两个骰子从初始位置旋转飞到目标点数姿态; 动画期间置 sceneRefs._diceActive,
// 主循环仅在该标记为真时做 mesh↔body 同步。
import * as THREE from 'three';
import * as CANNON from '../core/physics.ts';
import { CFG } from '../constants.ts';
import { sceneRefs } from '../state/scene-refs.ts';
import { interactionState } from '../state/interaction-state.ts';
import { _Y_AXIS } from '../core/geo.ts';
import { cancelAnimsFor } from './core.ts';

// 点数 → 朝上的面法线 (世界系)
const FACE_NORMAL: Record<number, THREE.Vector3> = {
  1: new THREE.Vector3(1, 0, 0),
  2: new THREE.Vector3(-1, 0, 0),
  3: new THREE.Vector3(0, 1, 0),
  4: new THREE.Vector3(0, -1, 0),
  5: new THREE.Vector3(0, 0, 1),
  6: new THREE.Vector3(0, 0, -1),
};

// 动画期间的复用对象 (避免每帧 new)
const _spinQ = new THREE.Quaternion();
const _outQ = new THREE.Quaternion();

// 显示骰子点数动画: 两个骰子从初始位置旋转飞到目标点数姿态
// values: [点数1, 点数2]; onComplete: 动画结束回调 (显示点数)
export function showDiceResult(values: number[], onComplete?: () => void): void {
  const size = CFG.dice.size;
  const restY = CFG.dice.trayBottomY + size / 2 + 0.02;
  const halfHole = CFG.table.holeSize / 2;
  const R = halfHole - size / 2 - 0.12;
  let doneCount = 0;
  const total = sceneRefs.diceBodies.length;
  sceneRefs._diceActive = true;
  sceneRefs.diceBodies.forEach((b: CANNON.Body, i: number) => {
    // 重入: 先取消该 body 上仍在跑的旧骰子动画, 避免新旧两套动画同时写位姿/重复收尾
    cancelAnimsFor(b);
    b.type = CANNON.Body.KINEMATIC;
    b.wakeUp();
    const baseX = -0.55 + i * 1.1;
    const target = FACE_NORMAL[values[i]] || FACE_NORMAL[3];
    // 姿态: 让目标点数面朝上, 再叠加绕 Y 的随机朝向
    const qFace = new THREE.Quaternion().setFromUnitVectors(target, _Y_AXIS);
    const yaw = new THREE.Quaternion().setFromAxisAngle(_Y_AXIS, i * 0.6);
    const final = yaw.multiply(qFace);
    const turns = 4 + i * 0.5;
    const phase0 = i * Math.PI;
    const dur = CFG.anim.dice;
    // t0 挂到 anim 对象上, 让 main.ts visibilitychange 的暂停恢复逻辑生效
    const t0 = performance.now();
    interactionState.animations.push({
      body: b, // 骰子 body, 用于 cancelAnimsFor 匹配
      t0,
      update: (): boolean => {
        const t = Math.min((performance.now() - t0) / dur, 1);
        const ease = 1 - Math.pow(1 - t, 3);
        const ang = turns * 2 * Math.PI * ease + phase0;
        _spinQ.setFromAxisAngle(_Y_AXIS, ang);
        _outQ.slerpQuaternions(_spinQ, final, t * t);
        (b.quaternion as unknown as THREE.Quaternion).copy(_outQ);
        const shrink = 1 - t * t;
        const ox = Math.cos(ang) * R,
          oz = Math.sin(ang) * R;
        b.position.set(baseX + (ox - baseX) * shrink, restY, oz * shrink);
        if (t >= 1) {
          doneCount++;
          // 最后一个骰子动画结束时, 调回调 (显示点数) 并解除同步标记
          if (doneCount === total) {
            sceneRefs._diceActive = false;
            if (typeof onComplete === 'function') {
              onComplete();
            }
          }
          return false;
        }
        return true;
      },
    });
  });
}

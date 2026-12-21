// ============================================================
// scene/marks.ts — 桌面方位字 + 庄家位标记 (从 scene.ts 拆出)
// ------------------------------------------------------------
// 东南西北四个方位字平贴在中央骰盘与弃牌区之间的绒布空档上;
// 庄家标记 ("庄" 金底圆牌) 由 setDealerMark 随 PHASE.DEAL / 重连恢复定位。
// 2026-12-20 第二轮: 弃牌区改为从 2.505 起的对角扇区后, 旧方位字 (r2.5, 1.0 方块)
// 与庄标 (r3.35, .7) 会被第 0 行弃牌压住。两者缩小并收进 1.9 (骰盘铜围外沿) 到
// 2.505 (弃牌区内沿) 之间的绒布窄带: 方位字 .6 方块 @ r2.2025 (径向 1.90..2.50),
// 庄标 .42 圆牌 @ r2.2 沿切向偏 .62 (共 1.99..2.41 深, 不再与弃牌行重叠)。
// ------------------------------------------------------------
import * as THREE from 'three';
import { sceneRefs } from '../state/scene-refs.ts';
import { CFG, DIR_NAME, MY_SEAT } from '../constants.ts';
import { requestRender } from './render-clock.ts';

const SEAT_MARK_R = 2.2025;
const DEALER_MARK_R = 2.2;
const SEAT_MARK_SIZE = 0.6;
const DEALER_MARK_SIZE = 0.42;
// 庄标沿「该座位视角的右手方向」偏一个牌宽: seat0 +x, seat1 +z, seat2 +x, seat3 −z
const DEALER_MARK_OFFSET = 0.62;
const DEALER_TANGENT: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0, 1],
  [1, 0],
  [0, -1],
];
// 平贴姿态: 先绕自身法线自旋 (rotation.z / group rotation.y), 再绕 X 放平
// seat 0=南(z+) 1=西(x-) 2=北(z-) 3=东(x+), 与 SEAT_TRACK 方位一致
const SEAT_MARK_ROT = [0, -Math.PI / 2, Math.PI, Math.PI / 2];

function _seatMarkPos(seat: number, r: number): { x: number; z: number } {
  if (seat === 0) return { x: 0, z: r };
  if (seat === 1) return { x: -r, z: 0 };
  if (seat === 2) return { x: 0, z: -r };
  return { x: r, z: 0 };
}

function _makeCharTexture(ch: string, coin: boolean, mine = false): THREE.Texture {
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
  } else {
    // 第三轮「四方归序」：方位字改成「绒面印章」——半透明深底圆 + 细金环，
    // 字放大到 184px 并加暗描边/阴影；仍是 1.9–2.505 窄带内的 .6 方块（不压骰盘/弃牌）。
    ctx.beginPath();
    ctx.arc(128, 128, 112, 0, Math.PI * 2);
    ctx.fillStyle = mine ? 'rgba(34,14,8,0.42)' : 'rgba(12,26,18,0.36)';
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = mine ? 'rgba(229,117,79,0.55)' : 'rgba(212,160,76,0.5)';
    ctx.stroke();
  }
  ctx.font = 'bold 184px "PingFang SC","Microsoft YaHei",serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 4;
  // 自己座位的方位字用朱砂红, 其余三家保持鎏金 — 一眼认出"这是我"
  ctx.fillStyle = mine ? 'rgba(240,130,90,0.98)' : coin ? '#f4d999' : 'rgba(232,190,110,0.98)';
  ctx.fillText(ch, 128, 132);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function buildSeatMarks() {
  const y = CFG.table.feltHeight + 0.015;
  for (let s = 0; s < 4; s++) {
    const p = _seatMarkPos(s, SEAT_MARK_R);
    const mat = new THREE.MeshBasicMaterial({
      map: _makeCharTexture(DIR_NAME[s], false, s === MY_SEAT),
      transparent: true,
      depthWrite: false,
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(SEAT_MARK_SIZE, SEAT_MARK_SIZE), mat);
    m.position.set(p.x, y, p.z);
    m.rotation.x = -Math.PI / 2;
    m.rotation.z = SEAT_MARK_ROT[s];
    m.renderOrder = 1;
    sceneRefs.seatPivot!.add(m);
  }
  // 庄家位标记 (初始隐藏, setDealerMark 定位)
  const mark = new THREE.Group();
  const d = new THREE.Mesh(
    new THREE.PlaneGeometry(DEALER_MARK_SIZE, DEALER_MARK_SIZE),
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
export function setDealerMark(seat: number) {
  const mark = sceneRefs.dealerMark;
  if (!mark) return;
  if (seat == null || seat < 0 || seat > 3) {
    mark.visible = false;
    requestRender();
    return;
  }
  const base = _seatMarkPos(seat, DEALER_MARK_R);
  const [tx, tz] = DEALER_TANGENT[seat] ?? [1, 0];
  const p = { x: base.x + tx * DEALER_MARK_OFFSET, z: base.z + tz * DEALER_MARK_OFFSET };
  mark.position.set(p.x, CFG.table.feltHeight + 0.015, p.z);
  mark.rotation.y = SEAT_MARK_ROT[seat];
  mark.visible = true;
  requestRender();
}

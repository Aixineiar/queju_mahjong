// ============================================================
// scene/marks.ts — 桌面方位字 + 庄家位标记 (从 scene.ts 拆出)
// ------------------------------------------------------------
// 东南西北四个方位字平贴在中央骰盘与弃牌区之间的绒布空档上;
// 庄家标记 ("庄" 金底圆牌) 由 setDealerMark 随 PHASE.DEAL / 重连恢复定位。
// 位置避让: 方位字半径 2.5 / 庄标半径 3.35, 均小于弃牌区内沿 3.8,
// 不与弃牌、牌墙 (7.6)、中央骰盘 (1.7) 任何一方重叠。
// ------------------------------------------------------------
import * as THREE from 'three';
import { sceneRefs } from '../state/scene-refs.ts';
import { CFG, DIR_NAME, MY_SEAT } from '../constants.ts';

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
  }
  ctx.font = 'bold 150px "PingFang SC","Microsoft YaHei",serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // 自己座位的方位字用朱砂红, 其余三家保持鎏金 — 一眼认出"这是我"
  ctx.fillStyle = mine ? 'rgba(229,117,79,0.95)' : coin ? '#f4d999' : 'rgba(212,160,76,0.92)';
  ctx.fillText(ch, 128, 138);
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
export function setDealerMark(seat: number) {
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

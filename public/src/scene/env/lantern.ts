// ============================================================
// scene/env/lantern.ts — 旋转对称宫灯 (吊灯 / 壁灯共用)
// ------------------------------------------------------------
// 用户诉求第 3 条: "不同角度下的灯笼建模不一致"。
// 根因: 旧吊灯是 6 段 Lathe + 6 根竖骨 (六角宫灯), 壁灯是另一套 6 段模型;
//       六面体在俯视/侧视/斜视下轮廓完全不同, 两盏灯也不像同一件东西。
//
// 本模块只提供**几何** (不建 mesh), 由 props.ts 按材质合并:
//   · 16 段车削椭球灯体 → 任意水平角旋转对称
//   · 12 根等角细骨 (沿 profile 的锥度管道) → 侧视有骨架, 俯视仍均匀
//   · 圆形铜盖 (16 段) + 流苏 → 吊灯与壁灯只是 R/H/吊绳长度不同
//
// 局部坐标: 挂点 (吊绳顶端) 在 y = 0, 灯体向下生长。
//   bodyTop = -cordLen, bodyBottom = -cordLen - H
// 调用方只需 translate 到世界位置。
// ------------------------------------------------------------
import * as THREE from 'three';
import type { Profile } from '../geom.ts';
import { taperedTubeGeo } from './plants.ts';

export interface LanternOpts {
  /** 灯体最大半径 */
  R: number;
  /** 灯体高度 (bodyTop → bodyBottom) */
  H: number;
  /** 灯体分段 (默认 16; 移动端可降 12) */
  segments?: number;
  /** 竖骨数量 (默认 12; 与 segments 无整除要求, 但应为偶数保证对称) */
  ribs?: number;
  /** 吊绳长度 (从挂点到灯体顶部, 默认 0.2) */
  cordLen?: number;
}

export interface LanternParts {
  /** 灯皮 (自发光材质) */
  skin: THREE.BufferGeometry[];
  /** 骨架/铜盖/流苏 */
  frame: THREE.BufferGeometry[];
  /** 灯体中心相对挂点的 y 偏移 (放点光/泛光用) */
  bodyCenterY: number;
  /** 灯体底相对挂点的 y 偏移 */
  bodyBottomY: number;
}

/** 车削 (自动封口), 与 props.ts 的 latheGeo 同构 */
function lathe(profile: Profile, segments: number): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  const first = profile[0];
  const last = profile[profile.length - 1];
  if (first[0] > 1e-5) pts.push(new THREE.Vector2(0, first[1]));
  for (const [r, y] of profile) pts.push(new THREE.Vector2(Math.max(0, r), y));
  if (last[0] > 1e-5) pts.push(new THREE.Vector2(0, last[1]));
  return new THREE.LatheGeometry(pts, segments);
}

/**
 * 构建灯笼几何。
 * @returns skin/frame 两组几何 (调用方按材质合批), 以及灯体中心偏移。
 */
export function lanternParts(o: LanternOpts): LanternParts {
  const R = o.R;
  const H = o.H;
  const seg = Math.max(8, o.segments ?? 16);
  const ribCount = Math.max(4, o.ribs ?? 12);
  const cordLen = o.cordLen ?? 0.2;
  // 圆形铜盖/流苏/骨架的细节尺寸以 R 为基准 (吊灯 R=0.95 → u=1)
  const u = R / 0.95;
  const bodyTop = -cordLen;
  const bodyBottom = bodyTop - H;

  const skin: THREE.BufferGeometry[] = [];
  const frame: THREE.BufferGeometry[] = [];

  // ---- 灯体: 16 段椭球 (上下收口) ----
  const body: Profile = [
    [R * 0.2, 0.0],
    [R * 0.62, H * 0.09],
    [R * 0.88, H * 0.26],
    [R, H * 0.5],
    [R * 0.88, H * 0.74],
    [R * 0.62, H * 0.91],
    [R * 0.2, H],
  ];
  skin.push(lathe(body, seg).translate(0, bodyBottom, 0));

  // ---- 12 根等角竖骨: 贴合同一条 profile, 保证任何角度看都有均匀骨架 ----
  const ribR = 0.022 * u;
  for (let i = 0; i < ribCount; i++) {
    const a = (i / ribCount) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const pts: Array<[number, number, number]> = [
      [c * R * 0.24, bodyBottom, s * R * 0.24],
      [c * R * 0.9, bodyBottom + H * 0.3, s * R * 0.9],
      [c * R, bodyBottom + H * 0.5, s * R],
      [c * R * 0.9, bodyBottom + H * 0.7, s * R * 0.9],
      [c * R * 0.24, bodyBottom + H, s * R * 0.24],
    ];
    frame.push(taperedTubeGeo(pts, ribR, ribR, { radial: 5, segs: 10 }));
  }

  // ---- 上铜盖 (车削, 16 段): 从灯体顶向上 0.26u ----
  const capTop: Profile = [
    [0.0, 0.0],
    [R * 0.36, 0.0],
    [R * 0.32, 0.1 * u],
    [R * 0.16, 0.19 * u],
    [0.075 * u, 0.25 * u],
    [0.0, 0.26 * u],
  ];
  frame.push(lathe(capTop, seg).translate(0, bodyTop - 0.04 * u, 0));

  // ---- 下铜盖: 从灯体底向下 0.24u ----
  const capBot: Profile = [
    [0.0, 0.0],
    [R * 0.32, 0.0],
    [R * 0.36, 0.09 * u],
    [R * 0.2, 0.18 * u],
    [0.09 * u, 0.23 * u],
    [0.0, 0.24 * u],
  ];
  frame.push(lathe(capBot, seg).translate(0, bodyBottom - 0.24 * u, 0));

  // ---- 流苏: 结 + 穗 ----
  const knot: Profile = [
    [0.0, 0.0],
    [0.09 * u, 0.02 * u],
    [0.115 * u, 0.08 * u],
    [0.07 * u, 0.14 * u],
    [0.0, 0.16 * u],
  ];
  frame.push(lathe(knot, 10).translate(0, bodyBottom - 0.5 * u, 0));
  const tassel: Profile = [
    [0.03 * u, 0.0],
    [0.085 * u, 0.06 * u],
    [0.115 * u, 0.3 * u],
    [0.095 * u, 0.44 * u],
    [0.0, 0.46 * u],
  ];
  frame.push(lathe(tassel, 10).translate(0, bodyBottom - 0.66 * u, 0));

  // ---- 吊绳: 从挂点 (0) 落到灯体顶 (-cordLen), 带两道木雕环箍 ----
  const cord: Profile = [
    [0.09 * u, 0.0],
    [0.06 * u, 0.16 * u],
    [0.055 * u, cordLen * 0.5],
    [0.062 * u, cordLen * 0.54],
    [0.05 * u, cordLen * 0.58],
    [0.045 * u, cordLen],
  ];
  frame.push(lathe(cord, 10).translate(0, -cordLen, 0));
  const ringH = 0.1 * u;
  for (const y of [-cordLen + 0.5 * u, -cordLen + cordLen * 0.55]) {
    // 环箍: 内外径车削薄环 (profile 自下而上)
    const ring: Profile = [
      [0.05 * u, 0.0],
      [0.105 * u, 0.0],
      [0.105 * u, ringH * 0.35],
      [0.05 * u, ringH],
    ];
    frame.push(lathe(ring, 10).translate(0, y, 0));
  }

  return { skin, frame, bodyCenterY: bodyBottom + H * 0.5, bodyBottomY: bodyBottom };
}

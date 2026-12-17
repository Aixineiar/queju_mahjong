// ============================================================
// constants.ts — 全局常量与座位相关工具
// ============================================================
// 用相对路径而不是 '/proto/protocol.mjs': 根绝对路径在浏览器里能取到 (由
// server/static.ts 从 public/ 提供), 但在 Node 下会被解析成文件系统根目录,
// 导致这个模块无法被单元测试直接导入。相对路径两种环境都成立。
import { T } from './i18n/index.ts';
// 默认玩家名的兜底值: 页面加载时按当前 locale 取一次 (切语言会整页 reload)
const DEFAULT_PLAYER_NAME = T.defaultPlayerName;
import { DIR_NAME, PHASE, MSG, tileSortKey } from '../proto/protocol.mjs';

// URL 参数
// 同样做环境守卫: Node / SSR 下没有 location, 不能让模块导入直接抛 ReferenceError
const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
const MY_SEAT = parseInt(params.get('seat') ?? '-1', 10);

// 房间码 (多房间支持): URL ?room= 携带, WS 连接与 JOIN 路由到对应房间。
// 规范化规则与服务端 normalizeRoomCode (server/rooms.ts) 一致:
// 大写字母数字, 最长 8 位; 空串 = 默认房间。
// 本函数是浏览器端唯一实现 (lobby 页与本文件共用), 不要再内联第四份。
export function normalizeRoom(raw: unknown): string {
  return (typeof raw === 'string' ? raw : '')
    .trim()
    .toUpperCase()
    .slice(0, 8)
    .replace(/[^A-Z0-9]/g, '');
}
const ROOM_CODE = normalizeRoom(params.get('room'));

// 安全解码: 畸形 percent-encoding (如 ?name=%E4%B) 会让 decodeURIComponent 抛
// URIError。调用点在模块顶层, 一旦抛出整个模块导入失败 —— 页面直接白屏,
// 连错误提示都来不及渲染。解码失败时回退到默认值, 而不是让整个应用起不来。
// network.ts 的座次名解析复用同一实现, 避免两处行为不一致。
export function safeDecode(raw: string | null, fallback: string): string {
  if (raw == null || raw === '') return fallback;
  try {
    return decodeURIComponent(raw);
  } catch {
    return fallback;
  }
}
const MY_NAME = safeDecode(params.get('name'), DEFAULT_PLAYER_NAME);
/** 单机模式 (与 3 位 AI 对局): UI 用 AI 标签区分非本家座位 */
const SINGLE_MODE = params.get('mode') === 'single';

// WebSocket 主机: Vite dev (5173) 直连 8080 游戏服务, 其余用同源。
// 全前端唯一判定来源 (network.ts 与 lobby 页共用, 勿再各写一份)。
export const WS_HOST: string = (() => {
  if (typeof location === 'undefined') return '';
  const isViteDev = typeof import.meta !== 'undefined' && !!(import.meta as any).env?.DEV;
  return isViteDev ? `${location.hostname}:8080` : location.host;
})();

// 调试日志统一开关 (URL ?dbg=1 或 localStorage mj_dbg=1 启用, 默认关闭)
// 替代散落的 console.log 性能打点, 生产环境零输出
export const DBG = (() => {
  try {
    if (params.has('dbg')) return true;
    return localStorage.getItem('mj_dbg') === '1';
  } catch {
    return false;
  }
})();
export function dlog(...args: any[]): void {
  if (DBG) console.log(...args);
}

// 移动端检测 (触摸 + 小屏/移动 UA 任一命中), 全前端唯一的判定来源,
// 交互手势与渲染降级共用, 避免两套启发式结论不一致
export const IS_MOBILE: boolean = (() => {
  // 环境守卫: Node / SSR 下没有 window, 不能让模块导入直接抛 ReferenceError。
  // 没有 window 就判定为非移动端 (默认值分支, 不影响浏览器行为)。
  if (typeof window === 'undefined') return false;
  const hasTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  const isSmallScreen = window.innerWidth < 768 || window.innerHeight < 600;
  const ua = navigator.userAgent.toLowerCase();
  const isMobileUA = /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini/i.test(ua);
  return hasTouch && (isSmallScreen || isMobileUA);
})();

// 主配置
export interface CFGAnim {
  // 时长 (ms)
  dealFly: number; // 发牌飞行时长
  discard: number;
  meld: number;
  rearrange: number;
  dice: number;
  tipOver: number;
  // 弧线高度增量 (世界单位)
  flyTilePeak: number; // 发牌抛物线峰值
  discardPeakAdd: number; // 弃牌抛物线峰值
  flyToFlatPeakAdd: number; // 飞向副露区抛物线峰值
}
export interface CFG {
  table: { outerSize: number; holeSize: number; feltHeight: number; woodHeight: number; rimWidth: number };
  tile: { w: number; h: number; d: number; gap: number; radius: number };
  wall: { offset: number; perSide: number; layers: number };
  dice: { size: number; trayBottomY: number; glassY: number };
  anim: CFGAnim;
  spacing: {
    handGap: number;
    meldGap: number;
    wallGap: number;
    discardCellGap: number;
    dragThresh: number;
  };
}
const CFG: CFG = {
  table: { outerSize: 23.0, holeSize: 3.4, feltHeight: 0.4, woodHeight: 0.8, rimWidth: 0.5 },
  tile: { w: 0.8, h: 1.1, d: 0.5, gap: 0.015, radius: 0.05 },
  wall: { offset: 7.6, perSide: 17, layers: 2 },
  dice: { size: 0.45, trayBottomY: -0.77, glassY: 0.35 },
  anim: {
    // 发牌飞行时长 110ms (配合服务端 dealStep 55ms, 多张牌并行飞行, 视觉上更像真实连续发牌)
    dealFly: 110,
    discard: 460,
    meld: 460,
    rearrange: 200,
    dice: 1700,
    tipOver: 400,
    flyTilePeak: 1.0,
    discardPeakAdd: 3.0,
    flyToFlatPeakAdd: 1.4,
  },
  spacing: {
    handGap: 0.02,
    meldGap: 0.04,
    wallGap: 0.015,
    discardCellGap: 0.12,
    dragThresh: 6,
  },
};

// 出牌回合超时 (客户端倒计时 UI 用): 与 server/scheduler.ts TIMING.turnTimeout 同源 (60s)。
// 权威判定在服务端, 客户端仅作提示, 误差 = 消息网络延迟
export const TURN_TIMEOUT_MS = 60 * 1000;

// 派生常量
const GROUND_Y = CFG.table.feltHeight;
const HALF_W = CFG.tile.w / 2;
const HALF_H = CFG.tile.h / 2;
const HALF_D = CFG.tile.d / 2;
const SPACING = CFG.tile.w + CFG.tile.gap;

// 牌发光色 (setEmissive 用) — 替代散落各处的 0xc88a20/0x6a5a30/0x000000 魔法数字
const EMISSIVE = {
  OFF: 0x000000, // 默认: 不发光
  SELECT: 0x6a5a30, // 选中: 暗金
  HIGHLIGHT: 0xc88a20, // 高亮/赢家: 亮金
};

const LAYER_Y = [GROUND_Y + HALF_D, GROUND_Y + CFG.tile.d + HALF_D];
const STAND_TILE_Y = GROUND_Y + HALF_H;
const HAND_DIST = 9.2; // 手牌中心距桌心 (原 9.6, 前移 0.4 避免与牌墙穿模)
const MELD_DIST = 10.2; // 副露中心距桌心 (贴近桌边, 与手牌拉开距离)
const HAND_HALF_RANGE = 6.0;
const FELT_OUTER_LIMIT = CFG.table.outerSize / 2 - CFG.table.rimWidth - 0.5;
const FELT_INNER_LIMIT = CFG.table.holeSize / 2 + 0.5;
const TILE_SP = CFG.tile.w + 0.02;
const TILE_RISE = CFG.tile.h;
const DRAG_THRESH = 6;

export interface SeatTrack {
  axis: 'x' | 'z';
  constX?: number;
  constZ?: number;
  rotY: number;
}
export interface SeatDiscardZone {
  axis: 'x' | 'z';
  near: number;
  far: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}
const SEAT_TRACK: SeatTrack[] = [
  { axis: 'z', constZ: HAND_DIST, rotY: 0 },
  { axis: 'x', constX: -HAND_DIST, rotY: -Math.PI / 2 },
  { axis: 'z', constZ: -HAND_DIST, rotY: Math.PI },
  { axis: 'x', constX: HAND_DIST, rotY: Math.PI / 2 },
];
// 副露轨道: 比手牌更靠外 (贴近桌边), 与手牌在不同距离避免穿模
const SEAT_MELD_TRACK: SeatTrack[] = [
  { axis: 'z', constZ: MELD_DIST, rotY: 0 },
  { axis: 'x', constX: -MELD_DIST, rotY: -Math.PI / 2 },
  { axis: 'z', constZ: -MELD_DIST, rotY: Math.PI },
  { axis: 'x', constX: MELD_DIST, rotY: Math.PI / 2 },
];
const SEAT_DISCARD_ZONE: SeatDiscardZone[] = [
  { axis: 'z', near: 3.8, far: 7.4, minX: -4, maxX: 4, minZ: 3.8, maxZ: 7.4 },
  { axis: 'x', near: -3.8, far: -7.4, minX: -7.4, maxX: -3.8, minZ: -4, maxZ: 4 },
  { axis: 'z', near: -3.8, far: -7.4, minX: -4, maxX: 4, minZ: -7.4, maxZ: -3.8 },
  { axis: 'x', near: 3.8, far: 7.4, minX: 3.8, maxX: 7.4, minZ: -4, maxZ: 4 },
];
// 相机初始方位角 (deg, setCam 约定): 0°=+x(东) 90°=+z(南) 180°=-x(西) 270°=-z(北)。
// 座位即罗盘方位 (0南 1西 2北 3东): 进游戏时相机摆在自家方位的正后方, 正对牌桌 —
// 我是北 → 一进去视角就在正北方。配套: seatPivot 不再按座位旋转 (scene.ts),
// 桌面方位字/手牌轨道保持世界罗盘朝向。
const SEAT_CAM_AZIMUTH = [90, 180, 270, 0];
const SEAT_LEFT_SIGN = [-1, -1, 1, 1];

function handTrack(seat: number) {
  return SEAT_TRACK[seat];
}
function meldTrack(seat: number) {
  return SEAT_MELD_TRACK[seat];
}
function discardZone(seat: number) {
  return SEAT_DISCARD_ZONE[seat];
}
/** 相机初始方位角 (deg): 座位即罗盘方位, 相机摆自家方位正后方 */
function camAzimuthForSeat(seat: number) {
  return SEAT_CAM_AZIMUTH[seat] ?? 90;
}
function leftSign(seat: number) {
  return SEAT_LEFT_SIGN[seat];
}

// A3: 沿轨道 along 坐标 → 世界 {x, z}
function alongToWorld(seat: number, along: number): { x: number; z: number } {
  const tr = SEAT_TRACK[seat];
  if (tr.axis === 'z') return { x: along, z: tr.constZ ?? 0 };
  return { x: tr.constX ?? 0, z: along };
}

// 弃牌格
function discardCell(seat: number, index: number) {
  const zone = discardZone(seat);
  const colSpacing = CFG.tile.w + 0.12; // 列间距 (牌宽 + 间隙)
  const rowSpacing = CFG.tile.h + 0.15; // 行间距 (牌长 + 间隙, 避免上下层穿模)
  const perRow = 6;
  const col = index % perRow,
    row = Math.floor(index / perRow);
  if (zone.axis === 'z') {
    const x = (col - (perRow - 1) / 2) * colSpacing;
    const z = zone.near + (zone.far > zone.near ? 1 : -1) * (row + 0.5) * rowSpacing;
    return { x, z };
  } else {
    const z = (col - (perRow - 1) / 2) * colSpacing;
    const x = zone.near + (zone.far > zone.near ? 1 : -1) * (row + 0.5) * rowSpacing;
    return { x, z };
  }
}

function seatTotal(seat: number, dealerSeat: number) {
  return seat === dealerSeat ? 14 : 13;
}
function slotAlong(handIdx: number, total: number) {
  return (handIdx - (total - 1) / 2) * TILE_SP;
}

function seatFromRotY(rotY: number) {
  const r = ((rotY % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  if (Math.abs(r - 0) < 0.1) return 0;
  if (Math.abs(r - Math.PI * 1.5) < 0.1) return 1;
  if (Math.abs(r - Math.PI) < 0.1) return 2;
  if (Math.abs(r - Math.PI * 0.5) < 0.1) return 3;
  return 0;
}

interface TileLike {
  type: string;
  value: number | string;
}
function tileLabel(t: TileLike | null | undefined) {
  if (!t) return '';
  if (t.type === 'feng') return String(t.value);
  const suit = ({ wan: '万', tong: '筒', tiao: '条' } as Record<string, string>)[t.type] || '';
  return String(t.value) + suit;
}

export {
  DIR_NAME,
  PHASE,
  MSG,
  tileSortKey,
  MY_SEAT,
  MY_NAME,
  ROOM_CODE,
  SINGLE_MODE,
  CFG,
  GROUND_Y,
  HALF_W,
  HALF_H,
  HALF_D,
  SPACING,
  EMISSIVE,
  LAYER_Y,
  HAND_DIST,
  MELD_DIST,
  STAND_TILE_Y,
  HAND_HALF_RANGE,
  FELT_OUTER_LIMIT,
  FELT_INNER_LIMIT,
  TILE_SP,
  TILE_RISE,
  DRAG_THRESH,
  SEAT_TRACK,
  SEAT_DISCARD_ZONE,
  SEAT_LEFT_SIGN,
  handTrack,
  meldTrack,
  discardZone,
  camAzimuthForSeat,
  leftSign,
  alongToWorld,
  discardCell,
  seatTotal,
  slotAlong,
  seatFromRotY,
  tileLabel,
};

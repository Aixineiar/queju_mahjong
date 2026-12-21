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
// 规范化规则与服务端 normalizeRoomCode (server/room-registry.ts) 一致:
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
const HAND_DIST = 9.1; // 手牌中心距桌心 (原 9.2; 再前移 .1 为平放副露外沿 ≤10.5 让出净空, 与牌墙 7.6 仍无穿模)
const MELD_DIST = 10.2; // 副露轨道基准距桌心 (实际径向落点由 tile-anims flatSlot 按绒布外沿计算)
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
// ---- 弃牌堆叠布局 (2026-12 第二轮) -----------------------------------------
// 旧布局「每行固定 6 张 + 行距 1.25」: 第 3 行中心 6.925、外沿 7.475 已经越过
// 牌墙内沿 7.35; 第 24 张外沿 8.725、第 30 张 9.975、第 40 张 12.475 (已越桌面 11.5)。
//
// 新布局 = 向外扩宽的四行「对角扇区」:
//   · 最内行近边 2.505 (在 FELT_INNER_LIMIT 2.2 之外, 距骰盘铜围 1.9 留 .605);
//   · 最外行远边 7.25 (距牌墙内沿 7.35 留 .10);
//   · 相邻家以 |along| = |radial| 的对角线分界, 每张牌整块落在自家一侧并留
//     .08 余量 — 四家同时满载 42 张 (168 张) 也互不穿模;
//   · 行越靠外越宽: 4 行分别 6/9/12/15 张 (居中), 列距 .81 (牌宽 .8 + .01),
//     行距 1.215 (牌长 1.1 + .115)。总容量 42 张/家, 覆盖 24/30/40+ 的极端。
//
// discardCell 仍是唯一布局源: 出牌 tossDiscard、重连 restoreDiscards、被碰/杠后
// 的游标 (服务端 discards[seat] 被吃即 splice, idx 重新贴合数组下标) 都直接按
// 本表取格, 不另设第二套坐标。索引超过容量 (≥42) 也确定兜底: 叠在末行中央格
// (index 34) 的 9 个循环微偏移上 (x ±.08 / 向内 z .03–.09), 全部仍落在该格
// 的原足迹/安全区内 — 牌局总弃牌 ≤70, 单家理论最大 <42, 这是纯防御路径,
// 绝不重新向外越过牌墙/中央骰盘。
const DISCARD_ROW_COUNTS = [6, 9, 12, 15] as const;
const DISCARD_ROW_START = 3.055; // 首行中心距桌心
const DISCARD_ROW_PITCH = 1.215; // 行心间距 = 牌长 1.1 + .115
const DISCARD_COL_PITCH = 0.81; // 同行列距 = 牌宽 .8 + .01
const DISCARD_CAPACITY = DISCARD_ROW_COUNTS.reduce((a, b) => a + b, 0); // 42
const DISCARD_ROW_CENTERS = DISCARD_ROW_COUNTS.map((_, r) => DISCARD_ROW_START + r * DISCARD_ROW_PITCH);
const DISCARD_ROW_HALF_SPAN = DISCARD_ROW_COUNTS.map((n) => ((n - 1) * DISCARD_COL_PITCH) / 2 + CFG.tile.w / 2);
const DISCARD_INNER_EDGE = DISCARD_ROW_START - CFG.tile.h / 2; // 2.505
const DISCARD_OUTER_EDGE = DISCARD_ROW_CENTERS[DISCARD_ROW_CENTERS.length - 1] + CFG.tile.h / 2; // 7.25
const DISCARD_MAX_ALONG = DISCARD_ROW_HALF_SPAN[DISCARD_ROW_HALF_SPAN.length - 1]; // 6.07
// 牌墙站立牌: 局部 x=.8 (沿墙列距 .815) / z=.5 (径向进深), 内沿 = 7.6 − .25 = 7.35
const DISCARD_WALL_INNER_EDGE = CFG.wall.offset - CFG.tile.d / 2;
const DISCARD_LAYOUT = {
  rowCounts: DISCARD_ROW_COUNTS,
  rowCenters: DISCARD_ROW_CENTERS,
  rowHalfSpan: DISCARD_ROW_HALF_SPAN,
  rowPitch: DISCARD_ROW_PITCH,
  colPitch: DISCARD_COL_PITCH,
  innerEdge: DISCARD_INNER_EDGE,
  outerEdge: DISCARD_OUTER_EDGE,
  maxAlong: DISCARD_MAX_ALONG,
  wallInnerEdge: DISCARD_WALL_INNER_EDGE,
  capacity: DISCARD_CAPACITY,
} as const;
// 每家的包围盒 (只用于边界断言: 实际占位是切角扇区, 相邻家以对角线分界)。
const SEAT_DISCARD_ZONE: SeatDiscardZone[] = [
  {
    axis: 'z',
    near: DISCARD_INNER_EDGE,
    far: DISCARD_OUTER_EDGE,
    minX: -DISCARD_MAX_ALONG,
    maxX: DISCARD_MAX_ALONG,
    minZ: DISCARD_INNER_EDGE,
    maxZ: DISCARD_OUTER_EDGE,
  },
  {
    axis: 'x',
    near: -DISCARD_INNER_EDGE,
    far: -DISCARD_OUTER_EDGE,
    minX: -DISCARD_OUTER_EDGE,
    maxX: -DISCARD_INNER_EDGE,
    minZ: -DISCARD_MAX_ALONG,
    maxZ: DISCARD_MAX_ALONG,
  },
  {
    axis: 'z',
    near: -DISCARD_INNER_EDGE,
    far: -DISCARD_OUTER_EDGE,
    minX: -DISCARD_MAX_ALONG,
    maxX: DISCARD_MAX_ALONG,
    minZ: -DISCARD_OUTER_EDGE,
    maxZ: -DISCARD_INNER_EDGE,
  },
  {
    axis: 'x',
    near: DISCARD_INNER_EDGE,
    far: DISCARD_OUTER_EDGE,
    minX: DISCARD_INNER_EDGE,
    maxX: DISCARD_OUTER_EDGE,
    minZ: -DISCARD_MAX_ALONG,
    maxZ: DISCARD_MAX_ALONG,
  },
];
// 相机初始方位角 (deg, setCam 约定): 0°=+x(东) 90°=+z(南) 180°=-x(西) 270°=-z(北)。
// 座位即罗盘方位 (0南 1西 2北 3东): 进游戏时相机摆在自家方位的正后方, 正对牌桌 —
// 我是北 → 一进去视角就在正北方。配套: seatPivot 不再按座位旋转 (scene.ts),
// 桌面方位字/手牌轨道保持世界罗盘朝向。
const SEAT_CAM_AZIMUTH = [90, 180, 270, 0];
const SEAT_LEFT_SIGN = [-1, -1, 1, 1];
// 2026-12 第三轮：座位本地「屏幕右」方向符号 (0南 +x / 1西 +z / 2北 −x / 3东 −z)。
// 旧 discardCell 对 0/2 用同一个 +x、对 1/3 用同一个 +z → 对座看自己是镜像的（同一张数
// 一半座位朝左歪、另一半朝右歪）。乘上本符号后四座在世界里是严格的 90° 旋转对称：
// 每个座位从自家机位看到的牌河与其它座位完全一致（测试里逐张旋转 90° 相等）。
const SEAT_ALONG_SIGN = [1, 1, -1, -1];
function seatAlongSign(seat: number) {
  return SEAT_ALONG_SIGN[seat] ?? 1;
}

// ---- 副露落位 (2026-12-21 第五轮：恢复第三轮之前的桌角外沿) ----------------
// 用户反馈「碰杠的牌别放锅底，放回原来的桌角」：第三轮 meldShelfCells / MELD_SHELF
// （牌河下一空行带、居中、组间缝 .30）全部退休，不再保留第二套副露坐标。
// 唯一落点回到 tile-anims.ts 的 meldAlong + flatSlot：径向 9.95（外沿 10.5 贴绒布设计界），
// 从各自桌角 corner=10.1 起沿切向排，组内 .84 连续（碰 3 张 / 杠 4 张）。
// 牌河/金线/扇区仍是第三轮实现，未改。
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

// 弃牌格: index 从 0 起按「行内从左到右、再向外一行」的顺序取 (6/9/12/15 张/行)。
// 同一个 index 永远得到同一个格子 (出牌与重连恢复同源); 每张牌平放占
// w=.8 × h=1.1, 这里只返回中心点。
// 2026-12-21 第三轮「四方归序」：**按实际张数精确居中**
// ---------------------------------------------------------------------------
// 旧式以“满行容量中心”定行：未满行从容量槽最左起排 → 行心/左右沿朝左歪 1.2–2.8 单位。
// 前缀稳定的折中（中心开花）仍会让偶数张落在半格偏 .405 上（G1 ≤.05、G2 首张在轴均不过）。
// 现在：第 r 行当前有 k 张 → along = (j − (k−1)/2)·colPitch（j=0…k−1）→ 每行**严格**以本家
// 中轴居中（jitter 0）；n=1 首张恰在轴上；列距恒 .81、行心距恒 1.215。
// 代价：某行张数奇偶变化时该行整排平移半格（.405）。所以**每次弃牌 +1 / 被吃 −1 后要按
// 新 total 重排该家整条河**（board.syncDiscardLayouts，200ms 原地补间；新牌仍走 tossDiscard）。
// 第三个参数 total = 该家操作完成后的弃牌总数；**两参调用默认 total=42 → 满载布局
// （= 旧布局；旧单测 newSpan/容量/扇区断言照旧成立，无需改旧测试）。**
function discardCell(seat: number, index: number, total: number = DISCARD_CAPACITY) {
  const zone = SEAT_DISCARD_ZONE[seat] ?? SEAT_DISCARD_ZONE[0];
  let i = Number.isFinite(index) ? Math.floor(index) : 0;
  if (i < 0) i = 0;
  let along: number;
  let radial: number;
  if (i >= DISCARD_CAPACITY) {
    // 超容量兜底: 在末行中央格 (index 34) 的足迹内做 9 个循环微偏移叠放。
    // x ∈ [-.08,.08], 径向内移 .03/.06/.09 → 最远 z 仍 7.25 (不越墙),
    // 最近 z 6.06 > 第 2 行远沿 6.035 (不碰前一行)。
    const over = i - DISCARD_CAPACITY;
    along = seatAlongSign(seat) * (((over % 3) - 1) * 0.08);
    radial = DISCARD_ROW_CENTERS[DISCARD_ROW_CENTERS.length - 1] - 0.03 * ((Math.floor(over / 3) % 3) + 1);
  } else {
    let row = 0;
    let rowStart = 0;
    while (row < DISCARD_ROW_COUNTS.length - 1 && i - rowStart >= DISCARD_ROW_COUNTS[row]) {
      rowStart += DISCARD_ROW_COUNTS[row];
      row++;
    }
    const rowCap = DISCARD_ROW_COUNTS[row];
    // total 夹在 [i+1, 42]：两参调用=42 → 满载（旧行为）；<42 → 按实际张数，本行张数 k=total−rowStart
    const t = Number.isFinite(total) ? Math.floor(total) : DISCARD_CAPACITY;
    const tt = Math.min(DISCARD_CAPACITY, Math.max(i + 1, t));
    const k = Math.min(rowCap, tt - rowStart);
    const j = i - rowStart;
    along = seatAlongSign(seat) * (j - (k - 1) / 2) * DISCARD_COL_PITCH;
    radial = DISCARD_ROW_CENTERS[row];
  }
  const sign = zone.far > 0 ? 1 : -1;
  // z 轴座位: 切向 x / 径向 z; x 轴座位: 切向 z / 径向 x (与旧映射对称同向)
  if (zone.axis === 'z') return { x: along, z: sign * radial };
  return { x: sign * radial, z: along };
}

/** 某家 k 张弃牌的整条居中布局（world x/z，按 index 0..k−1）。= discardCell(seat,i,k)。 */
function discardCells(seat: number, total: number): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  for (let i = 0; i < total; i++) out.push(discardCell(seat, i, total));
  return out;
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
// 牌张记法走字典 (UI-09): zh 保持 "1万/東"，en 用 1W/1D/1B 与 E/S/W/N/Red/Green/White。
// 每个 T.* 在调用时读取当前 locale, 不在模块加载期做快照。
const TILE_SUIT_KEYS: Record<string, string> = { wan: 'tileWanFmt', tong: 'tileTongFmt', tiao: 'tileTiaoFmt' };
const TILE_FENG_KEYS: Record<string, string> = {
  東: 'tileFengEast',
  南: 'tileFengSouth',
  西: 'tileFengWest',
  北: 'tileFengNorth',
  中: 'tileFengRed',
  發: 'tileFengGreen',
  白: 'tileFengWhite',
};
function tileLabel(t: TileLike | null | undefined) {
  if (!t) return '';
  if (t.type === 'feng') {
    const key = TILE_FENG_KEYS[String(t.value)];
    return key ? T[key] : String(t.value);
  }
  const key = TILE_SUIT_KEYS[t.type];
  if (key) return T[key].replace('{n}', String(t.value));
  return String(t.value);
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
  DISCARD_LAYOUT,
  SEAT_LEFT_SIGN,
  SEAT_ALONG_SIGN,
  seatAlongSign,
  handTrack,
  meldTrack,
  discardZone,
  camAzimuthForSeat,
  leftSign,
  alongToWorld,
  discardCell,
  discardCells,
  seatTotal,
  slotAlong,
  seatFromRotY,
  tileLabel,
};

// ============================================================
// public/src/types.d.ts — 前端模块公共类型声明
// ============================================================
// 此文件为 public/src/*.ts 浏览器模块提供公共类型声明.
// 客户端代码采用渐进式类型策略: 多数模块已带完整类型,
// 个别遗留模块内部仍用宽泛的 any, 此 .d.ts 保证 IDE 智能提示可用.
//
// C6/C7 清理: 原文件包含 17 个 declare module 块 (13 个空块 + 4 个签名过时),
// 实际模块 (board/scene/ui/network/interaction/animation/events 等) 均已迁移为
// 完整 TypeScript, 空块反而把这些模块降级为 any, 过时签名误导 IDE。全部删除,
// 让 TS 直接使用真实模块类型。Animation 接口的 8 个旧字段 (start/duration/from/
// to/fromQuat/toQuat/onDone/arc/spin) 同步删除 — 当前动画系统只用 body/t0/update/dead。
// ------------------------------------------------------------

// === Three.js / cannon-es 简化引用类型 ===
import type * as THREE from 'three';
import type * as CANNON from './physics.ts';

// === 牌实例 (前端含 mesh/body 引用) ===
export interface TileObject {
  id: number;
  type: string;
  value: number | string;
  mesh: THREE.Mesh;
  body: CANNON.Body;
}

// === 副露组 ===
export interface MeldGroup {
  meldIdx: number;
  slot: number;
  objs: TileObject[];
  kind: 'pong' | 'kong' | 'ckong'; // 续杠 (addKong) 服务端广播时用 kind:'kong' + upgrade:true
}

// === 弃牌项 ===
export interface DiscardTile {
  id: number;
  obj: TileObject;
  bySeat: number;
}

// === 动画项 ===
// 当前动画系统使用 update 回调驱动, body 用于 cancelAnimsFor 匹配, t0 用于暂停恢复.
// mesh 由部分动画 (dice-anims) 使用; dead 由 cancelAnimsFor 标记, 主循环统一清理.
export interface Animation {
  body: CANNON.Body;
  mesh?: THREE.Mesh;
  t0?: number; // 启动时间戳, 用于 visibilitychange 暂停恢复
  update?: () => boolean; // 自定义逐帧更新回调 (返回 false 表示动画完成)
  dead?: boolean; // 标记取消 (主循环统一清理)
}

// === 玩家信息 ===
export interface PlayerInfo {
  seat: number;
  name: string;
  dice: number[] | null;
  disconnected: boolean;
  /** 累计计分 (服务器 ROOM_STATE/WIN_BC 同步) */
  score: number;
}

// === UI 元素引用 ===
export interface UIRefs {
  seatText?: HTMLElement;
  playersBox?: HTMLElement;
  playersEl?: HTMLElement;
  statusText?: HTMLElement;
  loaderText?: HTMLElement;
  loader?: HTMLElement;
  turnText?: HTMLElement;
  discardBtn?: HTMLButtonElement;
  claimBar?: HTMLElement;
  claimInfo?: HTMLElement;
  claimBtns?: HTMLElement;
  claimSub?: HTMLElement;
  claimTimer?: any;
  diceCenter?: HTMLElement;
  diceSub?: HTMLElement;
  rollBtn?: HTMLButtonElement;
  dealCenter?: HTMLElement;
  dealBtn?: HTMLButtonElement;
  sortSuitBtn?: HTMLButtonElement;
  autoSortBtn?: HTMLButtonElement;
  speedBtn?: HTMLButtonElement;
  wallCount?: HTMLElement;
  // 弹窗是原生 <dialog>, 需要 showModal()/close()
  winOverlay?: HTMLDialogElement;
  winTitle?: HTMLElement;
  winInfo?: HTMLElement;
  errorOverlay?: HTMLDialogElement;
  toast?: HTMLElement;
  [key: string]: any; // 允许动态属性访问
}

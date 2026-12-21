// ============================================================
// public/src/types.d.ts — 前端模块公共类型声明
// ============================================================
// 此文件为 public/src/*.ts 浏览器模块提供公共类型声明.
// 客户端代码采用渐进式类型策略: 多数模块已带完整类型,
// 个别遗留模块内部仍用宽泛的 any, 此 .d.ts 保证 IDE 智能提示可用.
//
// 本文件不含 declare module 块: 各模块已是完整的 TypeScript, 再声明空模块
// 只会把它们降级为 any, 过时签名还会误导 IDE。让 TS 直接使用真实模块类型。
// ------------------------------------------------------------

// === Three.js / cannon-es 简化引用类型 ===
import type * as THREE from 'three';
import type * as CANNON from './core/physics.ts';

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
// finish 由 tweenBody 系动画提供: 主循环丢弃 dead 动画前调用,
// 吸附到终点并触发 onDone, 保证取消路径的编排逻辑也能继续 (不依赖 setTimeout 兜底).
export interface Animation {
  body: CANNON.Body;
  mesh?: THREE.Mesh;
  t0?: number; // 启动时间戳, 用于 visibilitychange 暂停恢复
  update?: () => boolean; // 自定义逐帧更新回调 (返回 false 表示动画完成)
  dead?: boolean; // 标记取消 (主循环统一清理)
  finish?: () => void; // 取消路径收尾 (吸附终点 + 触发 onDone, 幂等)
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
// main.ts collectUIElements() 一次性收集; handlers 经 networkRefs.ui 读写。
// 工具弹卡 (战况/说明/设置) 与设置开关按钮由 main/ui 直接 getElementById,
// 不在此登记 (避免暴露无人读写的引用)。
export interface UIRefs {
  // 3D 画布挂载点 (initScene)
  app?: HTMLElement;
  // 顶部状态胶囊
  seatText?: HTMLElement;
  statusText?: HTMLElement;
  wallCount?: HTMLElement;
  turnText?: HTMLElement;
  // 玩家浮卡容器 (renderPlayers 写入, onWelcome 加 .on)
  playersBox?: HTMLElement;
  playersEl?: HTMLElement;
  // 投骰子 / 发牌
  diceCenter?: HTMLElement;
  diceSub?: HTMLElement;
  rollBtn?: HTMLButtonElement;
  dealCenter?: HTMLElement;
  dealBtn?: HTMLButtonElement;
  // 出牌
  discardBtn?: HTMLButtonElement;
  // loader
  loader?: HTMLElement;
  loaderText?: HTMLElement;
  // 弹窗是原生 <dialog>, 需要 showModal()/close()
  winOverlay?: HTMLDialogElement;
  winTitle?: HTMLElement;
  winInfo?: HTMLElement;
  errorOverlay?: HTMLDialogElement;
  // 再来一局浮卡 (win.ts)
  restartFloat?: HTMLElement;
  restartFloatBtn?: HTMLButtonElement;
  restartFloatInfo?: HTMLElement;
  // 调试发牌 (main.ts, DBG 门控)
  testDealGroup?: HTMLElement;
  testDealBtn?: HTMLButtonElement;
  testScenarioSelect?: HTMLSelectElement;
}

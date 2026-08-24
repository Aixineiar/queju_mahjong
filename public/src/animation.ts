// ============================================================
// animation.ts — 动画系统对外入口
// ============================================================
// 动画实现按职责拆分在 animation/ 目录:
//   core.ts      tweenBody 通用骨架 + markDirty/cancelAnimsFor/settleBody
//   tile-anims.ts  牌飞行动画 (发牌/弃牌/副露/胡牌亮牌/平放)
//   wall-anims.ts  牌墙重整动画
//   dice-anims.ts  骰子动画
// 此文件统一 re-export, 调用方 import { ... } from './animation.ts' 即可.
export { tweenBody, flyAlongParabola, markDirty, cancelAnimsFor, settleBody, _X_AXIS } from './animation/core.ts';
export {
  animateTo,
  flyTileTo,
  tossDiscard,
  flatSlot,
  layFlatTile,
  tipOverTile,
  flyToFlat,
  meldAlong,
} from './animation/tile-anims.ts';
export { flyToGrid, flyFromGridToWall } from './animation/wall-anims.ts';
export { showDiceResult } from './animation/dice-anims.ts';

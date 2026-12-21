// ============================================================
// scene.ts — 场景门面 (兼容转发层)
// ============================================================
// 视觉重做说明 (2026-09):
//   桌子 — 分层线脚木框 + 绒布压边 + 黄铜包角/骰盘围边 + 车削桌腿 +
//           牙板/罗锅枨, 几何与 CFG 尺寸锚点 (牌墙 7.6 / 手牌 9.1 /
//           副露 10.2 / 骰盘 3.4) 完全一致, 不影响任何玩法布局。
//   环境 — 茶室房间: 墙裙板 + 格栅窗 + 字画卷轴 + 屏风 + 茶几茶具 +
//           盆景 + 灯笼吊灯; 桌面端开启实时阴影 (PCFSoft), 移动端关闭,
//           另用径向渐变假接触阴影落地。
//   材质 — 程序化木纹/绒布附 Sobel 法线图, 绒布用 sheen 布料高光。
//
// 职责拆分: 原单文件 (1523 行) 承担 5 类不相关职责, 现拆为
// scene/ 子目录, 本文件只保留门面 re-export —— 所有调用方
// (main.ts / board.ts / handlers/* / scripts) 的 import 路径不变:
//   scene/shared.ts      通用小工具 (箱体合并器 / 贴片 / 纹理变体 / setCam)
//   scene/table.ts       牌桌几何
//   scene/dice.ts        骰子
//   scene/marks.ts       方位字 + 庄家位标记
//   scene/wall-view.ts   牌墙取牌视图层 (buildWalls / setWallStart / popWallTile*)
//   scene/lights.ts      灯光
//   scene/overhead.ts    俯视虚化
//   scene/environment.ts 茶室环境道具
//   scene/init.ts        initScene 编排
// ------------------------------------------------------------
export { initScene } from './scene/init.ts';
export { buildTable, tableLayout } from './scene/table.ts';
export { setCam } from './scene/shared.ts';
export { buildDice } from './scene/dice.ts';
export { buildSeatMarks, setDealerMark } from './scene/marks.ts';
export {
  buildWalls,
  popWallTile,
  popWallTileJumpDeal,
  popWallTileBack,
  startJumpDeal,
  setWallStart,
} from './scene/wall-view.ts';
export { buildLights } from './scene/lights.ts';
export { buildEnvironment } from './scene/environment.ts';
export { disposeScene } from './scene/dispose-scene.ts';
export { updateOverheadFade } from './scene/overhead.ts';
export { showDiceResult } from './animation/dice-anims.ts';

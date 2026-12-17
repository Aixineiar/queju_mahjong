// ============================================================
// scene/shadow.ts — 阴影贴图按需更新的唯一触发点
// ------------------------------------------------------------
// 桌面端 shadowMap.autoUpdate = false: 场景光照与静态家具不动, 只有牌/骰子/
// 牌墙在动。每帧重算两张阴影贴图 (2048 主光 + 1024 窗光) 会吃掉中端集显
// 15%~30% 的帧预算, 与 60fps 目标冲突。
//
// 代价是必须在"影子会变"的每一类时机手动置 needsUpdate, 漏一处就会看到
// 影子冻结在上一局。触发面收敛在本文件 + 下面列出的四个调用点:
//   1. main.ts 主循环: dirtyBodies 非空 (手牌/弃牌/副露位移)、动画在跑、
//      牌桌重整动画期间 (boardAnimEndTime)、骰子动画期间 (_diceActive)
//   2. board.resetBoard(): 牌桌整体重建 (清空弃牌/手牌/副露)
//   3. scene/wall-view.buildWalls(): 牌墙重建 (136 张合并 mesh 换了几何)
//   4. init.ts: 渲染器初始化后先算一次首帧阴影
// 光照位置变化 (fill/rim 氛围灯缓移) 不需要触发: 它们不投影, 只有静态的
// spot / winWarm 开 castShadow。
// 移动端阴影整体关闭, 本函数是空操作。
// ------------------------------------------------------------
import { sceneRefs } from '../state/scene-refs.ts';
import { IS_MOBILE } from '../constants.ts';

/** 标记阴影贴图需要重算 (下一帧渲染时执行一次阴影 pass) */
export function setShadowDirty(): void {
  if (IS_MOBILE) return;
  const sm = sceneRefs.renderer?.shadowMap;
  if (sm) sm.needsUpdate = true;
}

// ============================================================
// scene/render-clock.ts — PERF-08 按需渲染请求位 (无 Three/无 DOM 依赖)
// ------------------------------------------------------------
// 背景: 主循环 tick 仍每个 rAF 运行 (动画/调度/输入响应/平台 FPS 门禁都依赖它),
// 但 renderer.render 只在需要时执行 (见 main.ts 的 Active/Idle 判定)。
// 这里的强制请求位用于「不由 input/controls/animations/dirtyBodies/shadowMap 覆盖」
// 的可见变化: 例如板件新增/移除、手牌重排、emissive 高亮/取消、庄标移动、resize、
// 页面恢复可见等 —— 调用 requestRender() 后主循环下一帧必定渲染, 不受空闲降帧窗口限制。
// 空闲时仍有低频兜底重绘 (main.ts IDLE_RENDER_INTERVAL_MS), 所以漏标只会多等 <=50ms,
// 不会永久不显示; 但关键可见变化都应显式请求以保持与旧版一致的即时反馈。
// ============================================================
let _pending = false;
let _requests = 0;

/** 渲染决策输入: 强制请求 / 活跃源 / 距上次渲染毫秒 / 空闲间隔 */
export interface RenderDecisionInput {
  forced: boolean;
  active: boolean;
  sinceLastRenderMs: number;
  intervalMs: number;
}
/** 渲染原因: forced=强制请求位, active=活跃全速, idle=空闲低频, skip=本帧不渲染 */
export type RenderReason = 'forced' | 'active' | 'idle' | 'skip';
/**
 * 纯函数: PERF-08 渲染决策 (main.ts tick 唯一调用点, 单测可直接覆盖边界)。
 * 优先级: 强制请求 > 活跃全速 > 空闲节流 (>间隔才渲染) > 跳过。
 */
export function decideRender(i: RenderDecisionInput): RenderReason {
  if (i.forced) return 'forced';
  if (i.active) return 'active';
  if (i.sinceLastRenderMs >= i.intervalMs) return 'idle';
  return 'skip';
}
/** 请求下一帧强制渲染 (幂等; 只置位不直接调用 renderer) */
export function requestRender(): void {
  _pending = true;
  _requests++;
}
/** 主循环消费: 返回本帧是否有新的强制渲染请求, 并清空 */
export function consumeRenderRequest(): boolean {
  if (!_pending) return false;
  _pending = false;
  return true;
}
/** 累计请求次数 (调试/探针用) */
export function renderRequestCount(): number {
  return _requests;
}

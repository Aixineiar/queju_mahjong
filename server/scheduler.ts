// ============================================================
// server/scheduler.ts — 时间调度 (H-01 修复: 从 server.ts 抽出)
// ============================================================
// 职责:
//   1. TIMING 常量集中管理 (替代散落的魔法数字)
//   2. tick() 测试模式时间压缩函数
//   3. TEST_MODE / MANUAL_TEST 模式判断
// ------------------------------------------------------------
export const TIMING = {
  diceAnim: 1700, // 骰子动画时长
  claimWindow: 8000, // 认领窗口超时
  reconnect: 30 * 1000, // 重连窗口
  turnDelay: 2500, // advanceTurn 默认延时 (弃牌抛物线落桌 + 停留观察)
  dealStep: 130, // 发牌每张间隔 130ms (与客户端 dealFly 对齐, 避免牌到手卡帧)
  allDisconnectedReset: 30 * 1000, // 全员断线后强制重置 phase 的超时 (30s, 平衡等待与体验)
};

// 测试模式 (NODE_ENV=test) 下所有 setTimeout 延时压缩, 让一局游戏从 50+ 秒压到几秒,
// 便于 e2e 自动化测试碰/杠/胡场景。
const TEST_MODE = process.env.NODE_ENV === 'test';
// MANUAL_TEST: 手动测试模式 — 启用 TEST_DEAL 但保持真实时间节奏, 方便人工测试碰/杠/胡
const MANUAL_TEST = process.env.MANUAL_TEST === '1' || process.env.MANUAL_TEST === 'true';
// TEST_DEAL 是否可用: TEST_MODE 或 MANUAL_TEST 任一为 true 即可
export const TEST_DEAL_ENABLED = TEST_MODE || MANUAL_TEST;
export { TEST_MODE, MANUAL_TEST };

// 测试模式时间压缩: 普通延时 (<1s) 压到 min(ms, 20ms), 中等延时 (1s-8s) 压到 50ms, 长延时 (>=8s) 压到 500ms
export function tick(fn: () => void, ms: number = 0): NodeJS.Timeout {
  if (!TEST_MODE) return setTimeout(fn, ms);
  // 测试模式: 认领窗口 (TIMING.claimWindow) 及更长超时单独保留 500ms, 其他分级压缩
  if (ms >= TIMING.claimWindow) return setTimeout(fn, 500);
  if (ms >= 1000) return setTimeout(fn, 50);
  return setTimeout(fn, Math.min(ms, 20));
}

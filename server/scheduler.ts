// ============================================================
// server/scheduler.ts — 时间调度
// ============================================================
// 职责:
//   1. TIMING 常量集中管理 (替代散落的魔法数字)
//   2. tick() 测试模式时间压缩函数
//   3. TEST_MODE / MANUAL_TEST 模式判断
// ------------------------------------------------------------
export const TIMING = {
  diceAnim: 1700, // 骰子动画时长
  claimWindow: 8000, // 认领窗口超时
  reconnect: 30 * 1000, // 重连窗口 (大厅断线清座; 游戏中断线满此时长后座位可被顶替)
  // 游戏中断线的兜底清座时长 (5 分钟)。必须设置: 否则断线且丢失 seatToken
  // 的玩家会永久锁死座位; 该值与断线日志宣称的期限一致。
  disconnectSeatTimeout: 5 * 60 * 1000,
  // 发牌与回合节奏从「17.7s 发牌 + 2.5s 停顿」提速到「7.5s 发牌 + 0.95s 停顿」,
  // 配合客户端 1x/2x 动画速度开关, 高速牌局不再拖沓; 值变更已在 client CFG.anim.dealFly 同步
  turnDelay: 950, // advanceTurn 默认延时 (弃牌抛物线落桌 + 短停观察)
  dealStep: 55, // 发牌每张间隔 55ms (原 130ms, 提速 58%)
  allDisconnectedReset: 30 * 1000, // 全员断线后强制重置 phase 的超时 (30s, 平衡等待与体验)
  diceTimeout: 30 * 1000, // 投骰子超时 (超时后服务器自动代投)
  dealTimeout: 30 * 1000, // 庄家点发牌超时 (超时后服务器自动开始发牌)
  turnTimeout: 60 * 1000, // 出牌超时 (超时后服务器自动代打一张)
  roomSweep: 60 * 1000, // 空房间清扫周期 (多房间模式下回收无人房间)
};

// 测试模式判定集中一处并导出纯函数: 模块加载期用它求值默认实例,
// 单测用它注入受控模式 (不依赖进程环境变量), 杜绝「测试结果随调用 shell 的
// NODE_ENV 残留而漂移」的伪失败。
export interface TestFlags {
  TEST_MODE: boolean;
  MANUAL_TEST: boolean;
}

/** 从环境变量求值测试模式开关 (纯函数, 可单测) */
export function computeTestFlags(env: { NODE_ENV?: string; MANUAL_TEST?: string } = process.env): TestFlags {
  return {
    // NODE_ENV=test: e2e 自动化时间压缩
    TEST_MODE: env.NODE_ENV === 'test',
    // MANUAL_TEST=1/true: 启用 TEST_DEAL 但保持真实节奏
    MANUAL_TEST: env.MANUAL_TEST === '1' || env.MANUAL_TEST === 'true',
  };
}

// 测试模式 (NODE_ENV=test) 下所有 setTimeout 延时压缩, 让一局游戏从 50+ 秒压到几秒,
// 便于 e2e 自动化测试碰/杠/胡场景。自动代打/代投超时在测试模式下禁用, 保证时序确定。
const TEST_MODE = computeTestFlags().TEST_MODE;
// MANUAL_TEST: 手动测试模式 — 启用 TEST_DEAL 但保持真实时间节奏, 方便人工测试碰/杠/胡
const MANUAL_TEST = computeTestFlags().MANUAL_TEST;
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

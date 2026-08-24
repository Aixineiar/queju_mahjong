// ============================================================
// server/stats.ts — 跨清座的累计计分持久化 (P2-7 修复)
// ------------------------------------------------------------
// 计分与连庄计数原本挂在 Seat 上, 清座时随之丢失; 现以玩家名为 key
// 缓存到会话级 Map, 清座前 saveStats, 新占座时 loadStats 恢复, 让多局
// 会话的累计计分连续. 该模块为内存态, 仅服务单进程会话.
// ------------------------------------------------------------
export interface PlayerStats {
  score: number;
  consecutiveDealerWins: number;
}

const sessionStats = new Map<string, PlayerStats>();

/** 保存某玩家的累计计分与连庄计数 (清座前调用) */
export function saveStats(name: string, score: number, consecutiveDealerWins: number): void {
  if (!name) return;
  sessionStats.set(name, { score, consecutiveDealerWins });
}

/** 取回某玩家的累计计分与连庄计数 (新占座时调用, 无则返回 undefined) */
export function loadStats(name: string): PlayerStats | undefined {
  if (!name) return undefined;
  return sessionStats.get(name);
}

/** 清空全部会话统计 (全员断线兜底重置 / 测试用) */
export function clearAllStats(): void {
  sessionStats.clear();
}

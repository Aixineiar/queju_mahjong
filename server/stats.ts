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

// 上限保护: 长期运行的进程里每个来过的名字都会留一条记录, 不设上限会无界增长。
// 超过上限时淘汰最久未更新的那条 (Map 迭代顺序 = 插入顺序, 队首即最旧)。
const MAX_STATS_ENTRIES = 64;

/** 保存某玩家的累计计分与连庄计数 (清座前调用) */
export function saveStats(name: string, score: number, consecutiveDealerWins: number): void {
  if (!name) return;
  // 先删再插, 让插入顺序近似反映"最近更新"顺序, 淘汰时更合理
  sessionStats.delete(name);
  sessionStats.set(name, { score, consecutiveDealerWins });
  if (sessionStats.size > MAX_STATS_ENTRIES) {
    const oldest = sessionStats.keys().next();
    if (!oldest.done) sessionStats.delete(oldest.value);
  }
}

/** 取回某玩家的累计计分与连庄计数 (新占座时调用, 无则返回 undefined) */
export function loadStats(name: string): PlayerStats | undefined {
  if (!name) return undefined;
  return sessionStats.get(name);
}

// 注: 以玩家名为 key 意味着同名玩家会共用一份计分。要彻底解决需要稳定的玩家
// 身份 (seatToken 之外的持久 id), 目前 seatToken 每次占座都会重新发放,
// 因此暂维持按名聚合, 由上层保证同房间内不出现重名。

// ============================================================
// server/stats.ts — 跨清座的累计计分持久化
// ------------------------------------------------------------
// 计分与连庄计数若挂在 Seat 上, 清座时会随之丢失。故以稳定玩家身份
// (playerId, 客户端 localStorage 持久 UUID, JOIN 时携带) 为 key 缓存到
// 会话级 Map: 清座前 saveStats, 新占座时 loadStats 恢复, 让多局会话的
// 累计计分连续。该模块为内存态, 仅服务单进程会话。
//
// 兼容: 未携带 playerId 的客户端 (旧版本 / e2e 脚本客户端) 退回按名聚合,
// 行为与历史版本一致。playerId 聚合下改名不丢分 (name 只是展示快照),
// 同名不同人不再共用一份计分。
// ------------------------------------------------------------
export interface PlayerStats {
  /** 最近一次使用的显示名 (仅展示/日志用, 身份以 playerId 为准) */
  name: string;
  score: number;
  consecutiveDealerWins: number;
}

const sessionStats = new Map<string, PlayerStats>();

// 上限保护: 长期运行的进程里每个来过的玩家都会留一条记录, 不设上限会无界增长。
// 超过上限时淘汰最久未更新的那条 (Map 迭代顺序 = 插入顺序, 队首即最旧)。
const MAX_STATS_ENTRIES = 64;

/** 聚合 key: 有稳定 playerId 用之, 否则退回按名聚合 (兼容旧客户端) */
function statsKey(playerId: string | undefined, name: string): string | null {
  if (playerId) return `id:${playerId}`;
  if (name) return `name:${name}`;
  return null;
}

/** 保存某玩家的累计计分与连庄计数 (清座前 / 结算后调用) */
export function saveStats(
  playerId: string | undefined,
  name: string,
  score: number,
  consecutiveDealerWins: number
): void {
  const key = statsKey(playerId, name);
  if (!key) return;
  // 先删再插, 让插入顺序近似反映"最近更新"顺序, 淘汰时更合理
  sessionStats.delete(key);
  sessionStats.set(key, { name, score, consecutiveDealerWins });
  if (sessionStats.size > MAX_STATS_ENTRIES) {
    const oldest = sessionStats.keys().next();
    if (!oldest.done) sessionStats.delete(oldest.value);
  }
}

/** 取回某玩家的累计计分与连庄计数 (新占座时调用, 无则返回 undefined) */
export function loadStats(playerId: string | undefined, name: string): PlayerStats | undefined {
  const key = statsKey(playerId, name);
  if (!key) return undefined;
  return sessionStats.get(key);
}

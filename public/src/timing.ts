// ============================================================
// timing.ts — 客户端限时操作的纯倒计时逻辑 (无 DOM / 无网络)
// ------------------------------------------------------------
// 服务端在 CLAIM_OFFER / SELF_OPTIONS / TURN_CHANGE / PHASE(play) /
// RECONNECT_STATE 下发 remainingMs (相对剩余毫秒)。客户端在收到消息的
// 当下用单调时钟 performance.now() 锚定到期点, 不使用本机墙钟 Date.now()
// 与服务端绝对 deadline 相减, 因此本机时钟偏快/偏慢不影响限时操作。
//
// 兼容回退: 只有调用方没有给出合法 remainingMs 时, 才用旧协议的绝对
// deadline - Date.now() 推算; 两者都没有则视为“无可靠倒计时” (不显示秒数,
// 不自动隐藏/禁用)。
// ============================================================

/** 限时消息里的时间字段 (协议值可以是任意畸形 JSON, 所以用 unknown 校验) */
export interface CountdownInput {
  remainingMs?: unknown;
  /** 旧协议绝对截止时间戳 (ms)。仅在 remainingMs 缺失时回退使用 */
  deadline?: unknown;
}

/** 读取服务端 remainingMs: 仅接受有限 number, 负数钳到 0; 其他值返回 undefined */
export function readRemainingMs(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.max(0, value);
}

/** 依次读取候选字段里第一个合法的 remainingMs */
export function firstRemainingMs(...values: unknown[]): number | undefined {
  for (const v of values) {
    const ms = readRemainingMs(v);
    if (ms !== undefined) return ms;
  }
  return undefined;
}

/** 旧协议绝对 deadline → 剩余毫秒; 非法/0 返回 null。墙钟偏移时结果会失真, 仅作兼容回退 */
export function legacyRemainingMs(deadline: unknown, nowWallMs: number = Date.now()): number | null {
  if (typeof deadline !== 'number' || !Number.isFinite(deadline) || deadline <= 0) return null;
  return Math.max(0, deadline - nowWallMs);
}

/**
 * 计算单调时钟上的到期点 (与 performance.now() 同一时间轴)。
 * 优先级: remainingMs (稳健) > deadline (旧协议回退) > null (无可靠计时)。
 * 注意: remainingMs 为 0 是合法值 (已到期), 必须与“字段缺失”区分。
 */
export function anchorDeadline(
  input: CountdownInput | null | undefined,
  nowMono: number,
  nowWall: number = Date.now()
): number | null {
  if (!input) return null;
  const rem = readRemainingMs(input.remainingMs);
  if (rem !== undefined) return nowMono + rem;
  const legacy = legacyRemainingMs(input.deadline, nowWall);
  if (legacy !== null) return nowMono + legacy;
  return null;
}

/** 到期点 → 剩余毫秒 (<=0 时钳到 0); anchor 为 null 表示无倒计时 */
export function remainingUntil(anchor: number | null, nowMono: number): number | null {
  if (anchor === null) return null;
  return Math.max(0, anchor - nowMono);
}

/** 剩余毫秒 → 向上取整的显示秒数; null 表示无倒计时; 负数/0 显示 0 */
export function displaySeconds(remaining: number | null): number | null {
  if (remaining === null) return null;
  return Math.max(0, Math.ceil(remaining / 1000));
}

/** 剩余毫秒 → 进度条百分比 (满刻度 totalMs, 钳在 0..100) */
export function countdownPercent(remaining: number | null, totalMs: number): number {
  if (remaining === null || !Number.isFinite(totalMs) || totalMs <= 0) return 0;
  return Math.max(0, Math.min(100, (remaining / totalMs) * 100));
}

/** RECONNECT_STATE: 当前出牌 action timer 的权威剩余 (缺失/null = 没有在跑的计时器) */
export function reconnectTurnRemaining(m: { turnRemainingMs?: unknown } | null | undefined): number | undefined {
  return firstRemainingMs(m?.turnRemainingMs);
}

/** RECONNECT_STATE: 自摸选项剩余 (优先 selfOptionsRemainingMs, 再回退 turnRemainingMs) */
export function reconnectSelfOptionsRemaining(
  m: { selfOptionsRemainingMs?: unknown; turnRemainingMs?: unknown } | null | undefined
): number | undefined {
  return firstRemainingMs(m?.selfOptionsRemainingMs, m?.turnRemainingMs);
}

/** RECONNECT_STATE.claimOffer: 认领窗口的权威剩余 */
export function reconnectClaimRemaining(
  claimOffer: { remainingMs?: unknown; deadline?: unknown } | null | undefined
): number | undefined {
  return firstRemainingMs(claimOffer?.remainingMs);
}

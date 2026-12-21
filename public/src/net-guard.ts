// ============================================================
// net-guard.ts — 联机协议载荷纯函数守卫 (Q-10)
// ============================================================
// 把可纯函数化的高风险客户端逻辑从网络/状态模块抽离:
//   - 原始帧解析 (U-01): 非字符串 / 非法 JSON / 非对象都明确返回失败, 不抛异常
//   - 序号分类 (U-06): 重复 / 回退识别为去重, 跳号触发重连
//   - 载荷守卫 (U-03): 数组 / 整数范围 / 座位索引窄化, 非法值有兜底
//   - 断线待发队列 (U-02): 纯数据入队 / 出队, 不触碰 socket
//   - RESTART_PROGRESS 字段兜底 (U-04)
//   - 副露组幂等键 (U-14)
//
// 本文件不依赖 DOM / WebSocket / 任何状态模块, 可在 Node 单测里直接 import,
// 便于人为注入畸形载荷做回归拦截。network.ts / handlers/** 调用这些纯函数,
// 不在调用方重复实现同一套判断。
// ------------------------------------------------------------

/** 序号分类结果:
 *  none      = 协议未带合法 seq, 不做重放检测 (旧协议/单机)
 *  fresh     = 连续序号, 正常派发
 *  gap       = 跳号 (中间丢帧), 应触发重连恢复
 *  duplicate = 与最近一条序号相等, 重复投递, 去重丢弃
 *  stale     = 序号回退 (小于最近序号), 乱序/重发, 去重丢弃
 */
export type SeqVerdict = 'none' | 'fresh' | 'gap' | 'duplicate' | 'stale';

export interface ParsedMessage {
  ok: boolean;
  msg: Record<string, unknown> | null;
  reason: 'non-string' | 'invalid-json' | 'non-object' | null;
}

/** U-01: 解析服务端原始帧。失败返回 reason, 调用方据此走失步恢复, 不静默吞掉。 */
export function parseServerMessage(data: unknown): ParsedMessage {
  if (typeof data !== 'string') {
    return { ok: false, msg: null, reason: 'non-string' };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return { ok: false, msg: null, reason: 'invalid-json' };
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, msg: null, reason: 'non-object' };
  }
  return { ok: true, msg: raw as Record<string, unknown>, reason: null };
}

/** 有限整数守卫: 非整数 / 越界返回 undefined */
export function asInteger(
  value: unknown,
  min = Number.NEGATIVE_INFINITY,
  max = Number.POSITIVE_INFINITY
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) return undefined;
  if (value < min || value > max) return undefined;
  return value;
}

/** 座位索引守卫: 0..3 合法; 否则 undefined */
export function asSeat(value: unknown): number | undefined {
  return asInteger(value, 0, 3);
}

/** 数组守卫: 非数组返回空数组 (调用方据此安全遍历, 不抛 TypeError) */
export function asArray<T = unknown>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/** 合法序号守卫: 有限非负整数 */
export function isValidSeq(value: unknown): value is number {
  return asInteger(value, 0) !== undefined;
}

/**
 * U-06: 按最近一条已见序号分类当前消息序号。
 * lastSeq < 0 表示尚未建立 (重连首条), 任何合法 seq 都算 fresh。
 */
export function classifySeq(lastSeq: number, value: unknown): SeqVerdict {
  if (!isValidSeq(value)) return 'none';
  if (lastSeq < 0) return 'fresh';
  if (value === lastSeq) return 'duplicate';
  if (value < lastSeq) return 'stale';
  if (value === lastSeq + 1) return 'fresh';
  return 'gap';
}

// ============ 断线待发队列 (U-02) ============

export interface PendingSend<T = Record<string, unknown>> {
  /** 待补发消息 (按 seq 顺序) */
  messages: T[];
  /** 队列长度上限: 超出时丢弃最旧一条, 保留最新动作 */
  capacity: number;
  /** 被容量丢弃的消息计数 (供日志/提示) */
  dropped: number;
}

/** 新建待发队列; 默认上限 32 条。 */
export function createPendingSend(capacity = 32): PendingSend {
  return { messages: [], capacity, dropped: 0 };
}

/** 入队: 超容量时淘汰最旧消息并计数; 返回新队列 (纯函数, 不改入参)。 */
export function enqueuePendingSend<T>(queue: PendingSend<T>, msg: T): PendingSend<T> {
  const messages =
    queue.messages.length >= queue.capacity ? [...queue.messages.slice(1), msg] : [...queue.messages, msg];
  return {
    messages,
    capacity: queue.capacity,
    dropped: queue.dropped + (queue.messages.length >= queue.capacity ? 1 : 0),
  };
}

/** 出队: 取出全部积压消息并清空队列; 返回新队列 (纯函数)。 */
export function drainPendingSend<T>(queue: PendingSend<T>): { messages: T[]; queue: PendingSend<T> } {
  return { messages: queue.messages, queue: { ...queue, messages: [] } };
}

// ============ RESTART_PROGRESS 字段兜底 (U-04) ============

export interface RestartProgress {
  /** 已准备座位号 (0..3), 非法项已剔除 */
  ready: number[];
  /** 总人数 (缺省 0, 不编造进度) */
  total: number;
  /** 自己是否在准备列表内 */
  includesMine: boolean;
}

/**
 * 规范化 RESTART_PROGRESS 载荷:
 * ready 缺失/非数组按空席处理; total 非有限数按 0; includes 前判数组;
 * 空值兜底不编造进度, 文案不会出现 undefined / NaN 比较。
 */
export function resolveRestartProgress(m: unknown, mySeat: number): RestartProgress {
  const obj = (m ?? {}) as Record<string, unknown>;
  const ready = asArray<unknown>(obj.ready)
    .map((v) => asSeat(v))
    .filter((v): v is number => v !== undefined);
  const total = asInteger(obj.total, 0, 4);
  return {
    ready,
    total: total ?? 0,
    includesMine: mySeat >= 0 && ready.includes(mySeat),
  };
}

// ============ 副露组幂等键 (U-14) ============

/** 同一座位 + 同一 meldIdx 视为同一副露组; meldIdx 缺失退化为空串键。 */
export function meldGroupKey(seat: number, meldIdx: unknown): string {
  const idx = isValidSeq(meldIdx) ? String(meldIdx) : '';
  return `${seat}:${idx}`;
}

/** 已有组中是否存在同 seat + meldIdx 的副露 (重复投递显式去重)。
 *  groups 为该座位下的副露组数组; 组对象形如 { meldIdx, slot, objs, kind }。 */
export function hasMeldGroup(groups: Array<{ meldIdx?: unknown }>, seat: number, meldIdx: unknown): boolean {
  if (!Array.isArray(groups)) return false;
  const key = meldGroupKey(seat, meldIdx);
  return groups.some((g) => meldGroupKey(seat, g.meldIdx) === key);
}

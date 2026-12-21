// ============================================================
// lib/claim-flow.ts — CLAIM/DISCARD 消息入口的统一守卫与分支选择
// ------------------------------------------------------------
// 背景: server/protocol.ts 与单机引擎 engine.ts 都必须走同一份
// 「phase/gameOver 门禁 → 认领窗口分支 → 自摸操作分支」判定,
// 任何一端各写一份都会漂移 (例如 responses.value 一端记录客户端原值、
// 一端恒写 undefined)。本模块是该判定的唯一实现。
//
// 本模块把「消息级守卫 + 分支选择」收敛为纯函数:
//   输入: core 状态的只读快照 + 客户端消息
//   输出: 动作枚举 (respond / self-win / self-kong / error / ignore)
// 两端各接一段同构的执行代码, 任何校验加固只改这里即可同时生效。
//
// ckong/addKong 的 m.value 必须在这里做形状校验: 缺失时 doKong 的谓词
// 读取 value.type 会抛 TypeError (被连接层兜底捕获, 客户端只看到
// 「服务器内部错误」)。分类阶段即校验并给出明确错误。
// ------------------------------------------------------------
import type { ClaimResponse, SimpleTile } from './game-flow.ts';
import { validateDiscard } from './game-flow.ts';

/** 客户端 CLAIM 消息的宽松视图 (字段可能是任意 junk) */
export interface ClaimMsgView {
  action?: unknown;
  value?: unknown;
}

/** GameCore 状态中与本判定相关的只读快照 */
export interface ClaimCoreView {
  phase: string;
  playPhase: string;
  gameOver: boolean;
  /** 认领窗口开启且该座在可认领名单中 (claim && claim.offers[seat]) */
  claimActiveForSeat: boolean;
  /** 该座被提供的认领动作列表 (无窗口时为空数组) */
  claimOfferActions: string[];
  /** 是否轮到该座出牌 (seat === currentTurn) */
  isMyTurn: boolean;
  /** 碰后必须先出牌, 不允许自摸胡/暗杠/续杠 */
  mustDiscardOnly: boolean;
  /**
   * 本回合是否已就绪 (已摸牌 / 发牌完成 / 碰后待出牌 / 杠后补牌)。
   * advanceTurn 的延时摸牌窗口里 currentTurn 已指向下一家但 turnReady=false,
   * 此时不得自摸/暗杠/续杠。缺省 (undefined) 视为 true, 兼容旧调用方与单测。
   */
  turnReady?: boolean;
  /** 是否存在任意认领窗口 (含该座未被邀请的场景, 如抢杠胡窗口期) */
  claimWindowOpen: boolean;
}

export type ClaimDisposition =
  /** 静默忽略 (与旧版行为一致: 门禁不通过时不回错误) */
  | { kind: 'ignore' }
  /** 写入认领窗口 responses; caller 负责 allAnswered → resolveClaims */
  | { kind: 'respond'; response: ClaimResponse }
  /** 自己回合自摸胡 (caller 负责 canWin 校验与 doWin 调用) */
  | { kind: 'self-win' }
  /** 自己回合暗杠/续杠 (caller 负责 doKong 调用; value 已通过形状校验) */
  | { kind: 'self-kong'; kongKind: 'ckong' | 'addKong'; value: SimpleTile }
  /** 消息非法 (value 形状等), caller 应回 ERROR 给发送者 (code 机器可读) */
  | { kind: 'error'; reason: string; code: string };

/**
 * 机器可读错误码: 客户端按 code 做失步恢复/弹窗分级,
 * 中文 reason 仅作展示。code 登记处即契约处, 两端共用同一份:
 *   kong_value_invalid — 杠操作缺 value / value 非牌形状
 */
export const CLAIM_ERROR_CODES = {
  KONG_VALUE_INVALID: 'kong_value_invalid',
} as const;

/** value 是否形如一张牌 { type: string, value: ... } (形状校验, 不验证牌面合法性) */
function isTileLike(v: unknown): v is SimpleTile {
  return !!v && typeof v === 'object' && typeof (v as Record<string, unknown>).type === 'string';
}

/**
 * 分类一条 CLAIM 消息。纯函数, 无副作用, 两端 (联机协议层/单机引擎) 共用。
 *
 * 分支语义与历史实现保持一致:
 *  A) 认领窗口开启且该座被邀请: pass 或被提供的动作才写入 responses
 *     (ckong/addKong 不属于窗口动作, 落入 else 静默忽略);
 *  B) 自己回合且不在认领窗口、碰后未出牌前: 自摸胡 / 暗杠 / 续杠;
 *  其余一律 ignore (与旧版「门禁不通过即静默」的行为一致)。
 */
export function classifyClaimMsg(view: ClaimCoreView, msg: ClaimMsgView): ClaimDisposition {
  // 门禁: 只在出牌阶段、未结束时受理 (与旧版 handler 顶部守卫一致)
  if (view.phase !== view.playPhase || view.gameOver) return { kind: 'ignore' };
  const action = typeof msg.action === 'string' ? msg.action : '';

  // A) 弃牌认领窗口
  if (view.claimActiveForSeat) {
    if (action === 'pass' || view.claimOfferActions.includes(action)) {
      // 仅 win/kong/pong/pass 进入 responses (ckong/addKong 走 B 分支)
      const claimAction: ClaimResponse['action'] =
        action === 'win' || action === 'kong' || action === 'pong' || action === 'pass' ? action : 'pass';
      // 记录客户端传入的 value: 两端统一为「形状合法才记录」,
      // 避免一端记原值、一端恒写 undefined 的漂移
      const value = isTileLike(msg.value) ? msg.value : undefined;
      return { kind: 'respond', response: { action: claimAction, value } };
    }
    return { kind: 'ignore' };
  }

  // B) 自己回合的自摸操作 (自摸胡 / 暗杠 / 续杠)
  // 碰后必须先出牌 (mustDiscardOnly), 不允许再声明自摸胡/暗杠/续杠;
  // 任意认领窗口开启期间 (含抢杠胡窗口) 同样不受理 (与历史实现 !c.claim 一致)
  // 延时摸牌窗口 (turnReady=false) 也不受理: 此时尚未摸牌, 无自摸/杠的权利。
  if (view.isMyTurn && !view.claimWindowOpen && !view.mustDiscardOnly && view.turnReady !== false) {
    if (action === 'win') return { kind: 'self-win' };
    if (action === 'ckong' || action === 'addKong') {
      // P3-#1: value 形状校验, 缺失/畸形直接回明确错误而不是抛 TypeError
      if (!isTileLike(msg.value)) {
        return { kind: 'error', reason: '杠操作缺少有效的牌值 (value)', code: CLAIM_ERROR_CODES.KONG_VALUE_INVALID };
      }
      return { kind: 'self-kong', kongKind: action, value: msg.value };
    }
  }
  return { kind: 'ignore' };
}

// ============================================================
// DISCARD 消息入口的统一处理
// ------------------------------------------------------------
// validateDiscard (game-flow.ts) 早已是两端共用的纯函数, 但「从权威手牌
// 里按 tileId 取牌」这步仍各写一份。这里补齐最后一块: 校验 + 取牌一步完成,
// caller 拿到 tile 后各自调用 performDiscard (I/O 留在两端)。
// ============================================================

export interface TileWithId extends SimpleTile {
  id?: number;
}

export interface DiscardOutcome<T extends TileWithId = TileWithId> {
  ok: boolean;
  reason?: string;
  /** 机器可读错误码 (与 validateDiscard.code 同契约), 客户端按 code 分级 */
  code?: string;
  tile?: T;
}

/**
 * 校验并从手牌中取出要打出的牌。校验通过时原地修改 hand (splice)。
 * 泛型保留调用方的牌类型 (Tile 的 Suit/TileValue 强类型不被放宽)。
 * 纯逻辑层, 不做广播/计时器等 I/O; 守卫逻辑复用 game-flow.validateDiscard
 * (single source of truth), 本函数只补上「按 id 取牌」这最后一块。
 */
export function takeDiscardTile<T extends TileWithId>(
  hand: T[],
  tileId: unknown,
  currentTurn: number,
  mySeat: number,
  claimActive: boolean,
  turnReady = true
): DiscardOutcome<T> {
  if (typeof tileId !== 'number' || !Number.isFinite(tileId)) {
    return { ok: false, reason: 'tileId 非法', code: 'invalid_tile_id' };
  }
  // 回合归属 / 认领窗口 / 牌归属守卫 (与历史实现同源的 validateDiscard)
  const validation = validateDiscard(hand as SimpleTile[], tileId, currentTurn, mySeat, claimActive, turnReady);
  if (!validation.ok) return { ok: false, reason: validation.reason, code: validation.code };
  const idx = hand.findIndex((t) => t.id === tileId);
  if (idx < 0) return { ok: false, reason: '你没有这张牌', code: 'no_such_tile' };
  return { ok: true, tile: hand.splice(idx, 1)[0] };
}

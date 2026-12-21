// ============================================================
// protocol.d.ts — 消息协议类型声明
// ============================================================
// 这是 protocol.mjs 的 TypeScript 类型声明文件.
// 由于 protocol.mjs 被浏览器直接加载 (不经过 Vite 编译), 暂时无法重命名为 .ts.
// 此 .d.ts 文件让 .ts 消费者 (如 lib/mahjong.ts) 获得类型信息.

/** 阶段 */
export type Phase = 'waiting' | 'dice' | 'deal' | 'play';

/** MSG 常量值 */
export type MsgType =
  | 'join'
  | 'rollDice'
  | 'startDeal'
  | 'testDeal'
  | 'restart'
  | 'discard'
  | 'claim'
  | 'welcome'
  | 'roomState'
  | 'phase'
  | 'diceTurn'
  | 'diceResult'
  | 'deal'
  | 'dealEnd'
  | 'turnChange'
  | 'discardBc'
  | 'drawBc'
  | 'claimOffer'
  | 'selfOptions'
  | 'meldBc'
  | 'winBc'
  | 'error'
  | 'seatFull'
  | 'playerLeft'
  | 'reconnectState'
  | 'restartProgress'
  | 'playerDisconnected'
  | 'playerReconnected'
  | 'diceRollStart';

/** 副露动作 */
export type ClaimAction = 'pong' | 'kong' | 'ckong' | 'addKong' | 'win' | 'pass';

/** 副露种类 (广播) */
export type MeldKindBc = 'pong' | 'kong' | 'ckong';

/** 牌 (协议层简化版, 不含 mesh/body) */
export interface ProtocolTile {
  id: number;
  type: string;
  value: number | string;
}

/** 非牌主看到的暗牌占位: 只有背面标记, 不携带可反推牌面的 id/type/value */
export interface BackTile {
  isBack: true;
}

/** 时间字段 (剩余毫秒): CLAIM_OFFER / SELF_OPTIONS / TURN_CHANGE / PHASE(play) / RECONNECT_STATE */
export interface RemainingTimeFields {
  /** 发送时刻权威剩余毫秒; 旧 deadline 绝对时间戳仍保留 */
  remainingMs?: number;
  turnRemainingMs?: number | null;
  selfOptionsRemainingMs?: number | null;
}

/** 通用消息信封 */
export interface Message {
  type: MsgType;
  [key: string]: unknown;
}

export const DIR_NAME: string[];
export const DICE_ORDER: number[];
export const PHASE: {
  WAITING: 'waiting';
  DICE: 'dice';
  DEAL: 'deal';
  PLAY: 'play';
};
export const MSG: Record<string, MsgType>;

export function tileSortKey(t: { type: string; value: number | string }): number;

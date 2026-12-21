// ============================================================
// claim-text.ts — 认领/自摸提示的纯文案构建 (无 DOM / 无网络)
// ------------------------------------------------------------
// 与按钮构建 (claim-buttons.ts) 分开: 文案函数只做字符串拼接, 因此可以在
// Node 单测里直接导入 (claim-buttons 依赖 network/ui, 会拖进浏览器模块)。
// callers 仍可从 claim-buttons 导入 (那边 re-export, 签名不变)。
// ============================================================
import { tileLabel } from '../constants.ts';
import { T, dirLabel } from '../i18n/index.ts';

export interface TileLike {
  type: string;
  value: number | string;
}

export interface TenpaiHintLike {
  discard: TileLike | null;
  waits: TileLike[];
}

export interface SelfOptionsLike {
  canWin?: boolean;
  ckong?: TileLike[];
  addKong?: TileLike[];
  tenpaiHints?: TenpaiHintLike[] | null;
}

/**
 * NEW-001 (客户端防御): 碰后重连 mustDiscardOnly=true 时不得显示自摸/杠按钮。
 * 服务端核心 buildReconnectState 已过滤 selfOptions; 此处在旧服务端/缺省过滤时兜底,
 * 保留听牌提示 (非可执行项), 只剥离可被服务器 ignore 的 canWin/ckong/addKong。
 */
export function filterReconnectSelfOptions(so: SelfOptionsLike, mustDiscardOnly: boolean): SelfOptionsLike {
  if (!mustDiscardOnly) return so;
  return { ...so, canWin: false, ckong: [], addKong: [] };
}

// 带占位符的文案填充: '打{discard}听{waits}' + { discard: '三万', waits: '四万' }
// 集中在一处, 之后多语言只需替换字典里的模板串。
function fmt(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

/** 听牌提示副标题 (SELF_OPTIONS.tenpaiHints → "打X听Y、Z / …"), 无提示返回 null */
export function tenpaiHintsSubtitle(tenpaiHints: TenpaiHintLike[] | null | undefined): string | null {
  if (!tenpaiHints || !tenpaiHints.length) return null;
  // 最多展示 3 组, 其余用省略号收尾 —— 条幅宽度有限, 全量输出会挤爆行动坞
  const parts = tenpaiHints.slice(0, 3).map((h) => {
    const waits = h.waits.map(tileLabel).join(T.tileListSep);
    return h.discard
      ? fmt(T.tenpaiDiscardHint, { discard: tileLabel(h.discard), waits })
      : fmt(T.tenpaiListenHint, { waits });
  });
  return parts.join(' / ') + (tenpaiHints.length > 3 ? ' …' : '');
}

/** 弃牌认领窗口副标题 */
export function claimOfferSubtitle(fromSeat: number, tile: TileLike): string {
  return fmt(T.claimOfferSubtitle, { seat: dirLabel(fromSeat), tile: tileLabel(tile) });
}

// ------------------------------------------------------------------
// 第三轮 · 决策令牌的动作语义 (纯数据, 供 ui.ts 写 data-action 与单测)
// ------------------------------------------------------------------
/** 视觉动作族: 胡 / 明杠 / 暗杠 / 续杠 / 碰 / 过 / 未识别(中性) */
export type ClaimActionKind = 'win' | 'kong' | 'ckong' | 'addkong' | 'pong' | 'pass' | 'plain';

const CLAIM_ACTION_BY_CLS: Record<string, ClaimActionKind> = {
  win: 'win',
  kong: 'kong',
  ckong: 'ckong',
  addkong: 'addkong',
  pong: 'pong',
  pass: 'pass',
};

/**
 * 由按钮 cls (优先) 或本地化文案推出动作族。
 * 正常路径 buildClaim*Buttons 都带 cls; 文案兜底只为旧调用方 (只给 label) 也有一致的视觉语言。
 */
export function claimActionKey(cls?: string | null, label?: string | null): ClaimActionKind {
  if (cls && CLAIM_ACTION_BY_CLS[cls]) return CLAIM_ACTION_BY_CLS[cls];
  const s = String(label ?? '').trim();
  if (!s) return 'plain';
  if (/^(自摸胡|点炮胡|胡|Self-draw Win|Win)$/i.test(s)) return 'win';
  if (/^(暗杠|Concealed Kong)/i.test(s)) return 'ckong';
  if (/^(续杠|Added Kong)/i.test(s)) return 'addkong';
  if (/^(杠|Kong)$/i.test(s)) return 'kong';
  if (/^(碰|Pung)$/i.test(s)) return 'pong';
  if (/^(过|继续|Pass|Continue)$/i.test(s)) return 'pass';
  return 'plain';
}

/**
 * 视觉“长标签”判定: CJK 字宽 1, 拉丁/数字 0.56, 空白 0.3; 权重 > 2.4 视为长标签。
 * 手机端 4 个长标签若排 4 列会挤成细条 → 改 2×2; 短标签 (胡/杠/碰/过/继续) 仍 4 列/整行。
 */
export function isLongClaimLabel(label: string): boolean {
  let w = 0;
  for (const ch of Array.from(String(label ?? ''))) {
    const cp = ch.codePointAt(0) ?? 0;
    if (/\s/.test(ch)) w += 0.3;
    else if (cp > 0x2e7f) w += 1;
    else w += 0.56;
  }
  return w > 2.4;
}

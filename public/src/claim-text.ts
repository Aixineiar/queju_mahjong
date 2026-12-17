// ============================================================
// claim-text.ts — 认领/自摸提示的纯文案构建 (无 DOM / 无网络)
// ------------------------------------------------------------
// 与按钮构建 (claim-buttons.ts) 分开: 文案函数只做字符串拼接, 因此可以在
// Node 单测里直接导入 (claim-buttons 依赖 network/ui, 会拖进浏览器模块)。
// callers 仍可从 claim-buttons 导入 (那边 re-export, 签名不变)。
// ============================================================
import { DIR_NAME, tileLabel } from './constants.ts';
import { T } from './i18n/index.ts';

export interface TileLike {
  type: string;
  value: number | string;
}

export interface TenpaiHintLike {
  discard: TileLike | null;
  waits: TileLike[];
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
    const waits = h.waits.map(tileLabel).join('、');
    return h.discard
      ? fmt(T.tenpaiDiscardHint, { discard: tileLabel(h.discard), waits })
      : fmt(T.tenpaiListenHint, { waits });
  });
  return parts.join(' / ') + (tenpaiHints.length > 3 ? ' …' : '');
}

/** 弃牌认领窗口副标题 */
export function claimOfferSubtitle(fromSeat: number, tile: TileLike): string {
  return fmt(T.claimOfferSubtitle, { seat: DIR_NAME[fromSeat], tile: tileLabel(tile) });
}

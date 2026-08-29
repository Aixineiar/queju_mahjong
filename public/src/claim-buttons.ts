// ============================================================
// claim-buttons.ts — 认领/自摸操作按钮构建 (共享)
// ============================================================
// 弃牌认领窗口 (CLAIM_OFFER) 与自摸选项 (SELF_OPTIONS) 在实时消息与
// 重连恢复两条路径上都需要构建同一组按钮, 统一在此实现。
import { MSG, DIR_NAME, tileLabel } from './constants.ts';
import { send } from './network.ts';
import { hideClaimBar } from './ui.ts';
import { ZH } from './i18n/zh.ts';

export interface ClaimButtonSpec {
  label: string;
  cls?: string;
  onClick: () => void;
}

interface TileLike {
  type: string;
  value: number | string;
}

// 带占位符的文案填充: '打{discard}听{waits}' + { discard: '三万', waits: '四万' }
// 集中在一处, 之后多语言只需替换字典里的模板串。
function fmt(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

/** 弃牌认领窗口按钮 (胡 > 杠 > 碰 > 过) */
export function buildClaimOfferButtons(options: string[]): ClaimButtonSpec[] {
  const btns: ClaimButtonSpec[] = [];
  if (options.includes('win')) {
    btns.push({ label: ZH.claimWin, cls: 'win', onClick: () => send({ type: MSG.CLAIM, action: 'win' }) });
  }
  if (options.includes('kong')) {
    btns.push({ label: ZH.claimKong, onClick: () => send({ type: MSG.CLAIM, action: 'kong' }) });
  }
  if (options.includes('pong')) {
    btns.push({ label: ZH.claimPong, onClick: () => send({ type: MSG.CLAIM, action: 'pong' }) });
  }
  btns.push({ label: ZH.claimPass, cls: 'pass', onClick: () => send({ type: MSG.CLAIM, action: 'pass' }) });
  return btns;
}

/** 自摸选项按钮 (自摸胡 / 暗杠 / 续杠 / 过) */
export function buildSelfOptionButtons(so: {
  canWin?: boolean;
  ckong?: TileLike[];
  addKong?: TileLike[];
}): ClaimButtonSpec[] {
  const btns: ClaimButtonSpec[] = [];
  if (so.canWin) {
    btns.push({ label: ZH.claimSelfWin, cls: 'win', onClick: () => send({ type: MSG.CLAIM, action: 'win' }) });
  }
  for (const t of so.ckong || []) {
    btns.push({
      label: ZH.claimCkong + tileLabel(t),
      onClick: () => send({ type: MSG.CLAIM, action: 'ckong', value: { type: t.type, value: t.value } }),
    });
  }
  for (const t of so.addKong || []) {
    btns.push({
      label: ZH.claimAddKong + tileLabel(t),
      onClick: () => send({ type: MSG.CLAIM, action: 'addKong', value: { type: t.type, value: t.value } }),
    });
  }
  if (btns.length) {
    btns.push({ label: ZH.claimPass, cls: 'pass', onClick: () => hideClaimBar() });
  }
  return btns;
}

/** 听牌提示副标题 (SELF_OPTIONS.tenpaiHints → "打X听Y、Z / …"), 无提示返回 null */
export function tenpaiHintsSubtitle(
  tenpaiHints: { discard: TileLike | null; waits: TileLike[] }[] | null | undefined
): string | null {
  if (!tenpaiHints || !tenpaiHints.length) return null;
  const parts = tenpaiHints.slice(0, 3).map((h) => {
    const waits = h.waits.map(tileLabel).join('、');
    return h.discard
      ? fmt(ZH.tenpaiDiscardHint, { discard: tileLabel(h.discard), waits })
      : fmt(ZH.tenpaiListenHint, { waits });
  });
  return parts.join(' / ') + (tenpaiHints.length > 3 ? ' …' : '');
}

/** 弃牌认领窗口副标题 */
export function claimOfferSubtitle(fromSeat: number, tile: TileLike): string {
  return fmt(ZH.claimOfferSubtitle, { seat: DIR_NAME[fromSeat], tile: tileLabel(tile) });
}

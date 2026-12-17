// ============================================================
// claim-buttons.ts — 认领/自摸操作按钮构建 (共享)
// ============================================================
// 弃牌认领窗口 (CLAIM_OFFER) 与自摸选项 (SELF_OPTIONS) 在实时消息与
// 重连恢复两条路径上都需要构建同一组按钮, 统一在此实现。
import { MSG, tileLabel } from './constants.ts';
import { send } from './network.ts';
import { hideClaimBar } from './ui.ts';
import { T } from './i18n/index.ts';
import { tenpaiHintsSubtitle, claimOfferSubtitle, type TileLike } from './claim-text.ts';

// 纯文案函数在 claim-text.ts (可在 Node 单测里导入); 这里 re-export 保持旧入口
export { tenpaiHintsSubtitle, claimOfferSubtitle };

export interface ClaimButtonSpec {
  label: string;
  cls?: string;
  onClick: () => void;
}

/** 弃牌认领窗口按钮 (胡 > 杠 > 碰 > 过) */
export function buildClaimOfferButtons(options: string[]): ClaimButtonSpec[] {
  const btns: ClaimButtonSpec[] = [];
  if (options.includes('win')) {
    btns.push({ label: T.claimWin, cls: 'win', onClick: () => send({ type: MSG.CLAIM, action: 'win' }) });
  }
  if (options.includes('kong')) {
    btns.push({ label: T.claimKong, onClick: () => send({ type: MSG.CLAIM, action: 'kong' }) });
  }
  if (options.includes('pong')) {
    btns.push({ label: T.claimPong, onClick: () => send({ type: MSG.CLAIM, action: 'pong' }) });
  }
  btns.push({ label: T.claimPass, cls: 'pass', onClick: () => send({ type: MSG.CLAIM, action: 'pass' }) });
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
    btns.push({ label: T.claimSelfWin, cls: 'win', onClick: () => send({ type: MSG.CLAIM, action: 'win' }) });
  }
  for (const t of so.ckong || []) {
    btns.push({
      label: T.claimCkong + tileLabel(t),
      onClick: () => send({ type: MSG.CLAIM, action: 'ckong', value: { type: t.type, value: t.value } }),
    });
  }
  for (const t of so.addKong || []) {
    btns.push({
      label: T.claimAddKong + tileLabel(t),
      onClick: () => send({ type: MSG.CLAIM, action: 'addKong', value: { type: t.type, value: t.value } }),
    });
  }
  if (btns.length) {
    btns.push({ label: T.claimPass, cls: 'pass', onClick: () => hideClaimBar() });
  }
  return btns;
}

// ============================================================
// visible-stats.ts — 记牌器 (只基于可见信息)
// ------------------------------------------------------------
// 统计口径 (公开信息 + 自己的牌):
//   自己手牌 + 全部弃牌 + 全部副露 (含自己与他家)。
// 绝不读取 handState.oppHands 的牌面 (对家手牌在客户端只有牌背 id), 也不读
// LocalEngine 内部的 core.hands —— 单机模式下那份数据包含三家暗手, 读了就是作弊。
// 面板由右上工具簇打开, 与底部认领卡/出牌行动坞不重叠。
// ------------------------------------------------------------
import { handState } from '../state/hand-state.ts';
import { tileLabel } from '../constants.ts';
import { T, fmtFill } from '../i18n/index.ts';

interface TileLike {
  type: string;
  value: number | string;
}

export interface VisibleStats {
  /** key = `${type}|${value}` → 已见张数 */
  seen: Record<string, number>;
  totalSeen: number;
}

/** 汇总场上可见牌 (自己手牌 + 全部弃牌 + 全部副露) */
export function collectVisibleStats(): VisibleStats {
  const seen: Record<string, number> = {};
  const add = (t: TileLike | null | undefined) => {
    if (!t || !t.type || t.type === 'back') return;
    const key = `${t.type}|${t.value}`;
    seen[key] = (seen[key] || 0) + 1;
  };
  for (const o of handState.myHand) add(o as unknown as TileLike);
  for (const d of handState.discardTiles) add(d.obj as unknown as TileLike);
  // 副露是公开信息: 四家的副露都算可见
  for (const seat of [0, 1, 2, 3]) {
    for (const g of handState.meldGroups[seat] || []) {
      for (const o of g.objs) add(o as unknown as TileLike);
    }
  }
  let totalSeen = 0;
  for (const k of Object.keys(seen)) totalSeen += seen[k];
  return { seen, totalSeen };
}

const SUIT_ROWS: Array<{ type: string; labelKey: string; values: Array<number | string> }> = [
  { type: 'wan', labelKey: 'suitWan', values: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
  { type: 'tong', labelKey: 'suitTong', values: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
  { type: 'tiao', labelKey: 'suitTiao', values: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
  { type: 'feng', labelKey: 'suitFeng', values: ['東', '南', '西', '北', '中', '發', '白'] },
];

/** 渲染记牌器到容器 (每次打开/可见牌变化时调用; 节点量很小, 直接重建) */
export function renderVisibleStats(container: HTMLElement | null): void {
  if (!container) return;
  const { seen, totalSeen } = collectVisibleStats();
  container.textContent = '';

  const hint = document.createElement('p');
  hint.className = 'stats-hint';
  hint.textContent = T.statsHint;
  container.appendChild(hint);

  for (const row of SUIT_ROWS) {
    const line = document.createElement('div');
    line.className = 'stats-row';
    const label = document.createElement('span');
    label.className = 'stats-suit';
    label.textContent = T[row.labelKey];
    line.appendChild(label);
    for (const v of row.values) {
      const key = `${row.type}|${v}`;
      const used = seen[key] || 0;
      const remain = Math.max(0, 4 - used);
      const cell = document.createElement('span');
      cell.className = 'stats-cell' + (remain === 0 ? ' gone' : '') + (used > 0 ? ' used' : '');
      const name = document.createElement('span');
      name.className = 'stats-tile';
      name.textContent = tileLabel({ type: row.type, value: v } as never);
      const num = document.createElement('span');
      num.className = 'stats-num';
      num.textContent = String(remain);
      cell.append(name, num);
      cell.setAttribute('aria-label', fmtFill(T.statsCellFmt, { tile: name.textContent || '', seen: used, remain }));
      line.appendChild(cell);
    }
    container.appendChild(line);
  }

  const total = document.createElement('p');
  total.className = 'stats-total';
  total.textContent = fmtFill(T.statsTotalFmt, { seen: totalSeen });
  container.appendChild(total);
}

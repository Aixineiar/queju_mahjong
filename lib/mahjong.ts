// ============================================================
// 雀局 · 麻将规则算法 (纯函数, 可单元测试)
// ============================================================

// === 类型定义 ===

/** 数子花色 */
export type NumericSuit = 'wan' | 'tong' | 'tiao';
/** 字牌花色 */
export type FengSuit = 'feng';
/** 全部花色 */
export type Suit = NumericSuit | FengSuit;

/** 字牌取值 (东南西北中发白) */
export type FengValue = '東' | '南' | '西' | '北' | '中' | '發' | '白';
/** 数子取值 (1-9) */
export type NumericValue = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
/** 牌的取值 (数子或字牌) */
export type TileValue = NumericValue | FengValue;

/** 一张牌 */
export interface Tile {
  /** 服务器分配的唯一 id; 内部算法 (如听牌试摸) 可省略 */
  id?: number;
  type: Suit;
  value: TileValue;
}

/** 副露种类 */
export type MeldKind = 'pong' | 'kong' | 'ckong' | 'addKong';

/** 一组副露 */
export interface Meld {
  kind: MeldKind;
  tiles: Tile[];
  fromSeat: number;
  meldIdx?: number;
}

/** 听牌提示项 */
export interface WaitTile {
  type: Suit;
  value: TileValue;
}

/** 番型明细 */
export interface ScoreBreakdown {
  name: string;
  fan: number;
  reason: string;
}

/** 番数计算结果 */
export interface ScoreResult {
  fan: number;
  breakdown: ScoreBreakdown[];
}

/** 番数计算入参 */
export interface CalcScoreArgs {
  concealed: Tile[];
  melds?: Meld[];
  winTile?: Tile;
  selfDraw?: boolean;
  isDealer?: boolean;
  lacksOneSuitBonus?: boolean;
  /** 杠后补牌自摸 (杠上开花) */
  isAfterKong?: boolean;
  /** 自摸牌墙最后一张 (海底捞月) */
  isLastTile?: boolean;
  /** 他人续杠时抢杠和牌 (抢杠胡) */
  isRobKong?: boolean;
}

/** 简化牌 (用于 makeTiles / 试摸) */
export type SimpleTile = { type: Suit; value: TileValue };

// === 算法实现 ===

/** 牌的唯一 key (用于 countMap) */
export function tileKey(t: { type: Suit; value: TileValue }): string {
  return t.type + '|' + t.value;
}

/** 数量统计表: tiles -> { key: count } */
export function countMap(tiles: { type: Suit; value: TileValue }[]): Record<string, number> {
  const m: Record<string, number> = {};
  for (const t of tiles) m[tileKey(t)] = (m[tileKey(t)] || 0) + 1;
  return m;
}

/**
 * 判断暗牌能否拆成 need 个面子 (顺子或刻子). counts 会被原地修改 (递归内会恢复).
 * sortedKeys 是 counts 的全部 key 按字典序预排序 (feng < tiao < tong < wan,
 * 同花色内数字升序), 传参避免每层递归重复排序。
 */
function canMeldsSorted(sortedKeys: string[], counts: Record<string, number>, need: number): boolean {
  if (need === 0) return Object.values(counts).every((c) => c === 0);
  // 找第一张还有剩的牌 (按 key 排序保证确定性); 它必然属于某个面子:
  // 要么是刻子, 要么是以它开头的顺子 (比它小的同花色牌都已为 0), 两种都尝试即可。
  let key: string | null = null;
  for (const k of sortedKeys) {
    if (counts[k] > 0) {
      key = k;
      break;
    }
  }
  if (key === null) return false;
  const [type, vStr] = key.split('|');
  const v: number | string = isNaN(+vStr) ? vStr : +vStr;
  // 尝试刻子
  if (counts[key] >= 3) {
    counts[key] -= 3;
    if (canMeldsSorted(sortedKeys, counts, need - 1)) {
      counts[key] += 3;
      return true;
    }
    counts[key] += 3;
  }
  // 尝试顺子 (仅数字牌 wan/tong/tiao)
  if (type === 'wan' || type === 'tong' || type === 'tiao') {
    const k2 = type + '|' + ((v as number) + 1),
      k3 = type + '|' + ((v as number) + 2);
    if (counts[k2] > 0 && counts[k3] > 0) {
      counts[key]--;
      counts[k2]--;
      counts[k3]--;
      if (canMeldsSorted(sortedKeys, counts, need - 1)) {
        counts[key]++;
        counts[k2]++;
        counts[k3]++;
        return true;
      }
      counts[key]++;
      counts[k2]++;
      counts[k3]++;
    }
  }
  return false;
}

/** canMelds 的公开入口 (自行排序 key)。生产代码全走 canWin 内部的 canMeldsSorted;
 *  此公开包装仅作为测试入口保留 (test/mahjong.test.ts 直接驱动它)。 */
export function canMelds(counts: Record<string, number>, need: number): boolean {
  return canMeldsSorted(Object.keys(counts).sort(), counts, need);
}

/** 和牌判定: concealed=暗手牌(含刚到的那张), meldCount=已副露组数 */
export function canWin(concealed: Tile[], meldCount: number): boolean {
  const total = concealed.length;
  const needSets = 4 - meldCount;
  if (total !== needSets * 3 + 2) return false;
  const counts = countMap(concealed);
  // 七对(仅无副露 14 张)
  if (meldCount === 0 && total === 14) {
    if (Object.values(counts).every((c) => c === 2 || c === 4)) return true;
  }
  const sortedKeys = Object.keys(counts).sort();
  // 标准型: 枚举将对
  for (const key of sortedKeys) {
    if (counts[key] >= 2) {
      counts[key] -= 2;
      const ok = canMeldsSorted(sortedKeys, counts, needSets);
      counts[key] += 2;
      if (ok) return true;
    }
  }
  return false;
}

/** 测试辅助: 用 [type, value] 对快速构造牌组 */
export function makeTiles(pairs: [Suit, TileValue][], startId = 0): Tile[] {
  let id = startId;
  return pairs.map(([type, value]) => ({ id: id++, type, value }));
}

// ============================================================
// 雀局特有规则 — 缺一门花色
// ============================================================
const NUMERIC_SUITS: NumericSuit[] = ['wan', 'tong', 'tiao'];

/** 计算牌组中出现的数子花色集合 (不含字牌) */
function numericSuitsPresent(tiles: { type: Suit; value: TileValue }[]): Set<NumericSuit> {
  const present = new Set<NumericSuit>();
  for (const t of tiles) {
    if (NUMERIC_SUITS.includes(t.type as NumericSuit)) present.add(t.type as NumericSuit);
  }
  return present;
}

/** 检查牌组是否"缺一门": 三色数子中至少缺一种 */
export function lacksOneSuit(
  tiles: { type: Suit; value: TileValue }[],
  meldsTiles: { type: Suit; value: TileValue }[] = []
): boolean {
  const all = tiles.concat(meldsTiles);
  const presentSuits = numericSuitsPresent(all);
  return presentSuits.size <= 2;
}

/** 返回缺的门花色 (若不缺一门返回 null) */
export function missingSuit(
  tiles: { type: Suit; value: TileValue }[],
  meldsTiles: { type: Suit; value: TileValue }[] = []
): NumericSuit | null {
  const all = tiles.concat(meldsTiles);
  const presentSuits = numericSuitsPresent(all);
  const missing = NUMERIC_SUITS.filter((s) => !presentSuits.has(s));
  return missing.length >= 1 ? missing[0] : null;
}

// ============================================================
// 听牌提示 (Tenpai)
// ============================================================
/**
 * @param concealed 暗手牌 (13 张, 等摸第14张或点炮)
 * @param meldCount 已副露组数 (0-3)
 * @param allTileCounts 可被和的牌 (默认每种 4 张)
 * @returns 听牌列表 [{type, value}, ...]
 */
export function tenpai(
  concealed: Tile[],
  meldCount: number,
  allTileCounts: Record<string, number> | null = null
): WaitTile[] {
  const needSets = 4 - meldCount;
  if (concealed.length !== needSets * 3 + 1) return [];

  // 浅拷贝入参, 避免污染调用方的 allTileCounts
  const available = { ...(allTileCounts || defaultTileCounts()) };
  const ownCounts = countMap(concealed);
  for (const k of Object.keys(ownCounts)) {
    // R-03: 显式传入的剩余张数 (含 0 绝张) 必须保留; 不能用 `|| 4` 把 0 回退成 4,
    // 否则场上 4 张全现的牌会被误判为仍可和。
    const base = k in available ? available[k] : 4;
    available[k] = Math.max(0, base - ownCounts[k]);
  }

  const waits: WaitTile[] = [];
  for (const type of ['wan', 'tong', 'tiao'] as NumericSuit[]) {
    for (let v = 1; v <= 9; v++) {
      const key = type + '|' + v;
      if ((available[key] || 0) <= 0) continue;
      const trial = concealed.concat([{ type, value: v as NumericValue }]);
      if (canWin(trial, meldCount)) {
        waits.push({ type, value: v as NumericValue });
      }
    }
  }
  for (const ch of ['東', '南', '西', '北', '中', '發', '白'] as FengValue[]) {
    const key = 'feng|' + ch;
    if ((available[key] || 0) <= 0) continue;
    const trial = concealed.concat([{ type: 'feng', value: ch }]);
    if (canWin(trial, meldCount)) {
      waits.push({ type: 'feng', value: ch });
    }
  }
  return waits;
}

function defaultTileCounts(): Record<string, number> {
  const c: Record<string, number> = {};
  for (const t of ['wan', 'tong', 'tiao']) for (let v = 1; v <= 9; v++) c[t + '|' + v] = 4;
  for (const ch of ['東', '南', '西', '北', '中', '發', '白']) c['feng|' + ch] = 4;
  return c;
}

// ============================================================
// 牌型拆分枚举 (番数判定用)
// ============================================================

/** 一个面子 (顺子或刻子) */
interface SplitSet {
  kind: 'sequence' | 'triplet';
  /** 面子最小牌的 key (顺子为起始牌, 刻子为该牌本身) */
  key: string;
  /** 顺子起始数字 (刻子为 null) */
  start: number | null;
  suit: string;
}

/** 一次完整拆分: 1 对将 + needSets 个面子 */
interface HandSplit {
  pairKey: string;
  sets: SplitSet[];
}

/**
 * 枚举 counts 剩余牌拆成 need 个面子的所有方案, 每种方案通过 emit 回调输出。
 * counts 会被原地修改 (递归内恢复)。
 */
function collectSets(
  sortedKeys: string[],
  counts: Record<string, number>,
  need: number,
  acc: SplitSet[],
  emit: (sets: SplitSet[]) => void
): void {
  if (need === 0) {
    emit(acc.slice());
    return;
  }
  let key: string | null = null;
  for (const k of sortedKeys) {
    if (counts[k] > 0) {
      key = k;
      break;
    }
  }
  if (key === null) return;
  const [type, vStr] = key.split('|');
  const v = +vStr;
  if (counts[key] >= 3) {
    counts[key] -= 3;
    acc.push({ kind: 'triplet', key, start: null, suit: type });
    collectSets(sortedKeys, counts, need - 1, acc, emit);
    acc.pop();
    counts[key] += 3;
  }
  if (type !== 'feng' && v <= 7) {
    const k2 = type + '|' + (v + 1);
    const k3 = type + '|' + (v + 2);
    if ((counts[k2] || 0) > 0 && (counts[k3] || 0) > 0) {
      counts[key]--;
      counts[k2]--;
      counts[k3]--;
      acc.push({ kind: 'sequence', key, start: v, suit: type });
      collectSets(sortedKeys, counts, need - 1, acc, emit);
      acc.pop();
      counts[key]++;
      counts[k2]++;
      counts[k3]++;
    }
  }
}

/** 枚举 14 张暗牌 (needSets*3+2) 拆成 needSets 面子 + 1 对将的全部方案 */
function enumerateSplits(tiles: Tile[], needSets: number): HandSplit[] {
  if (tiles.length !== needSets * 3 + 2) return [];
  const counts = countMap(tiles);
  const sortedKeys = Object.keys(counts).sort();
  const splits: HandSplit[] = [];
  for (const pairKey of sortedKeys) {
    if (counts[pairKey] < 2) continue;
    counts[pairKey] -= 2;
    collectSets(sortedKeys, counts, needSets, [], (sets) => splits.push({ pairKey, sets }));
    counts[pairKey] += 2;
  }
  return splits;
}

// ============================================================
// 番数计算 (Scoring)
// ============================================================
/**
 * 番型判定基于真实的牌型拆分枚举 (enumerateSplits):
 * 边张/坎张/单钓将看胡牌张在某个合法拆分中的用途,
 * 三色三同顺/一气通贯/三暗刻等看某个合法拆分中是否真的出现对应面子,
 * 避免"手里恰好有这几张牌"式的误判。
 *
 * @param args 见 CalcScoreArgs
 * @returns 见 ScoreResult
 */
export function calcScore(args: CalcScoreArgs): ScoreResult {
  const {
    concealed: rawConcealed,
    melds = [],
    winTile,
    selfDraw = false,
    isDealer = false,
    lacksOneSuitBonus = true,
    isAfterKong = false,
    isLastTile = false,
    isRobKong = false,
  } = args;
  // 点炮/抢杠胡场景: winTile 不在 hands[seat] 中, 需补入 concealed
  // 自摸场景: winTile=null, concealed 保持原样 (drawForSeat 已 push 摸到的牌)
  const concealed = winTile ? rawConcealed.concat([winTile]) : rawConcealed;
  const breakdown: ScoreBreakdown[] = [];
  let fan = 0;
  const allMeldTiles = melds.flatMap((m) => m.tiles || []);
  const allTiles = concealed.concat(allMeldTiles);
  const meldCount = melds.length;
  const needSets = 4 - meldCount;
  const cm = countMap(concealed);
  const isSevenPairs =
    meldCount === 0 &&
    concealed.length === 14 &&
    // 与 canWin 的七对判定保持一致, 允许四张同牌作两对
    Object.values(cm).every((c) => c === 2 || c === 4);

  // 拆分枚举 (七对型无面子拆分, 跳过)
  const splits = isSevenPairs ? [] : enumerateSplits(concealed, needSets);

  // 1. 自摸 (1 番)
  if (selfDraw) {
    fan += 1;
    breakdown.push({ name: '自摸', fan: 1, reason: '自己摸到胡牌' });
  }

  // 2. 七对 (2 番) — 优先判定, 七对不再算平和/碰碰胡, 但仍可叠加断幺/缺一门/清一色
  if (isSevenPairs) {
    fan += 2;
    breakdown.push({ name: '七对', fan: 2, reason: '7 对子, 无副露' });
  } else {
    // 3. 平和 (1 番): 存在"全顺子 + 非字牌对将"的拆分, 且无副露
    if (
      meldCount === 0 &&
      splits.some((s) => !s.pairKey.startsWith('feng|') && s.sets.every((x) => x.kind === 'sequence'))
    ) {
      fan += 1;
      breakdown.push({ name: '平和', fan: 1, reason: '4 顺子 + 1 对(非字牌), 无副露' });
    }

    // 4. 碰碰胡 (2 番): 存在"全刻子"拆分 (副露只能是碰/杠类, 不含顺子)
    if (meldCount === 0 || melds.every((m) => ['pong', 'kong', 'ckong', 'addKong'].includes(m.kind))) {
      if (splits.some((s) => s.sets.every((x) => x.kind === 'triplet'))) {
        fan += 2;
        breakdown.push({ name: '碰碰胡', fan: 2, reason: '4 刻子 + 1 对, 无顺子' });
      }
    }
  }

  // 5. 断幺 (1 番): 无 1/9/字牌
  // R-07 互斥口径: 七对不计断幺 (对子型手牌不按"面子顺子"口径判断幺; 依据见
  // 复盘报告 RECHECK 七对条目: 国标七对可与清一色叠加, 但不与断幺/无字/缺一门/
  // 混一色/五门齐叠加)。
  const hasHonor = allTiles.some((t) => t.type === 'feng');
  const hasTerminalOrHonor = hasHonor || allTiles.some((t) => t.type !== 'feng' && (t.value === 1 || t.value === 9));
  if (!isSevenPairs && !hasTerminalOrHonor) {
    fan += 1;
    breakdown.push({ name: '断幺', fan: 1, reason: '无 1/9/字牌' });
  }

  // 6. 缺一门 (1 番, 雀局特有); 字一色不再叠加缺一门
  // R-07: 七对不计缺一门 (花色主题已由清一色/字一色覆盖, 避免重复计番)。
  const presentSuitsForQue = numericSuitsPresent(allTiles);
  const isZiYiSe = presentSuitsForQue.size === 0 && hasHonor;
  if (lacksOneSuitBonus && !isZiYiSe && !isSevenPairs && lacksOneSuit(concealed, allMeldTiles)) {
    fan += 1;
    const missing = missingSuit(concealed, allMeldTiles);
    breakdown.push({
      name: '缺一门',
      fan: 1,
      reason: `雀局特有: 三色数子缺${missing ? { wan: '万', tong: '筒', tiao: '条' }[missing] : '一种'}`,
    });
  }

  // 7. 清一色 (4 番) / 混一色 (3 番) / 字一色 (4 番)
  // R-07: 清一色、字一色可与七对叠加; 混一色不计七对 (对子型不按"数子+字"混合面子计)。
  const presentSuits = numericSuitsPresent(allTiles);
  if (presentSuits.size === 1 && !hasHonor) {
    fan += 4;
    const suitName = { wan: '万', tong: '筒', tiao: '条' }[Array.from(presentSuits)[0]];
    breakdown.push({ name: '清一色', fan: 4, reason: `全${suitName}, 无字牌` });
  } else if (presentSuits.size === 1 && hasHonor && !isSevenPairs) {
    fan += 3;
    breakdown.push({ name: '混一色', fan: 3, reason: `一种数子 + 字牌` });
  } else if (presentSuits.size === 0 && hasHonor) {
    fan += 4;
    breakdown.push({ name: '字一色', fan: 4, reason: '全字牌' });
  }

  // 8. 庄家加成 (1 番)
  if (isDealer) {
    fan += 1;
    breakdown.push({ name: '庄家', fan: 1, reason: '庄家胡牌加成' });
  }

  // === 国标常见番型扩展 ===
  // 基于《中国麻将竞赛规则》(国标) 常见番型, 简化为 1-4 番。
  // 门前清的国标定义是「没有吃、碰、明杠」—— 暗杠不破门前清。
  // meldCount 只数副露组数, 暗杠 (ckong) 也计入, 因此这里必须显式排除:
  // 只有「零副露」或「副露全部为暗杠」才算门清状态。
  const isConcealedState = meldCount === 0 || melds.every((m) => m.kind === 'ckong');

  // 9. 门前清 (1 番): 门清状态且点炮胡 (国标: 门前清指门清状态下的点和)
  if (isConcealedState && !selfDraw && !isSevenPairs) {
    fan += 1;
    breakdown.push({ name: '门前清', fan: 1, reason: '门清 (暗杠不破门清)' });
  }

  // 10. 无字 (1 番): 无字牌且有 1/9 (与断幺互斥, 断幺时不叠加)
  // R-07: 七对不计无字。
  if (!isSevenPairs && !hasHonor && hasTerminalOrHonor) {
    fan += 1;
    breakdown.push({ name: '无字', fan: 1, reason: '无字牌' });
  }

  // === 和牌方式加番 ===
  if (isRobKong) {
    fan += 1;
    breakdown.push({ name: '抢杠胡', fan: 1, reason: '他人续杠时抢杠和牌' });
  }
  if (isAfterKong && selfDraw) {
    fan += 1;
    breakdown.push({ name: '杠上开花', fan: 1, reason: '杠后补牌自摸' });
  }
  if (isLastTile && selfDraw) {
    fan += 1;
    breakdown.push({ name: '海底捞月', fan: 1, reason: '自摸牌墙最后一张' });
  }

  // === 听牌型番 (基于拆分; 胡牌张在合法拆分中的用途) ===
  // 三者互斥, 优先级: 单钓将 > 坎张 > 边张 (复合听牌取最高)
  if (winTile && !isSevenPairs && splits.length > 0) {
    const wk = tileKey(winTile);
    let pairWait = false;
    let middleWait = false;
    let edgeWait = false;
    if (winTile.type !== 'feng') {
      const wv = winTile.value as number;
      for (const s of splits) {
        if (s.pairKey === wk) {
          pairWait = true;
          continue;
        }
        for (const st of s.sets) {
          if (st.kind !== 'sequence' || st.suit !== winTile.type) continue;
          if (st.start === wv - 1) middleWait = true;
          if ((st.start === 1 && wv === 3) || (st.start === 7 && wv === 7)) edgeWait = true;
        }
      }
    } else {
      pairWait = splits.some((s) => s.pairKey === wk);
    }
    if (pairWait) {
      fan += 1;
      breakdown.push({ name: '单钓将', fan: 1, reason: '单钓' });
    } else if (middleWait) {
      fan += 1;
      breakdown.push({ name: '坎张', fan: 1, reason: `坎${winTile.value}` });
    } else if (edgeWait) {
      fan += 1;
      breakdown.push({ name: '边张', fan: 1, reason: `边${winTile.value}` });
    }
  }

  // 15. 三色三同顺 (2 番): 某个拆分中万/筒/条各有一组同数起始的顺子
  if (!isSevenPairs) {
    const hasSanSe = splits.some((s) => {
      const starts: Record<number, Set<string>> = {};
      for (const st of s.sets) {
        if (st.kind !== 'sequence' || st.start === null) continue;
        (starts[st.start] ||= new Set<string>()).add(st.suit);
      }
      return Object.values(starts).some((set) => set.size >= 3);
    });
    if (hasSanSe) {
      fan += 2;
      breakdown.push({ name: '三色三同顺', fan: 2, reason: '三色同数顺子' });
    }
  }

  // 16. 一气通贯 (2 番): 某个拆分中同花色存在起始为 1/4/7 的三组顺子
  if (!isSevenPairs) {
    const hasYiQi = splits.some((s) => {
      for (const suit of ['wan', 'tong', 'tiao'] as NumericSuit[]) {
        const starts = new Set<number>();
        for (const st of s.sets) {
          if (st.kind === 'sequence' && st.suit === suit && st.start !== null) starts.add(st.start);
        }
        if (starts.has(1) && starts.has(4) && starts.has(7)) return true;
      }
      return false;
    });
    if (hasYiQi) {
      fan += 2;
      breakdown.push({ name: '一气通贯', fan: 2, reason: '同色 123+456+789' });
    }
  }

  // 17/24. 三暗刻 (2 番) / 双暗刻 (1 番): 拆分中暗刻的最大组数
  // 暗杠 (ckong) 同样是暗刻 (国标口径), 与暗手刻子合并计数
  // 点炮/抢杠胡时 winTile 是补入 concealed 的"明牌": 由它补成的刻子属于明刻,
  // 不得计入暗刻 (RULE-02)。只统计其 key 在原暗手 rawConcealed 中已有 >=3 张的刻子。
  if (!isSevenPairs && splits.length > 0) {
    const isDiscardWin = !!winTile && !selfDraw;
    const rawCounts = countMap(rawConcealed);
    let maxTriplets = 0;
    for (const s of splits) {
      let n = 0;
      for (const st of s.sets) {
        if (st.kind !== 'triplet') continue;
        if (!isDiscardWin || (rawCounts[st.key] ?? 0) >= 3) n++;
      }
      if (n > maxTriplets) maxTriplets = n;
    }
    maxTriplets += melds.filter((m) => m.kind === 'ckong').length;
    // R-05: 补四暗刻档位。国标口径: 四暗刻 6 番, 三暗刻 2 番, 双暗刻 1 番;
    // 4 组暗刻不再同时计三暗刻 (档位互斥, 取最高档)。
    if (maxTriplets >= 4) {
      fan += 6;
      breakdown.push({ name: '四暗刻', fan: 6, reason: `${maxTriplets} 组暗刻` });
    } else if (maxTriplets === 3) {
      fan += 2;
      breakdown.push({ name: '三暗刻', fan: 2, reason: `${maxTriplets} 组暗刻` });
    } else if (maxTriplets === 2) {
      fan += 1;
      breakdown.push({ name: '双暗刻', fan: 1, reason: '2 组暗刻' });
    }
  }

  // 18. 三色三节高 (2 番): 某个拆分中万/筒/条各有一组同数刻子
  if (!isSevenPairs) {
    const hasSanSeJie = splits.some((s) => {
      const byV: Record<number, Set<string>> = {};
      for (const st of s.sets) {
        if (st.kind !== 'triplet' || st.suit === 'feng') continue;
        const v = parseInt(st.key.split('|')[1], 10);
        (byV[v] ||= new Set<string>()).add(st.suit);
      }
      return Object.values(byV).some((set) => set.size >= 3);
    });
    if (hasSanSeJie) {
      fan += 2;
      breakdown.push({ name: '三色三节高', fan: 2, reason: '三色同数刻子' });
    }
  }

  // 19. 全求人 (2 番): 四组明副露 (碰/明杠, 不含暗杠) + 点炮单钓
  // 暗杠不破门清, 若把暗杠算进全求人会与门前清同时成立 (RULE-05)。
  if (meldCount === 4 && winTile && !selfDraw && melds.every((m) => m.kind !== 'ckong')) {
    fan += 2;
    breakdown.push({ name: '全求人', fan: 2, reason: '4 明副露 + 点炮单钓' });
  }

  // 20. 不求人 (1 番): 门前清 + 自摸 (门清状态且自摸, 暗杠不破门清)
  if (isConcealedState && selfDraw && !isSevenPairs) {
    fan += 1;
    breakdown.push({ name: '不求人', fan: 1, reason: '门清自摸' });
  }

  // 25. 五门齐 (3 番): 万/筒/条/风牌/箭牌五种全有
  if (!isSevenPairs) {
    const hasWan = concealed.some((t) => t.type === 'wan');
    const hasTong = concealed.some((t) => t.type === 'tong');
    const hasTiao = concealed.some((t) => t.type === 'tiao');
    const hasFeng = concealed.some((t) => t.type === 'feng' && ['東', '南', '西', '北'].includes(t.value as string));
    const hasJian = concealed.some((t) => t.type === 'feng' && ['中', '發', '白'].includes(t.value as string));
    const meldTiles = allMeldTiles;
    const hasWanM = meldTiles.some((t) => t.type === 'wan');
    const hasTongM = meldTiles.some((t) => t.type === 'tong');
    const hasTiaoM = meldTiles.some((t) => t.type === 'tiao');
    const hasFengM = meldTiles.some((t) => t.type === 'feng' && ['東', '南', '西', '北'].includes(t.value as string));
    const hasJianM = meldTiles.some((t) => t.type === 'feng' && ['中', '發', '白'].includes(t.value as string));
    if (
      (hasWan || hasWanM) &&
      (hasTong || hasTongM) &&
      (hasTiao || hasTiaoM) &&
      (hasFeng || hasFengM) &&
      (hasJian || hasJianM)
    ) {
      fan += 3;
      breakdown.push({ name: '五门齐', fan: 3, reason: '万筒条风箭齐全' });
    }
  }

  return { fan, breakdown };
}

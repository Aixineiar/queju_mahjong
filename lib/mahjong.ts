// ============================================================
// 雀局 · 麻将规则算法 (纯函数, 可单元测试) — TypeScript 版
// ============================================================
// 从 .mjs 迁移到 .ts, 加完整类型定义
// ------------------------------------------------------------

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
  slot?: number;
  objs?: unknown[];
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
}

/** 面子种类 (内部拆分用) */
export type SetKind = 'sequence' | 'triplet';

/** 拆分结果 (内部番数判定用) */
export interface SplitResult {
  sets: { kind: SetKind; tiles: Tile[] }[];
  pair: { type: Suit; value: TileValue };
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

/** 判断暗牌能否拆成 need 个面子 (顺子或刻子). counts 会被原地修改 (递归内会恢复). */
export function canMelds(counts: Record<string, number>, need: number): boolean {
  if (need === 0) return Object.values(counts).every((c) => c === 0);
  // 找第一张还有剩的牌(按稳定 key 排序保证确定性)
  const keys = Object.keys(counts)
    .filter((k) => counts[k] > 0)
    .sort();
  if (keys.length === 0) return false;
  const key = keys[0];
  const [type, vStr] = key.split('|');
  const v: number | string = isNaN(+vStr) ? vStr : +vStr;
  // 尝试刻子
  if (counts[key] >= 3) {
    counts[key] -= 3;
    if (canMelds(counts, need - 1)) {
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
      if (canMelds(counts, need - 1)) {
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
  // 标准型: 枚举将对
  for (const key of Object.keys(counts)) {
    if (counts[key] >= 2) {
      counts[key] -= 2;
      const ok = canMelds({ ...counts }, needSets);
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
// P2-4: 雀局特有规则 — 缺一门花色
// ============================================================
const NUMERIC_SUITS: NumericSuit[] = ['wan', 'tong', 'tiao'];

/** 计算手牌中出现的数子花色集合 (不含字牌) */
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

  // : 浅拷贝入参, 避免污染调用方的 allTileCounts
  const available = { ...(allTileCounts || defaultTileCounts()) };
  const ownCounts = countMap(concealed);
  for (const k of Object.keys(ownCounts)) {
    available[k] = (available[k] || 4) - ownCounts[k];
  }

  const waits: WaitTile[] = [];
  const tried = new Set<string>();
  for (const type of ['wan', 'tong', 'tiao'] as NumericSuit[]) {
    for (let v = 1; v <= 9; v++) {
      const key = type + '|' + v;
      if (tried.has(key)) continue;
      tried.add(key);
      if ((available[key] || 0) <= 0) continue;
      const trial = concealed.concat([{ type, value: v as NumericValue }]);
      if (canWin(trial, meldCount)) {
        waits.push({ type, value: v as NumericValue });
      }
    }
  }
  for (const ch of ['東', '南', '西', '北', '中', '發', '白'] as FengValue[]) {
    const key = 'feng|' + ch;
    if (tried.has(key)) continue;
    tried.add(key);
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
// 番数计算 (Scoring)
// ============================================================
/**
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
  } = args;
  // 点炮/抢杠胡场景: winTile 不在 hands[seat] 中, 需补入 concealed
  // 自摸场景: winTile=null, concealed 保持原样 (drawForSeat 已 push 摸到的牌)
  const concealed = winTile ? rawConcealed.concat([winTile]) : rawConcealed;
  const breakdown: ScoreBreakdown[] = [];
  let fan = 0;
  const allMeldTiles = melds.flatMap((m) => m.tiles || []);
  const allTiles = concealed.concat(allMeldTiles);
  const meldCount = melds.length;
  const isSevenPairs =
    meldCount === 0 &&
    concealed.length === 14 &&
    // 与 canWin 的七对判定保持一致, 允许四张同牌作两对
    Object.values(countMap(concealed)).every((c) => c === 2 || c === 4) &&
    Object.values(countMap(concealed)).reduce((s, c) => s + Math.floor(c / 2), 0) === 7;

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
    // 3. 平和 (1 番) — 用 hasAllSequencesSplit 检查是否存在全顺子拆分
    // (trySplit 只返回首个拆分, 可能漏判可同时拆成全顺子/混合的手牌)
    if (meldCount === 0 && concealed.length === 14) {
      if (hasAllSequencesSplit(concealed, 4 - meldCount)) {
        fan += 1;
        breakdown.push({ name: '平和', fan: 1, reason: '4 顺子 + 1 对(非字牌), 无副露' });
      }
    }

    // 4. 碰碰胡 (2 番) — 用 hasAllTripletsSplit 检查是否存在全刻子拆分
    // : melds.every 检查加上 'addKong', 避免续杠后误判
    if (meldCount === 0 || melds.every((m) => ['pong', 'kong', 'ckong', 'addKong'].includes(m.kind))) {
      if (hasAllTripletsSplit(concealed, 4 - meldCount)) {
        fan += 2;
        breakdown.push({ name: '碰碰胡', fan: 2, reason: '4 刻子 + 1 对, 无顺子' });
      }
    }
  }

  // 5. 断幺 (1 番): 无 1/9/字牌
  const hasTerminalOrHonor = allTiles.some((t) => {
    if (t.type === 'feng') return true;
    return t.value === 1 || t.value === 9;
  });
  if (!hasTerminalOrHonor) {
    fan += 1;
    breakdown.push({ name: '断幺', fan: 1, reason: '无 1/9/字牌' });
  }

  // 6. 缺一门 (1 番, 雀局特有)
  // : 字一色 (presentSuits.size===0 && hasHonor) 不再叠加缺一门
  const presentSuitsForQue = numericSuitsPresent(allTiles);
  const isZiYiSe = presentSuitsForQue.size === 0 && allTiles.some((t) => t.type === 'feng');
  if (lacksOneSuitBonus && !isZiYiSe && lacksOneSuit(concealed, allMeldTiles)) {
    fan += 1;
    const missing = missingSuit(concealed, allMeldTiles);
    breakdown.push({
      name: '缺一门',
      fan: 1,
      reason: `雀局特有: 三色数子缺${missing ? { wan: '万', tong: '筒', tiao: '条' }[missing] : '一种'}`,
    });
  }

  // 7. 清一色 (2 番): 全部一种花色 (含字牌则算混一色)
  const presentSuits = numericSuitsPresent(allTiles);
  let hasHonor = false;
  for (const t of allTiles) {
    if (t.type === 'feng') hasHonor = true;
  }
  if (presentSuits.size === 1 && !hasHonor) {
    fan += 4;
    const suitName = { wan: '万', tong: '筒', tiao: '条' }[Array.from(presentSuits)[0]];
    breakdown.push({ name: '清一色', fan: 4, reason: `全${suitName}, 无字牌` });
  } else if (presentSuits.size === 1 && hasHonor) {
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

  // === L-05 修复: 国标常见番型扩展 (20+ 种) ===
  // 以下番型基于《中国麻将竞赛规则》(国标) 常见番型, 简化为 1-4 番
  // 注: 国标完整 81 番型过于复杂, 这里实现最常见 20 种

  // 9. 门前清 (1 番): 无副露且非点炮胡
  if (meldCount === 0 && !selfDraw && !isSevenPairs) {
    // 门前清要求无副露, 点炮胡也算门前清 (只要没副露)
    fan += 1;
    breakdown.push({ name: '门前清', fan: 1, reason: '无副露' });
  }

  // 10. 无字 (1 番): 无字牌 (与断幺不同: 断幺还要求无 1/9)
  if (!hasHonor) {
    // 断幺已检查无 1/9/字, 这里仅检查无字 (可能与断幺重复, 但国标独立计算)
    // 注: 若已有断幺, 不再叠加无字 (避免重复)
    if (hasTerminalOrHonor) {
      // 有 1/9 但无字 → 无字番
      fan += 1;
      breakdown.push({ name: '无字', fan: 1, reason: '无字牌' });
    }
    // 若已断幺 (无 1/9/字), 不再叠加无字
  }

  // 11. 边张 (1 番): 胡牌张是 12→3 或 89→7 的边张 (仅顺子两端)
  if (winTile && !isSevenPairs && winTile.type !== 'feng') {
    const wv = winTile.value as number;
    if (wv === 3 || wv === 7) {
      // 检查是否为边张: 3 万需要 12 万, 7 万需要 89 万
      const suit = winTile.type;
      if (wv === 3) {
        const k1 = `${suit}|1`, k2 = `${suit}|2`;
        if ((countMap(concealed)[k1] || 0) > 0 && (countMap(concealed)[k2] || 0) > 0) {
          fan += 1;
          breakdown.push({ name: '边张', fan: 1, reason: `边${wv}` });
        }
      } else {
        const k8 = `${suit}|8`, k9 = `${suit}|9`;
        if ((countMap(concealed)[k8] || 0) > 0 && (countMap(concealed)[k9] || 0) > 0) {
          fan += 1;
          breakdown.push({ name: '边张', fan: 1, reason: `边${wv}` });
        }
      }
    }
  }

  // 12. 坎张 (1 番): 胡牌张是顺子的中间张 (如 13→2, 46→5, 79→8)
  if (winTile && !isSevenPairs && winTile.type !== 'feng') {
    const wv = winTile.value as number;
    if (wv >= 2 && wv <= 8) {
      const suit = winTile.type;
      const kPrev = `${suit}|${wv - 1}`, kNext = `${suit}|${wv + 1}`;
      if ((countMap(concealed)[kPrev] || 0) > 0 && (countMap(concealed)[kNext] || 0) > 0) {
        // 坎张与边张互斥 (边张已在上面检查, 这里用 else 逻辑)
        // 简化: 若不是边张 (wv != 3 && wv != 7), 才算坎张
        if (wv !== 3 && wv !== 7) {
          fan += 1;
          breakdown.push({ name: '坎张', fan: 1, reason: `坎${wv}` });
        }
      }
    }
  }

  // 13. 单钓将 (1 番): 胡牌张是对子中的单张 (听单钓)
  // 注: calcScore 入参 concealed 是不含 winTile 的暗手牌, winTile 在内部被 concat 进去
  // 所以检查 rawConcealed (不含 winTile) 中 winTile 的数量: 若为 1 则是单钓
  if (winTile && !isSevenPairs) {
    const wk = tileKey(winTile);
    if ((countMap(rawConcealed)[wk] || 0) === 1) {
      // 检查是否为单钓 (手里只剩这一张等对)
      // 简化: 若 winTile 在 rawConcealed 中只有 1 张 (加上 winTile 后变 2 张), 则是单钓
      fan += 1;
      breakdown.push({ name: '单钓将', fan: 1, reason: '单钓' });
    }
  }

  // 14. 自摸加番 — 已在 #1 处理 (自摸 1 番)

  // 15. 三色三同顺 (2 番): 万/筒/条各有一组同数顺子 (如 123万 123筒 123条)
  if (!isSevenPairs && meldCount === 0) {
    const sequences = _findAllSequences(concealed);
    if (sequences.length >= 3) {
      // 检查是否有 3 个不同花色的同数顺子
      const byStart: Record<number, Set<string>> = {};
      for (const seq of sequences) {
        const start = seq[0];
        if (!byStart[start]) byStart[start] = new Set();
        byStart[start].add(seq[1]);  // seq[1] 是花色
      }
      for (const start of Object.keys(byStart)) {
        if (byStart[+start].size >= 3) {
          fan += 2;
          breakdown.push({ name: '三色三同顺', fan: 2, reason: `三色同${start}` });
          break;
        }
      }
    }
  }

  // 16. 一气通贯 (2 番): 同一花色 123+456+789
  if (!isSevenPairs && meldCount === 0) {
    for (const suit of ['wan', 'tong', 'tiao'] as NumericSuit[]) {
      const has123 = (countMap(concealed)[`${suit}|1`] || 0) > 0 &&
                     (countMap(concealed)[`${suit}|2`] || 0) > 0 &&
                     (countMap(concealed)[`${suit}|3`] || 0) > 0;
      const has456 = (countMap(concealed)[`${suit}|4`] || 0) > 0 &&
                     (countMap(concealed)[`${suit}|5`] || 0) > 0 &&
                     (countMap(concealed)[`${suit}|6`] || 0) > 0;
      const has789 = (countMap(concealed)[`${suit}|7`] || 0) > 0 &&
                     (countMap(concealed)[`${suit}|8`] || 0) > 0 &&
                     (countMap(concealed)[`${suit}|9`] || 0) > 0;
      if (has123 && has456 && has789) {
        fan += 2;
        breakdown.push({ name: '一气通贯', fan: 2, reason: `${suit}一气` });
        break;
      }
    }
  }

  // 17. 三暗刻 (2 番): 3 组暗刻 (非碰出来的刻子)
  if (!isSevenPairs) {
    const cm = countMap(concealed);
    let darkTriplets = 0;
    for (const k of Object.keys(cm)) {
      if (cm[k] >= 3) darkTriplets++;
    }
    if (darkTriplets >= 3) {
      fan += 2;
      breakdown.push({ name: '三暗刻', fan: 2, reason: `${darkTriplets} 组暗刻` });
    }
  }

  // 18. 三色三节高 (2 番): 万/筒/条各有一组同数刻子 (如 333万 333筒 333条)
  if (!isSevenPairs) {
    const cm = countMap(concealed);
    const tripletsByValue: Record<number, Set<string>> = {};
    for (const k of Object.keys(cm)) {
      if (cm[k] >= 3) {
        const [type, vStr] = k.split('|');
        if (type !== 'feng') {
          const v = +vStr;
          if (!tripletsByValue[v]) tripletsByValue[v] = new Set();
          tripletsByValue[v].add(type);
        }
      }
    }
    for (const v of Object.keys(tripletsByValue)) {
      if (tripletsByValue[+v].size >= 3) {
        fan += 2;
        breakdown.push({ name: '三色三节高', fan: 2, reason: `三色${v}刻子` });
        break;
      }
    }
  }

  // 19. 全求人 (2 番): 全部副露 + 单钓胡 (5 副露 + 1 单张等对)
  if (meldCount === 4 && winTile && !selfDraw) {
    fan += 2;
    breakdown.push({ name: '全求人', fan: 2, reason: '4 副露 + 点炮单钓' });
  }

  // 20. 不求人 (1 番): 门前清 + 自摸 (无副露且自摸)
  if (meldCount === 0 && selfDraw && !isSevenPairs) {
    fan += 1;
    breakdown.push({ name: '不求人', fan: 1, reason: '门前清自摸' });
  }

  // 21. 海底捞月 (1 番): 自摸最后一张牌 (流局前最后一张)
  // 注: 需服务端传入 isLastTile 标记, 这里简化为不计算 (服务端可扩展)

  // 22. 杠上开花 (1 番): 杠后摸牌即胡
  // 注: 需服务端传入 isAfterKong 标记, 这里简化为不计算

  // 23. 抢杠胡 (1 煞): 抢杠胡 (他人续杠时胡)
  // 注: 服务端 doKong 中已处理 robKong 逻辑, 番型独立计算
  // 这里通过 lacksOneSuitBonus 之外的新参数 robKongBonus 传入 (暂不实现)

  // 24. 双暗刻 (1 番): 2 组暗刻
  if (!isSevenPairs) {
    const cm = countMap(concealed);
    let darkTriplets = 0;
    for (const k of Object.keys(cm)) {
      if (cm[k] >= 3) darkTriplets++;
    }
    if (darkTriplets === 2) {
      fan += 1;
      breakdown.push({ name: '双暗刻', fan: 1, reason: '2 组暗刻' });
    }
  }

  // 25. 五门齐 (3 番): 万/筒/条/风牌/箭牌五种全有
  if (!isSevenPairs) {
    const hasWan = concealed.some(t => t.type === 'wan');
    const hasTong = concealed.some(t => t.type === 'tong');
    const hasTiao = concealed.some(t => t.type === 'tiao');
    const hasFeng = concealed.some(t => t.type === 'feng' && ['東','南','西','北'].includes(t.value as string));
    const hasJian = concealed.some(t => t.type === 'feng' && ['中','發','白'].includes(t.value as string));
    const meldTiles = melds.flatMap(m => m.tiles);
    const hasWanM = meldTiles.some(t => t.type === 'wan');
    const hasTongM = meldTiles.some(t => t.type === 'tong');
    const hasTiaoM = meldTiles.some(t => t.type === 'tiao');
    const hasFengM = meldTiles.some(t => t.type === 'feng' && ['東','南','西','北'].includes(t.value as string));
    const hasJianM = meldTiles.some(t => t.type === 'feng' && ['中','發','白'].includes(t.value as string));
    if ((hasWan || hasWanM) && (hasTong || hasTongM) && (hasTiao || hasTiaoM) &&
        (hasFeng || hasFengM) && (hasJian || hasJianM)) {
      fan += 3;
      breakdown.push({ name: '五门齐', fan: 3, reason: '万筒条风箭齐全' });
    }
  }

  return { fan, breakdown };
}

// === L-05 辅助: 找出所有可能的顺子组合 ===
function _findAllSequences(tiles: Tile[]): Array<[number, string]> {
  const sequences: Array<[number, string]> = [];
  const cm = countMap(tiles);
  for (const suit of ['wan', 'tong', 'tiao'] as NumericSuit[]) {
    for (let v = 1; v <= 7; v++) {
      const k1 = `${suit}|${v}`, k2 = `${suit}|${v+1}`, k3 = `${suit}|${v+2}`;
      if ((cm[k1] || 0) > 0 && (cm[k2] || 0) > 0 && (cm[k3] || 0) > 0) {
        sequences.push([v, suit]);
      }
    }
  }
  return sequences;
}

/** canMelds 的详细版本, 返回 sets 数组 (而非 true/false), 失败返回 null
 * 注: 此函数目前仅用于调试/未来扩展, 生产 calcScore 使用 hasAllTripletsSplit/hasAllSequencesSplit
 */
function tryMeldsDetailed(counts: Record<string, number>): { kind: SetKind; tiles: Tile[] }[] | null {
  const keys = Object.keys(counts)
    .filter((k) => counts[k] > 0)
    .sort();
  if (keys.length === 0) return [];
  const key = keys[0];
  const [type, vStr] = key.split('|') as [Suit, string];
  const v: number | string = (isNaN(+vStr) ? vStr : +vStr) as TileValue;
  // 尝试刻子
  if (counts[key] >= 3) {
    counts[key] -= 3;
    const sub = tryMeldsDetailed(counts);
    counts[key] += 3;
    if (sub !== null) {
      const [t, vs] = key.split('|') as [Suit, string];
      const val = (isNaN(+vs) ? vs : +vs) as TileValue;
      return [{ kind: 'triplet', tiles: [t, t, t].map(() => ({ type: t, value: val })) }, ...sub];
    }
  }
  // 尝试顺子
  if (type === 'wan' || type === 'tong' || type === 'tiao') {
    const k2 = type + '|' + ((v as number) + 1),
      k3 = type + '|' + ((v as number) + 2);
    if (counts[k2] > 0 && counts[k3] > 0) {
      counts[key]--;
      counts[k2]--;
      counts[k3]--;
      const sub = tryMeldsDetailed(counts);
      counts[key]++;
      counts[k2]++;
      counts[k3]++;
      if (sub !== null) {
        return [
          {
            kind: 'sequence',
            tiles: [
              { type, value: v as TileValue },
              { type, value: ((v as number) + 1) as TileValue },
              { type, value: ((v as number) + 2) as TileValue },
            ],
          },
          ...sub,
        ];
      }
    }
  }
  return null;
}

// trySplit 已废弃, 保留供未来调试用 (calcScore 改用 hasAllTripletsSplit/hasAllSequencesSplit)
function _trySplit(tiles: Tile[], needSets: number = 4): SplitResult | null {
  if (tiles.length !== needSets * 3 + 2) return null;
  const counts = countMap(tiles);
  for (const key of Object.keys(counts)) {
    if (counts[key] >= 2) {
      counts[key] -= 2;
      const sets = tryMeldsDetailed({ ...counts });
      counts[key] += 2;
      if (sets) {
        const [type, vStr] = key.split('|') as [Suit, string];
        const value = (isNaN(+vStr) ? vStr : +vStr) as TileValue;
        return { sets, pair: { type, value } };
      }
    }
  }
  return null;
}
function hasAllTripletsSplit(tiles: Tile[], needSets: number = 4): boolean {
  if (tiles.length !== needSets * 3 + 2) return false;
  const counts = countMap(tiles);
  for (const key of Object.keys(counts)) {
    if (counts[key] >= 2) {
      counts[key] -= 2;
      // 检查剩余能否全拆成刻子 (不能有顺子)
      const allTriplets = canAllTriplets({ ...counts });
      counts[key] += 2;
      if (allTriplets) return true;
    }
  }
  return false;
}

/** 检查 counts 能否全拆成刻子 (无顺子) */
function canAllTriplets(counts: Record<string, number>): boolean {
  const c = { ...counts };
  for (const key of Object.keys(c)) {
    while (c[key] >= 3) {
      c[key] -= 3;
    }
    if (c[key] !== 0) return false;
  }
  return true;
}

/** 检查是否存在"全顺子"的有效拆分 (用于平和判定)
 * pair 必须是非字牌
 */
function hasAllSequencesSplit(tiles: Tile[], needSets: number = 4): boolean {
  if (tiles.length !== needSets * 3 + 2) return false;
  const counts = countMap(tiles);
  for (const key of Object.keys(counts)) {
    const [type] = key.split('|') as [Suit, string];
    if (type === 'feng') continue; // 字牌不能成顺子, 平和的 pair 不能是字牌
    if (counts[key] >= 2) {
      counts[key] -= 2;
      const allSeq = canAllSequences({ ...counts });
      counts[key] += 2;
      if (allSeq) return true;
    }
  }
  return false;
}

/** 检查 counts 能否全拆成顺子 (无刻子) */
function canAllSequences(counts: Record<string, number>): boolean {
  const c = { ...counts };
  // 按花色分组, 每种花色独立检查
  const suits: Record<string, Record<number, number>> = {};
  for (const key of Object.keys(c)) {
    const [type, vStr] = key.split('|') as [Suit, string];
    if (type === 'feng') {
      // 字牌不能成顺子, 若有字牌则不能全顺子
      if (c[key] > 0) return false;
      continue;
    }
    if (!suits[type]) suits[type] = {};
    suits[type][+vStr] = c[key];
  }
  // 对每种花色, 贪心拆顺子 (从最小值开始)
  for (const suit of Object.keys(suits)) {
    const s = suits[suit];
    const values = Object.keys(s)
      .map(Number)
      .sort((a, b) => a - b);
    for (const v of values) {
      while (s[v] > 0) {
        if (!s[v + 1] || s[v + 1] <= 0 || !s[v + 2] || s[v + 2] <= 0) return false;
        s[v]--;
        s[v + 1]--;
        s[v + 2]--;
      }
    }
  }
  return true;
}

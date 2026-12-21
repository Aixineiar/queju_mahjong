// ============================================================
// lib/self-options.ts — 自摸可操作项计算 (服务端与单机引擎共用)
// ------------------------------------------------------------
// 输入 (hand, melds) → 输出可操作项, 不依赖任何模块级可变全局, 便于单元测试
// 与未来多房间实例化。调用方负责把权威 hands[seat]/melds[seat] 传入。
//
// 放在 lib/ 而不是 server/ 是刻意的: 单机引擎 (public/src/single-player/engine.ts)
// 需要同一套判定。判定必须按副露数派生手牌长度, 不能写死 14 / 13 —— 那只
// 在零副露时成立; 有 1 个副露时胡牌是 11 张、听牌是 10 张。两端共用一个
// 实现才能杜绝这类漂移。浏览器经 /lib/*.ts 路由加载
// (见 server/static.ts 与 vite.config.mjs)。
//
// 听牌枚举 (enumerateDiscardWaits) 是"打哪张能听什么"的唯一实现:
// 人类提示 (computeSelfOptionsPure) 与单机 AI 出牌策略 (engine.aiPickDiscard)
// 共用, 避免同一算法在多处复制后悄悄漂移。AI 不需要提示文案, 传
// wantHints=false 可跳过这部分枚举 (每回合数百次递归 canWin)。
// ------------------------------------------------------------
import { canWin, countMap, tileKey, tenpai, type Tile, type Meld as LibMeld, type WaitTile } from './mahjong.ts';

export interface CkongItem {
  type: string;
  value: number | string;
}
export interface AddKongItem {
  type: string;
  value: number | string;
}
export interface TenpaiHint {
  discard: { type: string; value: number | string } | null;
  waits: WaitTile[];
}
export interface SelfOptions {
  canWin: boolean;
  ckong: CkongItem[];
  addKong: AddKongItem[];
  tenpaiHints: TenpaiHint[] | null;
}

/** 计算选项时的可选参数 (都带默认值, 老调用方无需改动) */
export interface SelfOptionsOpts {
  /** 是否枚举听牌提示 (AI 决策只需 canWin/ckong/addKong) */
  wantHints?: boolean;
  /**
   * 场上可见牌计数 (全部弃牌 + 全部副露, 不含任何人的暗手)。
   * 传入后听牌提示按真实剩余张数收敛: 4 张全可见的牌不再提示。
   */
  visibleCounts?: Record<string, number> | null;
}

/**
 * 把"可见牌计数"换算成 tenpai 需要的"可和牌总量"。
 *
 * tenpai 的第二参数语义是「每种牌还有多少张在外面」(默认 4), 它内部会再减去
 * 我的暗手牌; 因此这里预先把可见张数扣掉: available = 4 - visible - myHand。
 * 直接把可见计数原样传进去会把语义反向 (可见越多, 剩余越多)。
 */
export function toTenpaiCounts(visible?: Record<string, number> | null): Record<string, number> | null {
  if (!visible) return null;
  const out: Record<string, number> = {};
  for (const [key, count] of Object.entries(visible)) {
    if (count > 0) out[key] = Math.max(0, 4 - count);
  }
  return out;
}

/**
 * 场上可见牌计数: 全部弃牌 + 全部副露 (不含任何人的暗手)。
 * 听牌提示据此扣除已现身的牌, 避免提示"绝张"; 自己手里的牌由 tenpai 内部
 * 再减一次, 因此这里绝不能把手牌算进来 (否则同一张会被扣两遍)。
 */
export function countVisibleTiles(
  discards: Array<Array<{ type: string; value: number | string }>>,
  melds: Array<Array<{ tiles: Array<{ type: string; value: number | string }> }>>
): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (t: { type: string; value: number | string }) => {
    const key = `${t.type}|${t.value}`;
    out[key] = (out[key] || 0) + 1;
  };
  for (const arr of discards) for (const t of arr) add(t);
  for (const seatMelds of melds) for (const md of seatMelds) for (const t of md.tiles) add(t);
  return out;
}

/**
 * 枚举"打掉某张牌后的听牌面"。
 * 仅在"已摸牌"的手牌长度 (needSets*3+2) 下有意义; 同牌型只算一次 (按 tileKey 去重),
 * 返回真正的牌对象引用, 便于 AI 直接决定打哪张。
 */
export function enumerateDiscardWaits(
  hand: Tile[],
  melds: LibMeld[],
  opts: SelfOptionsOpts = {}
): Array<{ tile: Tile; waits: WaitTile[] }> {
  const meldCount = melds.length;
  const needSets = 4 - meldCount;
  if (hand.length !== needSets * 3 + 2) return [];
  const seen = new Set<string>();
  const out: Array<{ tile: Tile; waits: WaitTile[] }> = [];
  for (let i = 0; i < hand.length; i++) {
    const tile = hand[i];
    const key = tileKey(tile);
    if (seen.has(key)) continue;
    seen.add(key);
    const rest = hand.filter((_, j) => j !== i);
    let waits: WaitTile[];
    try {
      waits = tenpai(rest, meldCount, toTenpaiCounts(opts.visibleCounts));
    } catch {
      continue; // 异常牌型不应让整个提示/决策崩掉
    }
    if (waits.length) out.push({ tile, waits });
  }
  return out;
}

/** 计算某家"自摸后"可操作项 (自摸胡/暗杠/续杠) + 听牌提示; 纯函数 */
export function computeSelfOptionsPure(hand: Tile[], melds: LibMeld[], opts: SelfOptionsOpts = {}): SelfOptions {
  const meldCount = melds.length;
  const canWinNow = canWin(hand, meldCount);
  // 暗杠: 暗手牌中某 value 有 4 张
  const cm = countMap(hand);
  const ckong: CkongItem[] = [];
  for (const k of Object.keys(cm)) {
    if (cm[k] === 4) {
      const [type, v] = k.split('|');
      ckong.push({ type, value: isNaN(+v) ? v : +v });
    }
  }
  // 续杠: 手里某张与已有 pong 副露同牌
  const addKong: AddKongItem[] = [];
  for (const md of melds) {
    if (md.kind === 'pong') {
      const t0 = md.tiles[0];
      if (hand.some((t) => tileKey(t) === tileKey(t0))) {
        addKong.push({ type: t0.type, value: t0.value });
      }
    }
  }
  // 听牌提示 (枚举弃任一张后的听牌并集)
  let tenpaiHints: SelfOptions['tenpaiHints'] = null;
  if (opts.wantHints !== false) {
    try {
      const needSets = 4 - meldCount;
      if (hand.length === needSets * 3 + 2) {
        const hints = enumerateDiscardWaits(hand, melds, opts).map((e) => ({
          discard: { type: e.tile.type, value: e.tile.value },
          waits: e.waits,
        }));
        if (hints.length) tenpaiHints = hints;
      } else if (hand.length === needSets * 3 + 1) {
        const waits = tenpai(hand, meldCount, toTenpaiCounts(opts.visibleCounts));
        if (waits.length) tenpaiHints = [{ discard: null, waits }];
      }
    } catch {
      tenpaiHints = null;
    }
  }
  return { canWin: canWinNow, ckong, addKong, tenpaiHints };
}

// ============================================================
// server/self-options.ts — 自摸可操作项计算 (P1-2 安全分步: 纯函数提取)
// ------------------------------------------------------------
// 把 server.ts 内的 computeSelfOptions 抽为纯函数, 输入 (hand, melds) → 输出
// 可操作项, 不再依赖模块级可变全局, 便于单元测试与未来多房间实例化。
// 服务端调用方仍负责把权威 hands[seat]/melds[seat] 传入。
// ------------------------------------------------------------
import {
  canWin,
  countMap,
  tileKey,
  tenpai,
  type Tile,
  type Meld as LibMeld,
  type WaitTile,
} from '../lib/mahjong.ts';

export interface CkongItem { type: string; value: number | string }
export interface AddKongItem { type: string; value: number | string }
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

/** 计算某家"自摸后"可操作项 (自摸胡/暗杠/续杠) + 听牌提示; 纯函数 */
export function computeSelfOptionsPure(hand: Tile[], melds: LibMeld[]): SelfOptions {
  const meldCount = melds.length;
  const needSets = 4 - meldCount;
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
  // 听牌提示 (枚举弃任一张后的听牌并集, 成本可控且只对当前家计算)
  let tenpaiHints: SelfOptions['tenpaiHints'] = null;
  try {
    if (hand.length === needSets * 3 + 2) {
      const seen = new Set<string>();
      const hints: NonNullable<SelfOptions['tenpaiHints']> = [];
      for (let i = 0; i < hand.length; i++) {
        const t = hand[i];
        const k = tileKey(t);
        if (seen.has(k)) continue;
        seen.add(k);
        const rest = hand.filter((_, j) => j !== i);
        const waits = tenpai(rest, meldCount);
        if (waits.length) hints.push({ discard: { type: t.type, value: t.value }, waits });
      }
      if (hints.length) tenpaiHints = hints;
    } else if (hand.length === needSets * 3 + 1) {
      const waits = tenpai(hand, meldCount);
      if (waits.length) tenpaiHints = [{ discard: null, waits }];
    }
  } catch {
    tenpaiHints = null;
  }
  return { canWin: canWinNow, ckong, addKong, tenpaiHints };
}

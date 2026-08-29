// ============================================================
// lib/self-options.ts — 自摸可操作项计算 (服务端与单机引擎共用)
// ------------------------------------------------------------
// 输入 (hand, melds) → 输出可操作项, 不依赖任何模块级可变全局, 便于单元测试
// 与未来多房间实例化。调用方负责把权威 hands[seat]/melds[seat] 传入。
//
// 放在 lib/ 而不是 server/ 是刻意的: 单机引擎 (public/src/single-player/engine.ts)
// 需要同一套判定。此前 engine.ts 自己复制了一份, 而那份把"胡牌手牌长度"硬编码成
// 14 / 13 —— 只在零副露时成立。有 1 个副露时胡牌是 11 张、听牌是 10 张,
// 于是碰/杠过的手牌永远判不出自摸胡、也永远拿不到听牌提示。共用一个实现才能
// 杜绝这类漂移。浏览器经 /lib/*.ts 路由加载 (见 server/static.ts 与 vite.config.mjs)。
// ------------------------------------------------------------
import {
  canWin,
  countMap,
  tileKey,
  tenpai,
  type Tile,
  type Meld as LibMeld,
  type WaitTile,
} from './mahjong.ts';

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

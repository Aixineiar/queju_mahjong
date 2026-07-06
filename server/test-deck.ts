// ============================================================
// server/test-deck.ts — 测试用牌堆生成 (P1-K: 从 server.js 拆分, 转 TypeScript)
// ============================================================
// 仅在 NODE_ENV=test 时被 server.ts 引用, 生产环境完全跳过此模块
// 数据驱动重构 (P1-C): scenario 用对象配置, 替代 338 行 switch-case
// L-02 修复: TestTile 复用 lib/mahjong.ts 的强类型 Tile, 不再定义宽松类型
// ------------------------------------------------------------
import type { Tile, Suit, TileValue } from '../lib/mahjong.ts';

/** 牌 (复用 lib/mahjong.ts 的强类型 Tile) */
export type TestTile = Tile;

/** 牌型简写解析结果 (L-02: 用 Suit/TileValue 强类型) */
interface ParsedSpec {
  type: Suit;
  value: TileValue;
  n: number;
}

/** 测试场景配置 */
interface ScenarioConfig {
  dealer?: string[];
  seat1?: string[];
  seat2?: string[];
  seat3?: string[];
  wallPrefix?: string[];
  wallFront?: string[];
}

/** buildTestDeck 返回值 */
export interface TestDeck {
  preHands: TestTile[][];
  rest: TestTile[];
}

// 每种牌的初始张数表 (各 4 张)
export const TILE_COUNTS: Record<string, number> = (() => {
  const c: Record<string, number> = {};
  for (const t of ['wan', 'tong', 'tiao']) for (let v = 1; v <= 9; v++) c[t + '|' + v] = 4;
  for (const ch of ['東', '南', '西', '北', '中', '發', '白']) c['feng|' + ch] = 4;
  return c;
})();

// 数据驱动的测试场景配置
// 牌型简写 'type:value×n' = take(type, value, n)
// 闲家省略时自动用 FILL_OTHERS
export const TEST_SCENARIOS: Record<string, ScenarioConfig> = {
  default: {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×3', 'wan:5×2'],
    seat1: ['tong:1×3', 'tong:2×3', 'tong:3×3', 'tong:9×3', 'tong:5×1'],
    seat2: ['tiao:1×3', 'tiao:2×3', 'tiao:3×3', 'tiao:7×3', 'tiao:8×1'],
    seat3: ['feng:東×3', 'feng:南×3', 'feng:西×3', 'feng:北×3', 'feng:中×1'],
  },
  'self-win': {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×3', 'wan:5×2'],
  },
  'ckong-win': {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×4', 'wan:5×1'],
    wallPrefix: ['wan:5×1'],
  },
  pong: {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×2', 'wan:5×1', 'wan:6×2'],
    seat1: ['tong:1×3', 'tong:2×3', 'tong:3×3', 'tong:8×2', 'wan:5×2'],
  },
  kong: {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×2', 'wan:5×1', 'tong:9×1'],
    seat1: ['tong:1×3', 'tong:2×3', 'tong:3×3', 'tong:9×3', 'tong:4×1'],
  },
  addkong: {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×2', 'wan:5×1', 'tong:9×1'],
    seat1: ['tong:1×3', 'tong:2×3', 'tong:3×3', 'tong:9×2', 'tong:4×1', 'tong:5×1'],
    // P1-5: 用 wallFront 替代 wallPrefix, 让 seat1 碰+出牌后下一轮正常摸到 9筒 (从牌墙开头摸)
    wallFront: ['tiao:5×3', 'tong:9×1'],
  },
  'point-win': {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×1', 'wan:5×1', 'wan:6×2', 'wan:7×1'],
    seat1: ['tong:4×3', 'tong:5×3', 'tong:6×3', 'tong:7×3', 'wan:5×1'],
  },
  'seven-pairs': {
    dealer: ['wan:1×2', 'wan:2×2', 'wan:3×2', 'wan:4×2', 'wan:5×2', 'wan:6×2', 'wan:7×2'],
  },
  priority: {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×2', 'wan:5×1', 'wan:6×2'],
    seat1: ['tong:1×3', 'tong:2×3', 'tong:3×3', 'tong:8×2', 'wan:5×2'],
    seat2: ['tong:4×3', 'tong:5×3', 'tong:6×3', 'tong:7×3', 'wan:5×1'],
  },
  'multi-win': {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×2', 'wan:5×1', 'wan:6×2'],
    seat1: ['tong:4×3', 'tong:5×3', 'tong:6×3', 'tong:7×3', 'wan:5×1'],
    seat3: ['feng:東×3', 'feng:南×3', 'feng:西×3', 'feng:北×3', 'wan:5×1'],
  },
  timeout: {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×2', 'wan:5×1', 'wan:6×2'],
    seat1: ['tong:1×3', 'tong:2×3', 'tong:3×3', 'tong:8×2', 'wan:5×2'],
  },
  // ============ 手动测试场景 (MANUAL_TEST=1) ============
  // 设计原则: 庄家(seat0)第一轮就能触发目标操作, 牌墙前几张控制闲家摸到的牌
  // 所有闲家必须 13 张, 庄家 14 张. wallFront 控制闲家依次摸到的牌.
  //
  // 流程: 庄家发14张→打1张→下家(seat1)摸1张(牌墙第1张)打1张→seat2摸(第2张)→seat3摸(第3张)→...

  // 场景: 庄家碰下家的牌
  // 庄家(14张): 111万 222万 333万 44万 55万 9万 → 打9万 → 13张听牌
  // seat1(13张): 111筒 222筒 333筒 4万 77筒 8筒 → 摸1筒(牌墙第1张) → 打4万 → 庄家碰4万!
  'manual-pong': {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×2', 'wan:5×2', 'wan:9×1'],
    seat1: ['tong:1×3', 'tong:2×3', 'tong:3×3', 'wan:4×1', 'tong:7×2', 'tong:8×1'],
    wallFront: ['tong:1×1'],
  },

  // 场景: 庄家明杠下家的牌
  // 庄家(14张): 111万 222万 333万 444万 5万 9万 → 打9万
  // seat1(13张): 111筒 222筒 333筒 4万 77筒 8筒 → 摸1筒 → 打4万 → 庄家明杠4万!
  // (庄家手里444万=3张 + seat1打的4万=1张 = 4张杠)
  'manual-kong': {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×3', 'wan:5×1', 'wan:9×1'],
    seat1: ['tong:1×3', 'tong:2×3', 'tong:3×3', 'wan:4×1', 'tong:7×2', 'tong:8×1'],
    wallFront: ['tong:1×1'],
  },

  // 场景: 庄家起手暗杠 (发牌后 SELF_OPTIONS 自动弹出暗杠选项)
  // 庄家(14张): 111万 222万 333万 4万 4万 4万 4万 → 发牌后弹"暗杠4万"按钮
  // (手里4张4万, 暗杠后从牌墙尾摸1张)
  'manual-ckong': {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×4', 'wan:5×1'],
  },

  // 场景: 庄家自摸胡 (发牌后 SELF_OPTIONS 自动弹出"自摸胡"按钮)
  // 庄家(14张): 111万 222万 333万 444万 55万 → 发牌即胡 (碰碰胡+缺一门+断幺)
  'manual-self-win': {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×3', 'wan:5×2'],
  },

  // 场景: 别人点炮给庄家 (庄家听牌, 下家打出庄家听的牌)
  // 庄家(14张): 111万 222万 333万 44万 55万 6万 → 打6万 → 13张: 111万 222万 333万 44万 55万
  //   双碰听: 听4万(444万刻+55万pair) 或 5万(44万pair+555万刻)
  // seat1(13张): 111筒 222筒 333筒 5万 77筒 8筒 → 摸1筒 → 打5万 → 庄家胡5万! (碰碰胡)
  'manual-point-win': {
    dealer: ['wan:1×3', 'wan:2×3', 'wan:3×3', 'wan:4×2', 'wan:5×2', 'wan:6×1'],
    seat1: ['tong:1×3', 'tong:2×3', 'tong:3×3', 'wan:5×1', 'tong:7×2', 'tong:8×1'],
    wallFront: ['tong:1×1'],
  },
};

// 通用闲家手牌 (避免占用 5万/9筒 等关键测试牌)
// 每家必须 13 张: 3 melds(9) + 1 pair(2) + 1 isolated(1) + 1 more(1) = 13
// 或: 3 melds(9) + 2 pairs(4) = 13
export const FILL_OTHERS: ScenarioConfig = {
  seat1: ['tong:1×3', 'tong:2×3', 'tong:3×3', 'tong:7×2', 'tong:8×2'],
  seat2: ['tiao:1×3', 'tiao:2×3', 'tiao:3×3', 'tiao:7×2', 'tiao:8×2'],
  seat3: ['feng:東×3', 'feng:南×3', 'feng:西×3', 'feng:北×3', 'feng:中×1'],
};

// 解析牌型简写 'wan:1×3' → { type:'wan', value:1, n:3 }
function parseTileSpec(spec: string): ParsedSpec {
  const m = /^([a-z]+):(.+)×(\d+)$/.exec(spec);
  if (!m) throw new Error(`Invalid tile spec: ${spec}`);
  // L-02 修复: 用类型断言替代 string/number|string 双类型, 编译器检查类型安全
  const type = m[1] as Suit;
  const value = (isNaN(+m[2]) ? m[2] : +m[2]) as TileValue;
  return { type, value, n: +m[3] };
}

// 测试用: 构造一副"非随机"牌, 使发牌后每家手里有很多相同/成套的牌, 方便测碰杠胡。
// 返回 { preHands:[seat->[13或14张]], rest:牌墙剩余 }.
export function buildTestDeck(scenario = 'default'): TestDeck {
  let id = 0;
  // L-02 修复: mk/take 函数参数用强类型 Suit/TileValue
  const mk = (type: Suit, value: TileValue): TestTile => ({ id: id++, type, value });
  const used: Record<string, number> = { ...TILE_COUNTS };
  function take(type: Suit, value: TileValue, n: number): TestTile[] {
    const key = type + '|' + value;
    const out: TestTile[] = [];
    for (let k = 0; k < n && used[key] > 0; k++) {
      used[key]--;
      out.push(mk(type, value));
    }
    return out;
  }
  function takeSpecs(specs?: string[]): TestTile[] | null {
    if (!specs) return null;
    let out: TestTile[] = [];
    for (const spec of specs) {
      const { type, value, n } = parseTileSpec(spec);
      out = out.concat(take(type, value, n));
    }
    return out;
  }

  const cfg = TEST_SCENARIOS[scenario] || TEST_SCENARIOS.default;
  const preHands: TestTile[][] = [[], [], [], []];

  preHands[0] = takeSpecs(cfg.dealer) || [];
  preHands[1] = takeSpecs(cfg.seat1) || takeSpecs(FILL_OTHERS.seat1) || [];
  preHands[2] = takeSpecs(cfg.seat2) || takeSpecs(FILL_OTHERS.seat2) || [];
  preHands[3] = takeSpecs(cfg.seat3) || takeSpecs(FILL_OTHERS.seat3) || [];

  let wallPrefix: TestTile[] = [];
  if (cfg.wallPrefix) wallPrefix = takeSpecs(cfg.wallPrefix) || [];
  let wallFront: TestTile[] = [];
  if (cfg.wallFront) wallFront = takeSpecs(cfg.wallFront) || [];

  const rest: TestTile[] = [];
  for (const key of Object.keys(used)) {
    const [type, vStr] = key.split('|');
    // L-02 修复: 用类型断言替代 string/number|string 双类型
    const t = type as Suit;
    const value = (isNaN(+vStr) ? vStr : +vStr) as TileValue;
    for (let k = 0; k < used[key]; k++) rest.push(mk(t, value));
  }
  // 原代码用字符串拼接比较 (a.type+a.value < b.type+b.value),
  // 对 wan|10 等会得到错误顺序 ("wan10" < "wan2" 为 true).
  // 改用 protocol.mjs 的 tileSortKey (与正式牌堆排序规则一致), 保证顺序正确.
  const typeOrder: Record<string, number> = { wan: 0, tong: 1, tiao: 2, feng: 3 };
  const fengOrder = ['東', '南', '西', '北', '中', '發', '白'];
  rest.sort((a, b) => {
    const aType = typeOrder[a.type] ?? 99;
    const bType = typeOrder[b.type] ?? 99;
    if (aType !== bType) return aType - bType;
    let aSub: number, bSub: number;
    if (a.type === 'feng') {
      aSub = fengOrder.indexOf(a.value as string);
      bSub = fengOrder.indexOf(b.value as string);
    } else {
      aSub = a.value as number;
      bSub = b.value as number;
    }
    return aSub - bSub;
  });
  return { preHands, rest: wallFront.concat(rest).concat(wallPrefix) };
}

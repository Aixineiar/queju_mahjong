// ============================================================
// i18n/index.ts — locale 路由 + 运行时字典代理
// ------------------------------------------------------------
// 用法:
//   import { T, t, activeDict, applyLocaleI18n, phaseName, roundMetaText } from './i18n/index.ts';
//   applyLocaleI18n();   // 按 locale 替换静态 [data-i18n] 文案
//   T.btnDiscard         // 动态文案: 每次读取都取当前 locale 的字典
//
// 关键约束: 各模块不得在加载期解构字典 (const D = ZH.xxx / const X = ZH.foo)。
// 那是编译期快照, 切换 locale 后永远不会变。T 是 Proxy, get 时读 activeDict(),
// 因此 T.xxx 在任意时刻都跟随当前 locale。
//
// 依赖方向: 本模块只依赖字典模块 (zh.ts / en.ts) 与 DOM 工具, 不反向 import
// 任何使用它的业务模块 —— 否则 T 的初始化会被循环依赖拖成 undefined。
//
// locale 判定: localStorage 'mj_locale' (设置面板可切) → navigator.language
// 前缀 zh* → 'zh', 其余 → 'en'。en 缺 key 时回退 zh。
// ------------------------------------------------------------
import { ZH, applyI18n, fmtFill } from './zh.ts';
import { EN } from './en.ts';

export type Locale = 'zh' | 'en';

const DICTS: Record<Locale, Record<string, string>> = { zh: ZH, en: EN };

function detectLocale(): Locale {
  try {
    const stored = localStorage.getItem('mj_locale');
    if (stored === 'en' || stored === 'zh') return stored;
  } catch {
    /* localStorage 不可用 (Node / 隐私模式) */
  }
  try {
    return navigator.language && navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  } catch {
    return 'zh';
  }
}

let currentLocale: Locale = detectLocale();
/** en 字典的合并视图缓存: locale 不变时复用, 避免每帧读文案都新建对象 */
let mergedCache: { locale: Locale; dict: Record<string, string> } | null = null;

export function getLocale(): Locale {
  return currentLocale;
}

/** 切换 locale 并持久化; 返回是否真的变化 */
export function setLocale(locale: Locale): boolean {
  if (locale === currentLocale) return false;
  currentLocale = locale;
  try {
    localStorage.setItem('mj_locale', locale);
  } catch {
    /* ignore */
  }
  return true;
}

/** 运行时字典: 当前 locale, en 缺 key 回退 zh */
export function activeDict(): Record<string, string> {
  if (currentLocale === 'zh') return ZH;
  if (!mergedCache || mergedCache.locale !== currentLocale) {
    mergedCache = { locale: currentLocale, dict: { ...ZH, ...DICTS[currentLocale] } };
  }
  return mergedCache.dict;
}

/** 当前 locale 下取文案; 缺 key 回退 zh, 再缺回退 key 本身 */
export function t(key: string): string {
  return activeDict()[key] ?? ZH[key] ?? key;
}

/** 带占位符填充的 t() (转发 fmtFill, 模板取自当前字典) */
export function tfmt(key: string, vars: Record<string, string | number>): string {
  return fmtFill(t(key), vars);
}

/**
 * locale 感知的字典代理。
 * 类型保持 typeof ZH (Record<string, string>), 调用方写法 T.btnDiscard 不变。
 * 非字符串属性 (Symbol.iterator / then 等) 原样转发到 ZH, 避免 Promise 化
 * 与调试工具探测时行为异常。
 */
export const T: typeof ZH = new Proxy(ZH, {
  get(target, prop) {
    if (typeof prop !== 'string') return Reflect.get(target, prop);
    const dict = activeDict();
    const value = dict[prop];
    return typeof value === 'string' ? value : target[prop];
  },
});

// ---------------- 协议值 → 文案 (locale 感知) ----------------

/** 阶段名映射: 协议 phase 字符串 → 当前 locale 的显示文案 */
const PHASE_KEYS: Record<string, string> = {
  waiting: 'phaseWaiting',
  dice: 'phaseDice',
  deal: 'phaseDeal',
  play: 'phasePlay',
};
/** 座位方位 (0=南,1=西,2=北,3=东) → 当前 locale 的方位名 (英文桌面文本也本地化) */
const DIR_KEYS = ['windSouth', 'windWest', 'windNorth', 'windEast'];
export function dirLabel(seat: number): string {
  const key = DIR_KEYS[seat];
  return (key && activeDict()[key]) || '';
}

/** 计分番型名 (lib/mahjong.ts 的 breakdown.name 中文原值) → 当前 locale 的展示名。
 * 只做展示翻译, 不改任何计分/规则数据; 未知名字原样回退。 */
const FAN_NAME_KEYS: Record<string, string> = {
  自摸: 'fanSelfDraw',
  七对: 'fanSevenPairs',
  平和: 'fanAllChows',
  碰碰胡: 'fanAllPungs',
  断幺: 'fanAllSimples',
  缺一门: 'fanMissingSuit',
  清一色: 'fanFullFlush',
  混一色: 'fanHalfFlush',
  字一色: 'fanAllHonors',
  庄家: 'fanDealer',
  门前清: 'fanConcealedHand',
  无字: 'fanNoHonors',
  抢杠胡: 'fanRobbingKong',
  杠上开花: 'fanAfterKong',
  海底捞月: 'fanLastTile',
  单钓将: 'fanSingleWait',
  坎张: 'fanClosedWait',
  边张: 'fanEdgeWait',
  三色三同顺: 'fanMixedTripleChow',
  一气通贯: 'fanPureStraight',
  三暗刻: 'fanThreeConcealedPungs',
  双暗刻: 'fanTwoConcealedPungs',
  三色三节高: 'fanMixedShiftedChows',
  全求人: 'fanAllClaimed',
  不求人: 'fanConcealedSelfDraw',
  五门齐: 'fanFiveGates',
};
export function fanName(name: string): string {
  const key = FAN_NAME_KEYS[name];
  return (key && activeDict()[key]) || name;
}

export function phaseName(p: string): string {
  const key = PHASE_KEYS[p];
  return (key && activeDict()[key]) || p;
}

/** 圈风字符 (服务端下发中文 '东/南/西/北') → 字典 key */
const WIND_KEYS: Record<string, string> = {
  東: 'windEast',
  东: 'windEast',
  南: 'windSouth',
  西: 'windWest',
  北: 'windNorth',
};
/** 局数 (1..4) → 字典 key; 超过四局直接用数字 */
const HAND_KEYS: Record<number, string> = {
  1: 'handNumOne',
  2: 'handNumTwo',
  3: 'handNumThree',
  4: 'handNumFour',
};

/**
 * 圈风/局数/本场的胶囊文案 (中文: '东圈一局·本0'; 英文: 'East · Round 1 · Honba 0')。
 * 服务端 PHASE / RECONNECT_STATE 消息附带 roundWind/handNumber/honba 三个字段,
 * 此处只做纯展示拼接, 模板取自当前 locale 字典。
 * D-04 / RULE-07: honba 只计数不计分; 连庄加番由 consecutiveDealerWins 另行加成。
 */
export function roundMetaText(roundWind: string, handNumber: number, honba: number): string {
  const D = activeDict();
  const windKey = WIND_KEYS[roundWind];
  const wind = (windKey && D[windKey]) || roundWind;
  const handKey = HAND_KEYS[handNumber];
  const hand = (handKey && D[handKey]) || String(handNumber);
  return fmtFill(D.roundTextFmt, { wind, hand, honba: String(honba) });
}

/** 静态 DOM 文案替换 (转发 zh.ts applyI18n, 字典为当前 locale) */
export function applyLocaleI18n(): void {
  applyI18n(activeDict());
}

export { fmtFill };

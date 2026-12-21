// ============================================================
// lib/game-core.ts — 一局麻将的流程内核 (服务端与单机引擎共用)
// ------------------------------------------------------------
// 背景: server.ts 与 public/src/single-player/engine.ts 各自维护了一份几乎
// 相同的游戏流程, 21 个函数逐行雷同。这种 fork 已经出过一次真实缺陷:
// computeSelfOptions 的副本把"胡牌手牌长度"写死成 14 / 13, 只在零副露时成立,
// 碰/杠之后单机模式永远判不出自摸胡。该副本已上移到 lib/self-options.ts,
// 但其余 20 处仍是同一类隐患 —— 任何一处单点修复都会漏掉另一端。
//
// 本模块把两侧共有的流程收敛成一份实现, 所有 I/O 通过 GameHost 注入:
//   - server.ts  注入 WebSocket 广播 / tick 定时器 / logger / 座令牌鉴权
//   - engine.ts  注入本地回调派发 / setTimeout / 三个 AI bot
//
// 依赖方向的硬约束: lib/ 不得反向 import public/。因此 MSG / PHASE /
// DICE_ORDER 这些协议常量由 host.proto 注入, 而不是直接 import
// public/proto/protocol.mjs —— 后者在浏览器里是 '/proto/protocol.mjs'
// (由 server/static.ts 提供), 在 Node 下却会被解析成文件系统根路径而失败。
// ------------------------------------------------------------
import {
  tileKey,
  countMap,
  canWin,
  calcScore,
  tenpai,
  type Tile,
  type Meld as LibMeld,
  type WaitTile,
} from './mahjong.ts';
import { resolveClaim, calcNextDealer, calcClaimOptions, type SimpleTile, type ClaimResponse } from './game-flow.ts';
import {
  computeSelfOptionsPure,
  countVisibleTiles,
  toTenpaiCounts,
  type SelfOptions,
  type SelfOptionsOpts,
} from './self-options.ts';

// ---------------- 类型 ----------------

export type MeldKind = 'pong' | 'kong' | 'ckong' | 'addKong';

export interface Meld {
  kind: string; // 'pong'|'kong'|'ckong'|'addKong'; 用 string 兼容服务端动态赋值
  tiles: Tile[];
  fromSeat: number;
  meldIdx?: number;
  upgrade?: boolean;
}

export interface ClaimState {
  tile: Tile;
  fromSeat: number;
  offers: Record<number, string[]>;
  responses: Record<number, ClaimResponse>;
  /** 认领窗口定时器句柄。server 是 NodeJS.Timeout, 浏览器是 number, 故用 unknown */
  timer: unknown;
  /** 认领窗口截止时间戳 (重连时读此值, 避免重置) */
  deadline: number;
}

export interface PendingKong {
  seat: number;
  kind: string;
  value: Tile;
  md: Meld;
}

export interface LastDiscard {
  seat: number;
  tile: Tile;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * 协议常量。值来自 public/proto/protocol.mjs, 由 host 注入。
 * 只声明本模块用到的那几个阶段, 避免把整个消息表搬进来。
 */
export interface GameProtocol {
  PHASE: { WAITING: string; DICE: string; DEAL: string; PLAY: string };
  MSG: Record<string, string>;
  DICE_ORDER: number[];
}

/**
 * 可配置规则开关 (规则语义参数化, 避免联机/单机两套默认值)。
 * 服务端由环境变量装配 (见 server.ts loadRules), 单机引擎用默认值,
 * 两端共用同一默认语义, 避免联机与单机规则漂移。
 */
export interface GameRules {
  /**
   * 自摸结算语义:
   *  - 'all'   (默认, 传统规则): 其他三家各付全额 totalFan, 胡牌者收 3×totalFan
   *  - 'split' : 三家共付 totalFan, 胡牌者收 totalFan (余数按各家均摊补齐, 守恒)
   */
  selfDrawPay: 'all' | 'split';
  /**
   * 连庄规则:
   *  - true  (默认): 庄家胡牌或流局连庄, 否则下家做庄 (骰子仅定会话首局庄)
   *  - false: 每局重新投骰定庄, 连庄加番/本场跨局累计一并停用
   */
  dealerContinue: boolean;
  /**
   * 流局听牌罚分取整策略:
   *  - 'remainder-dealer' (默认, 国标惯例): floor 均分, 余数从庄家起顺时针分给听牌者
   *  - 'round': 四舍五入均分, 差额同样从庄家起顺时针补齐/回收 (仍守恒)
   */
  drawPenaltyRounding: 'remainder-dealer' | 'round';
}

/** 节奏配置。两端节奏不同 (联机 55ms/张, 单机 80ms/张), 由 host 提供 */
export interface GameTiming {
  diceAnim: number;
  claimWindow: number;
  turnDelay: number;
  dealStep: number;
  /** 测试模式下发牌步进 (server 用 40ms; 单机无测试模式, 与 dealStep 同值) */
  dealStepFast: number;
  /**
   * 单回合出牌超时 (ms)。自摸选项的 deadline 由它推导, 客户端据此显示倒计时;
   * 与 autoTimers 的实际超时同源, 避免"显示还有 40s 但 5s 后就被代打"。
   */
  turnTimeout?: number;
}

/** 一局流程对外部世界的全部依赖。两端各自实现一份适配器 */
export interface GameHost {
  // --- 注入的常量与配置 ---
  readonly proto: GameProtocol;
  readonly timing: GameTiming;
  readonly testMode: boolean;
  /** 可配置规则开关 (未提供时按 GameCore 内默认值处理) */
  readonly rules?: GameRules;
  /**
   * 可选算番函数注入 (测试/防御演练用)。生产不设置时走 lib/mahjong.calcScore。
   * 抛异常或返回非法结果时 doWin 仍按基准 1 番完成支付与广播 (RULE-08)。
   */
  calcScore?(args: Parameters<typeof calcScore>[0]): ReturnType<typeof calcScore>;

  // --- 座位查询与计分 ---
  isOccupied(seat: number): boolean;
  seatName(seat: number): string;
  getScore(seat: number): number;
  addScore(seat: number, delta: number): void;
  getDealerWins(seat: number): number;
  addDealerWin(seat: number): void;
  clearDealerWins(seat: number): void;

  // --- 消息出口 ---
  broadcast(msg: object): void;
  /** 广播房间状态 (含各家累计计分), 胡牌/流局结算后同步 */
  broadcastRoom(): void;
  /** 点对点: 服务端发到该座 socket; 单机只发给人类座位 */
  sendToSeat(seat: number, msg: object): void;
  /**
   * 发牌/摸牌的"按接收者过滤"广播: 自己看牌面, 他人只看背面 (防作弊)。
   * 服务端逐座发送各自的载荷; 单机只有人类一个接收者。
   */
  sendTileToAll(ownerSeat: number, build: (isOwner: boolean) => object): void;
  /** 认领邀请。服务端发 CLAIM_OFFER 给该座; 单机只邀请人类, 其余交给 AI bot */
  offerClaim(seat: number, tile: Tile, fromSeat: number, options: string[], deadline: number): void;
  /**
   * 自摸后可操作项。服务端按座位下发; 单机只给人类下发。
   * deadline: 出牌超时的绝对时间戳 (0/未提供 = 无服务器超时)。客户端据此显示
   * 倒计时, 并在超时代打后随 DISCARD_BC 撤销选项条。
   */
  offerSelfOptions(seat: number, opts: SelfOptions, deadline?: number): void;
  /**
   * 某座位是否需要听牌提示 (可选)。单机引擎对 AI 返回 false: AI 只用
   * canWin/ckong/addKong, 枚举听牌面是纯浪费的 CPU (每回合数百次递归 canWin)。
   */
  wantsHints?(seat: number): boolean;

  // --- 定时器 ---
  schedule(fn: () => void, ms: number): unknown;
  cancel(handle: unknown): void;
  clearAutoTimers(): void;
  scheduleActionTimer(seat: number): void;
  scheduleDiceTimer(): void;
  scheduleDealTimer(): void;

  // --- 日志 ---
  log(level: LogLevel, tag: string, msg: string, meta?: Record<string, unknown>): void;

  // --- 生命周期钩子 (可选; 服务端多数留空, 单机用来驱动 AI) ---
  onRoundReset?(): void;
  /** 轮到某家投骰 (单机: 若是 AI 则自动代投) */
  onDiceTurn?(seat: number): void;
  /** 进入发牌阶段 (单机: 若庄家是 AI 则自动发牌) */
  onDealReady?(dealerSeat: number): void;
  /** 轮到某家行动 (单机: 若是 AI 则自动摸切/自摸/杠) */
  onTurnReady?(seat: number): void;
  /** 一局结束。reason='win' 胡牌, 'draw' 流局 (单机: 触发 AI 自动准备下一局) */
  onRoundEnd?(reason: 'win' | 'draw'): void;
  /** 持久化各家累计计分 (服务端清座时不丢失); 单机为内存态, 无需实现 */
  persistStats?(): void;

  // --- 测试牌堆 (仅服务端提供, 单机不需要) ---
  buildTestDeck?(scenario: string): { preHands: Tile[][]; rest: Tile[] };
}

export interface WinContext {
  isAfterKong?: boolean;
  isLastTile?: boolean;
  isRobKong?: boolean;
}

export interface ScoreOut {
  fan: number;
  breakdown: Array<{ name: string; fan: number; reason: string }>;
}

// ---------------- 纯函数 (无状态, 两端与测试共用) ----------------

/** 生成并洗好一副牌: 3 花色 × 9 数字 × 4 + 7 字牌 × 4 = 136 张 */
export function buildDeck(): Tile[] {
  const d: Tile[] = [];
  let id = 0;
  const numericSuits = ['wan', 'tong', 'tiao'] as const;
  for (const type of numericSuits) {
    for (let v = 1; v <= 9; v++) {
      for (let k = 0; k < 4; k++) d.push({ id: id++, type, value: v as Tile['value'] });
    }
  }
  // 字牌: 东南西北中發白 各 4 张
  const fengValues: Tile['value'][] = ['東', '南', '西', '北', '中', '發', '白'];
  fengValues.forEach((c) => {
    for (let k = 0; k < 4; k++) d.push({ id: id++, type: 'feng', value: c });
  });
  // Fisher-Yates 洗牌
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

/** 出牌顺序: 以庄家为起点顺时针, playerOrder[0] 即庄家 */
export function playerOrderOf(dealerSeat: number): number[] {
  const order: number[] = [];
  for (let i = 0; i < 4; i++) order.push((dealerSeat + i) % 4);
  return order;
}

/**
 * NEW-002: SELF_OPTIONS 的期限字段构造 (server.ts 与单机 engine.ts 共用)。
 * 只有确实存在期限 (deadline > 0) 时才附带 remainingMs; 无期限 (turnTimeout 未配置,
 * deadline=0) 时省略该字段并保留 deadline:0, 让客户端回退到「无倒计时」而不是
 * 把 remainingMs:0 当作已到期而立即禁用按钮。
 */
export function selfOptionsTimeFields(
  deadline: number | undefined,
  now: number = Date.now()
): { deadline: number; remainingMs?: number } {
  const dl = deadline ?? 0;
  if (dl > 0) return { deadline: dl, remainingMs: Math.max(0, dl - now) };
  return { deadline: dl };
}

/** 全家手牌的协议快照 (WIN_BC 广播用) */
export function snapshotHandsOut(hands: Tile[][]) {
  return hands.map((h) => h.map((t) => ({ id: t.id, type: t.type, value: t.value })));
}

/** 全家副露的协议快照 (WIN_BC 结算揭示用: 结算后全家暗手/暗杠一并复盘) */
export function snapshotMeldsOut(melds: Meld[][]) {
  return melds.map((ms) =>
    ms.map((md) => ({
      kind: md.kind,
      tiles: md.tiles.map((t) => ({ id: t.id, type: t.type, value: t.value })),
      fromSeat: md.fromSeat,
      meldIdx: md.meldIdx,
      upgrade: !!md.upgrade,
    }))
  );
}

/**
 * 单家副露按观看者脱敏 (R-02): 暗杠四张牌面仅牌主可见; 非牌主只收背面标记。
 * 明副露 (碰/明杠/续杠) 本就是公开信息, 全部可见。
 */
export function viewMeldOut(md: Meld, viewerSeat: number): Record<string, unknown> {
  if (md.kind === 'ckong' && viewerSeat !== md.fromSeat) {
    return {
      kind: md.kind,
      tiles: md.tiles.map(() => ({ isBack: true })),
      fromSeat: md.fromSeat,
      meldIdx: md.meldIdx,
      upgrade: !!md.upgrade,
    };
  }
  return {
    kind: md.kind,
    tiles: md.tiles.map((t) => ({ id: t.id, type: t.type, value: t.value })),
    fromSeat: md.fromSeat,
    meldIdx: md.meldIdx,
    upgrade: !!md.upgrade,
  };
}

// calcClaimOptions 要求的签名是 SimpleTile (宽松的 type/value),
// lib 的强类型 Tile 是其子类型, 在此一次性桥接, 避免每家每牌新建闭包
const claimCanWin: (hand: SimpleTile[], meldCount: number) => boolean = (hand, meldCount) =>
  canWin(hand as Tile[], meldCount);
const claimTileKey: (t: SimpleTile) => string = (t) => tileKey(t as Tile);

// ---------------- 流程内核 ----------------

export class GameCore {
  private readonly host: GameHost;
  private readonly PHASE: GameProtocol['PHASE'];
  private readonly MSG: GameProtocol['MSG'];
  private readonly DICE_ORDER: number[];

  // ----- 一局状态 (两端原先各存一份, 现在只有这里一份) -----
  deck: Tile[] = [];
  /** 从前取 (发牌/正常摸牌) */
  dealCursor = 0;
  /** 从尾取 (杠后摸牌) */
  backCursor = 0;
  hands: Tile[][] = [[], [], [], []];
  /** 各家手牌张数 (= hands[s].length, 广播 handIdx 用) */
  handCounts: number[] = [0, 0, 0, 0];
  melds: Meld[][] = [[], [], [], []];
  discards: Tile[][] = [[], [], [], []];
  /**
   * 权威的"最后一次弃牌"。不能靠 discards.flat().at(-1) 推导 —— 那样取到的是
   * "座位号最大的那家最后一次弃牌", 而非时间上最近的一张; 只要最后出牌的不是
   * 座位号最大的那家, 重连后客户端的高亮箭头就会指错牌。
   */
  lastDiscard: LastDiscard | null = null;
  /**
   * 各家最近摸到的那张牌 id。超时自动代打时优先打这张 (摸切), 而不是随机挑一张:
   * 随机出牌会把刚摸进的听牌/胡牌张打掉, 对这个玩家是纯粹的损失。
   */
  lastDrawnTileId: (number | null)[] = [null, null, null, null];
  diceResults: Record<number, number[]> = {};
  diceCursor = 0;
  dealer = -1;
  currentTurn = -1;
  phase = '';
  gameOver = false;
  /** 发牌序列幂等锁: 进行中拒绝重入, 防双击/竞态导致双倍发牌 */
  dealing = false;
  /** 碰之后当前家只打不摸 */
  mustDiscardOnly = false;
  /**
   * 当前回合是否已真正进入可行动状态 (发牌完成 / 摸牌成功 / 碰后待出牌 / 杠后补牌)。
   * advanceTurn 会在延时摸牌窗口里先把 currentTurn 指向下一家, 但此时 turnReady=false:
   * 该家不得 DISCARD, 也不得自摸/暗杠/续杠; 直到 drawForSeat 成功才置 true。
   * 默认 true: 兼容直接注入 phase/currentTurn 驱动内核的单测与旧调用方。
   */
  turnReady = true;
  /** 回合代次: 每次回合状态推进 +1; 延时摸牌回调捕获它, 过期回调不得摸牌/发选项 */
  turnEpoch = 0;
  /** 当前行动者可出牌的服务器权威截止时刻 (epoch ms); 未就绪/无超时配置时为 null */
  turnDeadline: number | null = null;
  claim: ClaimState | null = null;
  /** 待续杠 (抢杠胡检查用): addKong 时若有人可胡这张牌, 先开认领窗口 */
  pendingKong: PendingKong | null = null;
  /** 最近一次杠后摸牌的座位 (杠上开花番判定; 出牌/回合推进后失效) */
  kongDrawSeat = -1;
  /**
   * 局数: 本次会话已开始的第几局 (startDicePhase 递增, 每洗一次牌算一局,
   * 连庄也算新一局)。newSession=true 的 resetRoundState 才会归零。
   * 圈风由此推导: 每四局一圈 (东/南/西/北)。
   */
  handNumber = 0;
  /**
   * 本场: 当前庄家连续坐庄的次数 (庄家胡牌或流局 +1, 闲家胡牌归零)。
   * 与 host 的 consecutiveDealerWins 是两回事 — 后者参与计分
   * (庄家连胡加番, 只统计胡牌), 本字段纯展示, 流局也累计。
   */
  honba = 0;
  /**
   * 上局结算得出的下局庄家 (连庄/轮庄目标)。
   * doWin / handleDraw 结算时写入; startDicePhase 的选庄环节优先沿用,
   * 骰子只在会话首局 (pendingNextDealer 为 null) 真正决定庄家。
   * 不要在 startDicePhase 里重投骰选庄: 那会覆盖 calcNextDealer 的结果,
   * README 宣称的连庄/轮庄规则随之失效。
   */
  pendingNextDealer: number | null = null;

  /** 规则开关 (host 未提供时用默认语义) */
  private get rules(): GameRules {
    return this.host.rules ?? { selfDrawPay: 'all', dealerContinue: true, drawPenaltyRounding: 'remainder-dealer' };
  }

  /** 当前出牌期限的权威剩余毫秒 (按发送时刻计); 无期限时返回 null */
  turnRemainingMs(now: number = Date.now()): number | null {
    if (this.turnDeadline == null) return null;
    return Math.max(0, this.turnDeadline - now);
  }

  /** 当前行动者进入可行动状态, 并重置本回合的出牌超时期限 (与 scheduleActionTimer 同源) */
  private markTurnReady(): void {
    this.turnReady = true;
    this.turnDeadline = this.host.timing.turnTimeout ? Date.now() + this.host.timing.turnTimeout : null;
  }

  /** 离开可行动状态 (延时摸牌窗口/认领窗口/结算/重置); 同时使在途的 advanceTurn 回调失效 */
  private invalidateTurn(): void {
    this.turnEpoch += 1;
    this.turnReady = false;
    this.turnDeadline = null;
  }

  constructor(host: GameHost) {
    this.host = host;
    this.PHASE = host.proto.PHASE;
    this.MSG = host.proto.MSG;
    this.DICE_ORDER = host.proto.DICE_ORDER;
    this.phase = this.PHASE.WAITING;
    // 这里只做纯字段初始化, **不调用任何 host 回调**。
    // 构造期间宿主对象往往还没构造完: 例如 engine 的 clearAutoTimers 会读
    // this.core, 而 new GameCore() 的返回值此刻尚未赋给 this.core, 直接抛
    // "Cannot read properties of undefined"。刷新牌堆这类无副作用的工作放在
    // 这里, 需要 host 参与的清理留给调用方显式调用 resetRoundState()。
    this.deck = buildDeck();
    this.backCursor = this.deck.length - 1;
  }

  // ============ 查询 ============

  /** 牌墙剩余张数。头尾游标交叉即 0 */
  wallRemaining(): number {
    return Math.max(0, this.backCursor - this.dealCursor + 1);
  }

  /** 自摸后可操作项 (自摸胡/暗杠/续杠) + 听牌提示 */
  computeSelfOptions(seat: number, opts: SelfOptionsOpts = {}): SelfOptions {
    // 听牌提示必须扣除场上可见牌 (弃牌 + 全部副露), 否则会提示"4 张全现"的绝张。
    // 调用方显式传 visibleCounts 时以调用方为准 (例如测试注入)。
    const visibleCounts = opts.visibleCounts ?? countVisibleTiles(this.discards, this.melds);
    return computeSelfOptionsPure(this.hands[seat], this.melds[seat] as unknown as LibMeld[], {
      ...opts,
      visibleCounts,
    });
  }

  /** 该家是否已摸到牌墙最后一张 (海底捞月判定) */
  isLastTileDrawn(): boolean {
    return this.dealCursor > this.backCursor;
  }

  /**
   * 圈/局/本场快照 (顶栏指示器数据源)。
   * 圈风: 每四局一圈, 东→南→西→北, 超过四圈循环 (休闲局不设终局)。
   */
  roundMeta(): { roundWind: string; handNumber: number; honba: number } {
    const WINDS = ['东', '南', '西', '北'];
    const idx = Math.floor((Math.max(1, this.handNumber) - 1) / 4) % 4;
    return { roundWind: WINDS[idx], handNumber: Math.max(1, this.handNumber), honba: this.honba };
  }

  /**
   * 完整重连/失步恢复状态包 (RECONNECT_STATE 的数据源)。
   * 读的全部是本核心字段, 因此收敛在 GameCore 而非 server/room.ts ——
   * 联机 (重连/顶替/SYNC) 与单机 (MSG.SYNC) 共用同一份, 不再各写一份。
   */
  buildReconnectState(seat: number): Record<string, unknown> {
    // 完整重连状态包 — 含 lastDiscardId/wallCursor/claim/selfOptions,
    // 让玩家在任何时候重连都能恢复正常对局
    // 用权威的 lastDiscard 记录, 不再用 discards.flat().at(-1) —— 后者取到的是
    // "座位号最大的那家最后弃的牌", 而非时间上最近的一张。
    const lastDisc = this.lastDiscard;
    const dealerDice = this.dealer >= 0 ? this.diceResults[this.dealer] : undefined;
    const isMyTurn = this.currentTurn === seat && this.phase === this.PHASE.PLAY && !this.gameOver;
    const now = Date.now();
    const actionable = isMyTurn && this.turnReady && !this.claim;
    const turnRemaining = actionable ? this.turnRemainingMs(now) : null;
    // NEW-001: 碰后 mustDiscardOnly=true 时只能用 DISCARD, 下一句 classifyClaimMsg
    // 会 ignore 自摸/暗杠/续杠; 重连包不得再计算并下发这些假选项 (UI 还原时不显示假按钮)。
    const canShowSelfOptions = actionable && !this.mustDiscardOnly;
    return {
      phase: this.phase,
      dealer: this.dealer,
      currentTurn: this.currentTurn,
      gameOver: this.gameOver,
      // 圈风/局数/本场 (顶栏指示器恢复)
      ...this.roundMeta(),
      diceResults: { ...this.diceResults },
      diceCursor: this.diceCursor,
      diceOrder: this.DICE_ORDER,
      // 各家手牌张数 (不暴露具体牌值, 仅用于布局)
      handCounts: this.hands.map((h) => h.length),
      // 自己的暗手牌 (重连后必须看到自己的牌)
      yourHand: this.hands[seat].map((t) => ({ id: t.id, type: t.type, value: t.value })),
      // 各家副露: 明副露公开; 暗杠仅牌主见牌面, 非牌主见背面 (R-02)
      melds: this.melds.map((ms) => ms.map((md) => viewMeldOut(md, seat))),
      discards: this.discards.map((arr) => arr.map((t) => ({ id: t.id, type: t.type, value: t.value }))),
      // 最后弃牌信息 (客户端高亮箭头用)
      lastDiscardId: lastDisc ? lastDisc.tile.id : null,
      lastDiscardBy: lastDisc ? lastDisc.seat : -1,
      // 牌墙游标 (让客户端知道牌墙消耗到哪了)
      wallCursor: this.dealCursor,
      wallBackCursor: this.backCursor,
      wallTotal: this.deck.length,
      // 骰子信息(让客户端重连时重排 wallTiles, 与服务端 dealCursor 对齐)
      dealerDiceSum: dealerDice ? dealerDice[0] + dealerDice[1] : null,
      dealerDiceMin: dealerDice ? Math.min(dealerDice[0], dealerDice[1]) : null,
      // 认领窗口详情 (让客户端恢复 CLAIM_OFFER 按钮)
      claimOffer:
        this.claim && this.claim.offers[seat]
          ? {
              tile: this.claim.tile,
              fromSeat: this.claim.fromSeat,
              options: this.claim.offers[seat],
              deadline: this.claim.deadline, // 使用 claim 对象存储的原始 deadline, 避免重连时重置
              remainingMs: Math.max(0, this.claim.deadline - now),
            }
          : null,
      // 自摸选项 (当前轮到自己、未在认领窗口、本回合已就绪且非碰后只能出牌时才重新计算)
      selfOptions: canShowSelfOptions ? this.computeSelfOptions(seat) : null,
      // 是否当前轮到自己
      isMyTurn,
      // 碰后必须先出牌 (服务器已在 CLAIM 校验, 此字段用于客户端提示)
      mustDiscardOnly: isMyTurn && this.mustDiscardOnly,
      // 当前出牌 action timer 的权威剩余毫秒 (仅轮到该座且可行动时为数值, 否则 null)
      turnRemainingMs: turnRemaining,
      // 自摸选项倒计时与出牌超时同源 (无 selfOptions / 无期限时为 null)
      selfOptionsRemainingMs: canShowSelfOptions ? turnRemaining : null,
    };
  }

  // ============ 一局生命周期 ============

  /**
   * 重置一局数据 (4 人到齐 / 再来一局 / 全员断线兜底 共用)。
   * 阶段一并回到 WAITING: 调用方曾各自补一句 phase = WAITING, 漏掉就会让
   * 服务器卡在非 WAITING 阶段、新玩家入座后不再自动开局。收敛到这里更稳。
   */
  resetRoundState(newSession = false): void {
    this.host.clearAutoTimers();
    this.phase = this.PHASE.WAITING;
    if (newSession) {
      // 新会话 (4 人到齐/全员断线重置): 圈局计数、本场、庄家全部归零,
      // 首局庄由骰子决定 (pendingNextDealer 清空)
      this.honba = 0;
      this.handNumber = 0;
      this.pendingNextDealer = null;
    } else {
      // 再来一局 (同一会话): 圈局延续; 本场与连庄目标由上局结算结果决定
      // (doWin/handleDraw 已维护 honba 与 pendingNextDealer), 不能在此清零 ——
      // 否则顶栏「本场」指示器跨局永远归零, 连庄规则形同虚设。
      // 规则开关关闭连庄时 (每局投骰定庄), 本场也无从累计, 归零。
      if (!this.rules.dealerContinue) this.honba = 0;
    }
    this.dealing = false; // 重开新局时复位发牌锁
    this.deck = buildDeck();
    this.dealCursor = 0;
    this.backCursor = this.deck.length - 1;
    this.handCounts = [0, 0, 0, 0];
    this.hands = [[], [], [], []];
    this.lastDrawnTileId = [null, null, null, null];
    this.melds = [[], [], [], []];
    this.discards = [[], [], [], []];
    this.lastDiscard = null;
    this.claim = null;
    this.mustDiscardOnly = false;
    this.turnReady = false;
    this.turnDeadline = null;
    this.turnEpoch += 1;
    this.gameOver = false;
    this.kongDrawSeat = -1;
    this.pendingKong = null;
    this.dealer = -1;
    this.currentTurn = -1;
    this.diceResults = {};
    this.diceCursor = 0;
    this.host.onRoundReset?.();
  }

  // ============ 骰子阶段 ============

  startDicePhase(): void {
    this.phase = this.PHASE.DICE;
    this.turnReady = false;
    this.turnDeadline = null;
    this.turnEpoch += 1;
    this.handNumber += 1; // 每洗一次牌算一局 (连庄也是新一局)
    this.diceResults = {};
    this.diceCursor = 0;
    this.broadcast({ type: this.MSG.PHASE, phase: this.PHASE.DICE, ...this.roundMeta() });
    // 第一个投骰子的: DICE_ORDER[0] = 东(3)
    const firstSeat = this.DICE_ORDER[0];
    this.broadcast({ type: this.MSG.DICE_TURN, seat: firstSeat });
    this.host.scheduleDiceTimer();
    this.host.onDiceTurn?.(firstSeat);
  }

  /** 某家投骰子 (玩家点击与超时自动代投共用) */
  rollDiceFor(seat: number): void {
    // 幂等守卫: 该座位已投过则忽略。协议层只挡"非当前骰位", 拦不住同一座位
    // 在 settle 窗口 (diceAnim+500ms) 内重复发送 ROLL_DICE —— nextDice 会被
    // 调度两次, 下一位玩家被跳过、diceResults 缺项污染选庄。
    if (this.diceResults[seat]) return;
    const a = 1 + Math.floor(Math.random() * 6);
    const b = 1 + Math.floor(Math.random() * 6);
    this.diceResults[seat] = [a, b];
    this.broadcast({ type: this.MSG.DICE_ROLL_START, seat });
    this.broadcast({ type: this.MSG.DICE_RESULT, seat, values: [a, b], sum: a + b });
    // 客户端收到 DICE_RESULT 后播放完整动画, 等动画播完 + 余量再进入下一位
    const settle = this.host.testMode ? 50 : this.host.timing.diceAnim + 500;
    this.host.schedule(() => this.nextDice(), settle);
  }

  nextDice(): void {
    this.diceCursor++;
    if (this.diceCursor >= this.DICE_ORDER.length) {
      // 选庄: 上局结算已知连庄/轮庄目标时直接沿用 (骰子仅定会话首局庄);
      // 规则开关关闭连庄 (dealerContinue=false) 时, 每局都按点数最高者定庄。
      // 不要在每局重投骰选庄: 与 README 的连庄条款及 WIN_BC 的 newDealer 广播矛盾。
      let best = -1;
      let bestSum = -1;
      for (const seat of this.DICE_ORDER) {
        const s = (this.diceResults[seat] || []).reduce((x, y) => x + y, 0);
        if (s > bestSum) {
          bestSum = s;
          best = seat;
        }
      }
      const byDice = this.rules.dealerContinue ? this.pendingNextDealer : null;
      const continued = byDice != null && byDice >= 0;
      this.dealer = continued ? byDice : best;
      if (continued) {
        this.host.log('info', 'game', '沿用上局结算庄家 (连庄/轮庄)', {
          dealer: this.dealer,
          diceBest: best,
          honba: this.honba,
        });
      }
      this.pendingNextDealer = null; // 只消费一次, 下局由新的结算结果决定
      this.phase = this.PHASE.DEAL;
      const dealerDice = this.diceResults[this.dealer] || [1, 1];
      const diceSum = dealerDice[0] + dealerDice[1];
      const diceMin = Math.min(dealerDice[0], dealerDice[1]);
      this.broadcast({
        type: this.MSG.PHASE,
        phase: this.PHASE.DEAL,
        dealer: this.dealer,
        diceSum,
        diceMin,
        ...this.roundMeta(),
      });
      this.host.scheduleDealTimer();
      this.host.onDealReady?.(this.dealer);
      return;
    }
    const nextSeat = this.DICE_ORDER[this.diceCursor];
    this.broadcast({ type: this.MSG.DICE_TURN, seat: nextSeat });
    this.host.scheduleDiceTimer();
    this.host.onDiceTurn?.(nextSeat);
  }

  // ============ 发牌阶段 ============

  /**
   * 发牌: 3 轮 × 4 张 × 4 家 (每人 12 张) + 第 4 轮跳牌 (庄 2 / 闲各 1)。
   * test=true 时用预置手牌 (host.buildTestDeck), 牌墙 = 剩余牌。
   * 第 4 轮的牌标记 jump:true, 客户端用 popWallTileJumpDeal 按跳牌顺序取牌。
   */
  runDealSequence(dealerSeat: number, test: boolean, scenario = 'default'): void {
    if (this.dealing) return; // 幂等: 进行中的发牌拒绝重入
    this.dealing = true;
    const order = playerOrderOf(dealerSeat); // [庄, 庄+1, 庄+2, 庄+3]
    const handIdx = [0, 0, 0, 0];

    const sequence: { seat: number; jump: boolean }[] = [];
    for (let r = 0; r < 3; r++) {
      for (const p of order) {
        for (let k = 0; k < 4; k++) sequence.push({ seat: p, jump: false });
      }
    }
    sequence.push({ seat: order[0], jump: true });
    sequence.push({ seat: order[0], jump: true });
    for (let k = 1; k < 4; k++) sequence.push({ seat: order[k], jump: true });

    // 两种模式取牌来源不同: 测试模式从预置手牌按发牌顺序取, 正常模式从牌墙取
    let takeTile: (seat: number) => Tile | null;
    if (test && this.host.buildTestDeck) {
      const { preHands, rest } = this.host.buildTestDeck(scenario);
      // preHands[0] 是庄家 (14 张); 庄家实际是 dealerSeat, 把"14 张那份"分给庄家
      this.hands = [[], [], [], []];
      this.hands[dealerSeat] = preHands[0].slice();
      order.slice(1).forEach((seat, idx) => {
        this.hands[seat] = preHands[idx + 1].slice();
      });
      for (let s = 0; s < 4; s++) this.handCounts[s] = this.hands[s].length;
      // 牌墙: rest 在前 (正常摸), 末尾留给杠后摸
      this.deck = rest.slice();
      this.dealCursor = 0;
      this.backCursor = this.deck.length - 1;
      const tileCursor = [0, 0, 0, 0];
      takeTile = (seat: number) => this.hands[seat][tileCursor[seat]++] ?? null;
    } else {
      takeTile = () => this.deck[this.dealCursor++] ?? null;
    }

    const step = this.host.testMode ? this.host.timing.dealStepFast : this.host.timing.dealStep;
    let i = 0;
    const dealNext = (): void => {
      if (i >= sequence.length) return this.finishDeal(order); // finishDeal 重置 dealing=false
      const { seat, jump } = sequence[i];
      const tile = takeTile(seat);
      if (!tile) {
        // 牌墙中途耗尽 (理论上不可能): 记录错误并直接完成发牌, 避免整局卡死
        this.host.log('error', 'game', '发牌中途牌墙耗尽', { dealt: i, total: sequence.length });
        return this.finishDeal(order); // finishDeal 内会重置 dealing=false
      }
      if (!test) {
        this.hands[seat].push(tile);
        this.handCounts[seat] = this.hands[seat].length;
      }
      // DEAL 消息按接收者过滤: 只有牌主收真实牌面与 id; 对手只收 { isBack: true }。
      // 不得给非牌主发 tile.id —— buildDeck 的 id 按牌面顺序生成, 带 id 等于泄漏暗手。
      const handIdxOfSeat = handIdx[seat];
      this.host.sendTileToAll(seat, (isOwner) => ({
        type: this.MSG.DEAL,
        tile: isOwner ? { id: tile.id, type: tile.type, value: tile.value } : { isBack: true },
        toSeat: seat,
        handIdx: handIdxOfSeat,
        faceUp: isOwner,
        jump: !!jump,
      }));
      handIdx[seat]++;
      i++;
      this.host.schedule(dealNext, step);
    };
    dealNext();
  }

  finishDeal(order: number[]): void {
    this.dealing = false; // 释放幂等锁, 在所有发牌路径终点都需调用
    this.currentTurn = order[0]; // 庄家先出
    this.phase = this.PHASE.PLAY;
    // RULE-06: 庄家第 14 张 (跳牌最后一张) 就是"刚摸到的那张"。写入后
    // server/timers.ts 与单机超时逻辑的摸切优先都能命中它。
    const dealerHand = this.hands[this.currentTurn] ?? [];
    this.lastDrawnTileId[this.currentTurn] = dealerHand.length ? (dealerHand[dealerHand.length - 1].id ?? null) : null;
    this.turnEpoch += 1;
    this.markTurnReady();
    this.broadcast({ type: this.MSG.DEAL_END });
    this.broadcast({
      type: this.MSG.PHASE,
      phase: this.PHASE.PLAY,
      turn: this.currentTurn,
      dealer: this.dealer,
      remainingMs: this.turnRemainingMs(),
      ...this.roundMeta(),
    });
    this.broadcast({
      type: this.MSG.TURN_CHANGE,
      seat: this.currentTurn,
      lastDiscardBy: -1,
      draw: false,
      wallRemaining: this.wallRemaining(),
      remainingMs: this.turnRemainingMs(),
    });
    this.sendSelfOptions(this.currentTurn);
    this.host.scheduleActionTimer(this.currentTurn);
    this.host.onTurnReady?.(this.currentTurn);
  }

  // ============ 摸牌 / 回合推进 ============

  drawForSeat(seat: number, fromBack: boolean): Tile | null {
    // 头尾游标交叉即牌墙耗尽 (正常摸 dealCursor++ 与杠后摸 backCursor-- 相遇),
    // 必须先于取牌判断, 否则会发出已被取走的重复牌
    if (this.dealCursor > this.backCursor) return null;
    const tile = fromBack ? this.deck[this.backCursor--] : this.deck[this.dealCursor++];
    if (!tile) {
      // 牌墙已空但游标尚未交叉 (测试牌堆等异常牌墙): 同样按耗尽处理
      return null;
    }
    this.hands[seat].push(tile);
    this.handCounts[seat] = this.hands[seat].length;
    this.lastDrawnTileId[seat] = tile.id ?? null;
    // DRAW_BC 消息按接收者过滤: 只有牌主收真实牌面与 id; 对手只收 { isBack: true }
    const handIdx = this.handCounts[seat] - 1;
    this.host.sendTileToAll(seat, (isOwner) => ({
      type: this.MSG.DRAW_BC,
      bySeat: seat,
      handIdx,
      tile: isOwner ? { id: tile.id, type: tile.type, value: tile.value } : { isBack: true },
      fromBack: !!fromBack,
    }));
    return tile;
  }

  /** 计算并下发某家"自摸后"可操作项; 无可操作也不听牌则不发 */
  sendSelfOptions(seat: number): void {
    if (this.gameOver) return;
    if (!this.host.isOccupied(seat)) return;
    // 认领窗口/延时摸牌窗口期间不得下发自摸选项 (旧 advanceTurn 回调并发路径)
    if (this.claim || !this.turnReady) return;
    const opts = this.computeSelfOptions(seat, { wantHints: this.host.wantsHints ? this.host.wantsHints(seat) : true });
    if (opts.canWin || opts.ckong.length || opts.addKong.length || opts.tenpaiHints) {
      // 带上闸门状态: 该家此时若 mustDiscardOnly=true, 协议层会忽略自摸/杠,
      // 日志里有这个字段才能区分"没选项"与"有选项但被闸门拦下"。
      this.host.log('debug', 'game', '下发自摸选项', { seat, mustDiscardOnly: this.mustDiscardOnly });
      // 自摸选项与出牌超时同源: 复用 turnDeadline (markTurnReady 设定),
      // 直接调用 sendSelfOptions 时兜底按当前时刻起算。
      if (this.turnDeadline == null && this.host.timing.turnTimeout) {
        this.turnDeadline = Date.now() + this.host.timing.turnTimeout;
      }
      const deadline = this.turnDeadline ?? 0;
      this.host.offerSelfOptions(seat, opts, deadline);
    }
  }

  /**
   * 正常推进到下一家: 下家摸一张, 再给自摸选项。
   * delay: 弃牌抛物线落桌后再停留约 1 秒, 让大家看清, 再给下家摸牌
   */
  advanceTurn(delay: number = this.host.timing.turnDelay): void {
    if (this.gameOver) return;
    this.claim = null;
    this.mustDiscardOnly = false;
    this.kongDrawSeat = -1;
    const next = (this.currentTurn + 1) % 4;
    this.currentTurn = next;
    // 先进入"等待摸牌"态: drawForSeat 成功前, 该家不得出牌/自摸/暗杠/续杠。
    // invalidateTurn 同时递增 turnEpoch, 让任何在途的旧 advanceTurn 回调立即过期。
    this.invalidateTurn();
    const epoch = this.turnEpoch;
    this.host.schedule(() => {
      // 三重失效守卫: 对局结束 / 回合已变 / 代次已变 (认领窗口、碰杠、重置都会 +1);
      // 另显式拒绝在认领窗口开启时摸牌/下发选项 (RULE-03 旧回调并发)。
      if (this.gameOver || this.currentTurn !== next || epoch !== this.turnEpoch || this.claim) return;
      // 断线玩家不再跳过回合, 而是走与超时相同的代打路径
      // (drawForSeat 广播给其他在线玩家可见, scheduleActionTimer 60s 后代打出牌),
      // 这样断线玩家的手牌数随回合同步推进, 重连后状态一致
      if (!this.host.isOccupied(next)) {
        this.host.log('warn', 'game', '下一家座位不存在, 跳过', { next });
        this.advanceTurn(20);
        return;
      }
      // 摸牌前先武装本回合出牌期限: TURN_CHANGE 与随后 SELF_OPTIONS 用同一个权威 deadline
      this.markTurnReady();
      this.broadcast({
        type: this.MSG.TURN_CHANGE,
        seat: next,
        lastDiscardBy: -1,
        draw: true,
        wallRemaining: this.wallRemaining(),
        remainingMs: this.turnRemainingMs(),
      });
      const drawn = this.drawForSeat(next, false);
      if (!drawn) {
        this.handleDraw();
        return;
      }
      this.sendSelfOptions(next);
      this.host.scheduleActionTimer(next);
      this.host.onTurnReady?.(next);
    }, delay);
  }

  // ============ 流局 ============

  /** 流局处理 — 牌墙空时广播 WIN_BC { seat: -1, draw: true }, 重置游戏 */
  handleDraw(): void {
    this.host.log('info', 'game', '牌墙已空, 流局');
    this.host.clearAutoTimers();
    this.gameOver = true;
    this.phase = this.PHASE.WAITING;
    this.invalidateTurn();
    // 流局听牌罚分 — 不听者各 -1 番, 听者平分
    const tenpaiResults = [false, false, false, false];
    for (let i = 0; i < 4; i++) {
      if (!this.host.isOccupied(i)) continue;
      try {
        const hand = this.hands[i];
        // 听牌长度随副露数变化: 零副露 13 张, 每多一个副露少 3 张。
        // 硬编码 13 会让所有碰/杠过的家一律被误判成"未听牌", 每次流局白扣 1 番。
        const waitLen = (4 - this.melds[i].length) * 3 + 1;
        if (hand.length === waitLen) {
          // R-03: 流局听牌判定必须扣除场上可见牌 (弃牌 + 全部副露),
          // 否则 4 张全现的绝张会被误判为仍在听, 错罚分。
          const visibleCounts = toTenpaiCounts(countVisibleTiles(this.discards, this.melds));
          tenpaiResults[i] = tenpai(hand, this.melds[i].length, visibleCounts).length > 0;
        }
      } catch {
        tenpaiResults[i] = false;
      }
    }
    // 只统计实际坐了人的座位。用 4 - listeners 会把空座位算成"不听牌者",
    // 与下面只给在场座位结算的循环不一致, 导致奖罚数额对不上。
    const listeners = tenpaiResults.filter((r, i) => r && this.host.isOccupied(i)).length;
    const nonListeners = tenpaiResults.filter((r, i) => !r && this.host.isOccupied(i)).length;
    if (listeners > 0 && nonListeners > 0) {
      // 不听者各 -1, 听者均分罚分总额 (nonListeners×penalty)。
      // —— 修复: 旧实现 floor 取整吞掉余数 (3 听 1 不听时 reward=floor(1/3)=0),
      // 罚分总额与奖分总额对不上账。现在余数从庄家起顺时针分给听牌者, 保证
      // Σ(罚) = Σ(奖) 严格守恒; 'round' 策略同理, 差额由顺位补偿/回收。
      const penalty = 1;
      const totalPenalty = nonListeners * penalty;
      const base =
        this.rules.drawPenaltyRounding === 'round'
          ? Math.round(totalPenalty / listeners)
          : Math.floor(totalPenalty / listeners);
      let remainder = totalPenalty - base * listeners; // 'round' 下可为负 (顺位回收)
      // 听牌座位按「庄家 → 顺时针」排序, 余数优先落在庄家 (国标惯例)
      const orderedTenpai: number[] = [];
      const startSeat = this.dealer >= 0 ? this.dealer : 0;
      for (let k = 0; k < 4; k++) {
        const s = (startSeat + k) % 4;
        if (tenpaiResults[s] && this.host.isOccupied(s)) orderedTenpai.push(s);
      }
      for (let i = 0; i < 4; i++) {
        if (!this.host.isOccupied(i)) continue;
        if (tenpaiResults[i]) {
          let extra = 0;
          const idx = orderedTenpai.indexOf(i);
          if (remainder > 0 && idx >= 0 && idx < remainder) extra = 1;
          else if (remainder < 0 && idx >= orderedTenpai.length + remainder) extra = -1;
          this.host.addScore(i, base + extra);
        } else {
          this.host.addScore(i, -penalty);
        }
      }
      this.host.log('info', 'game', '流局听牌罚分', {
        listeners,
        nonListeners,
        penalty,
        base,
        remainder,
        rounding: this.rules.drawPenaltyRounding,
      });
    }
    // 规则: 流局连庄 (dealer 不变), 本场 +1。规则开关关闭连庄时本场停用
    // (GameRules 契约: dealerContinue=false 则"连庄加番/本场一并停用")。
    // 记录连庄目标, RESTART 后 startDicePhase 直接沿用 (不再被重投骰覆盖)。
    if (this.rules.dealerContinue) this.honba += 1;
    this.pendingNextDealer = this.dealer;
    this.host.log('info', 'game', '连庄', { dealer: this.dealer, reason: '流局', honba: this.honba });
    this.broadcast({
      type: this.MSG.WIN_BC,
      seat: -1,
      tile: null,
      fromSeat: -1,
      selfDraw: false,
      draw: true,
      hands: snapshotHandsOut(this.hands),
      melds: snapshotMeldsOut(this.melds),
      newDealer: this.dealer,
      isRepeatDealer: true,
      score: null,
      scores: this.scoreSnapshot(),
      tenpai: tenpaiResults,
    });
    this.host.broadcastRoom();
    this.host.persistStats?.();
    this.broadcast({ type: this.MSG.PHASE, phase: this.PHASE.WAITING });
    this.host.onRoundEnd?.('draw');
  }

  // ============ 弃牌 + 认领窗口 ============

  /**
   * 弃牌后: 计算其余三家可认领项, 有则开窗口, 无则推进。
   * opts.robKong: 抢杠胡场景, 不检查 pong/kong (数学上其他玩家不可能还有这张牌)
   */
  openClaimWindow(tile: Tile, bySeat: number, opts?: { robKong?: boolean }): void {
    const offers: Record<number, string[]> = {}; // seat -> [options]
    for (let s = 0; s < 4; s++) {
      if (s === bySeat || !this.host.isOccupied(s)) continue;
      const opts_ = calcClaimOptions(this.hands[s], this.melds[s].length, tile, claimCanWin, claimTileKey);
      // robKong 场景: 仅保留 win, 过滤 pong/kong
      const filtered = opts?.robKong ? opts_.filter((o) => o === 'win') : opts_;
      if (filtered.length) offers[s] = filtered;
    }
    if (Object.keys(offers).length === 0) {
      this.advanceTurn();
      return;
    }
    // 认领窗口开启: 进入不可行动态并递增代次, 使在途的 advanceTurn 摸牌回调失效
    this.invalidateTurn();
    // 开认领窗口
    const deadline = Date.now() + this.host.timing.claimWindow;
    this.claim = { tile, fromSeat: bySeat, offers, responses: {}, timer: null, deadline };
    for (const sStr of Object.keys(offers)) {
      const s = +sStr;
      this.host.offerClaim(s, tile, bySeat, offers[s], deadline);
    }
    if (this.claim) {
      this.claim.timer = this.host.schedule(() => this.resolveClaims(), this.host.timing.claimWindow);
    }
  }

  resolveClaims(): void {
    if (!this.claim) return;
    const cur = this.claim;
    this.claim = null;
    if (cur.timer) {
      this.host.cancel(cur.timer);
      cur.timer = null;
    }
    // 裁决即开启新的回合代次: 旧 advanceTurn / 旧认领回调全部失效
    this.invalidateTurn();
    // 裁决胜者 (胡>杠>碰 优先级, 多家胡取顺时针最近)
    const result = resolveClaim({
      tile: cur.tile,
      fromSeat: cur.fromSeat,
      offers: cur.offers,
      responses: cur.responses,
    });
    const winner = result.winner;
    const winAction = result.winAction;
    if (winner < 0) {
      // 无人抢杠胡, 若有 pendingKong 则真正执行续杠
      if (this.pendingKong && this.pendingKong.kind === 'addKong') {
        const pk = this.pendingKong;
        this.pendingKong = null;
        // 抢杠胡窗口无人应答 → 续杠成立, 该家补牌后是正常摸打回合
        this.mustDiscardOnly = false;
        // 把临时放回手牌的牌再取出, 完成 addKong
        const one = this.takeFromHand(pk.seat, (t) => t.type === pk.value.type && t.value === pk.value.value, 1);
        if (one.length === 1) {
          pk.md.kind = 'kong';
          pk.md.tiles.push(one[0]);
          const mIdx = this.melds[pk.seat].indexOf(pk.md);
          this.currentTurn = pk.seat;
          this.markTurnReady();
          this.broadcast({
            type: this.MSG.MELD_BC,
            seat: pk.seat,
            kind: 'kong',
            tiles: pk.md.tiles,
            fromSeat: pk.md.fromSeat,
            meldIdx: mIdx,
            upgrade: true,
          });
          this.broadcast({
            type: this.MSG.TURN_CHANGE,
            seat: pk.seat,
            lastDiscardBy: -1,
            draw: false,
            wallRemaining: this.wallRemaining(),
            remainingMs: this.turnRemainingMs(),
          });
          this.kongDrawSeat = pk.seat;
          // 牌墙已空时必须立刻流局: 丢弃 drawForSeat 的返回值会让该家少一张牌,
          // 之后 canWin 再也匹配不上, 整局都带着损坏的手牌数继续打下去。
          if (!this.drawForSeat(pk.seat, true)) {
            this.handleDraw();
            return;
          }
          this.sendSelfOptions(pk.seat);
          this.host.scheduleActionTimer(pk.seat);
          this.host.onTurnReady?.(pk.seat);
          return;
        }
        // takeFromHand 失败 (状态污染 edge case) 时记错误并推进回合, 避免死局
        this.host.log('error', 'game', '续杠裁决异常: 手牌未找到目标牌, 回退推进', { seat: pk.seat });
        this.advanceTurn();
        return;
      }
      this.advanceTurn();
      return;
    }
    const tile = cur.tile;
    const fromSeat = cur.fromSeat;
    if (winAction === 'win') {
      // 认领窗口开启期间存在 pendingKong 即为抢杠胡
      this.doWin(winner, tile, fromSeat, false, {
        isRobKong: !!(this.pendingKong && this.pendingKong.kind === 'addKong'),
      });
      return;
    }
    if (winAction === 'kong') {
      // 明杠: 移 3 张同牌 + 弃牌 → 副露。
      // 杠后补牌即进入正常摸打回合, 碰留下的"只打不摸"闸门在此解除 ——
      // 否则该家的杠上开花/暗杠会被协议层静默忽略。
      this.mustDiscardOnly = false;
      this.removeClaimedDiscard(tile, fromSeat);
      const taken = this.takeFromHand(winner, (t) => tileKey(t) === tileKey(tile), 3);
      const tiles = taken.concat([tile]);
      this.melds[winner].push({ kind: 'kong', tiles, fromSeat });
      this.broadcast({
        type: this.MSG.MELD_BC,
        seat: winner,
        kind: 'kong',
        tiles,
        fromSeat,
        meldIdx: this.melds[winner].length - 1,
      });
      this.currentTurn = winner;
      this.markTurnReady();
      this.broadcast({
        type: this.MSG.TURN_CHANGE,
        seat: winner,
        lastDiscardBy: fromSeat,
        draw: false,
        wallRemaining: this.wallRemaining(),
        remainingMs: this.turnRemainingMs(),
      });
      this.kongDrawSeat = winner;
      // 同上: 牌墙已空时立刻流局, 不能让该家带着少一张牌的手继续打
      if (!this.drawForSeat(winner, true)) {
        this.handleDraw();
        return;
      }
      this.sendSelfOptions(winner); // 摸后可能再杠/自摸胡
      this.host.scheduleActionTimer(winner);
      this.host.onTurnReady?.(winner);
      return;
    }
    if (winAction === 'pong') {
      this.removeClaimedDiscard(tile, fromSeat);
      const taken = this.takeFromHand(winner, (t) => tileKey(t) === tileKey(tile), 2);
      const tiles = taken.concat([tile]);
      this.melds[winner].push({ kind: 'pong', tiles, fromSeat });
      this.broadcast({
        type: this.MSG.MELD_BC,
        seat: winner,
        kind: 'pong',
        tiles,
        fromSeat,
        meldIdx: this.melds[winner].length - 1,
      });
      this.currentTurn = winner;
      this.mustDiscardOnly = true;
      this.markTurnReady();
      // 碰后不摸, 直接打
      this.broadcast({
        type: this.MSG.TURN_CHANGE,
        seat: winner,
        lastDiscardBy: fromSeat,
        draw: false,
        mustDiscardOnly: true,
        wallRemaining: this.wallRemaining(),
        remainingMs: this.turnRemainingMs(),
      });
      this.host.scheduleActionTimer(winner);
      this.host.onTurnReady?.(winner);
    }
  }

  // ============ 出牌 ============

  /**
   * 从 hands[seat] 取走 n 张满足 pred 的牌, 返回取走的数组。
   * 从后往前取, 保证同一牌型内取到的都是最后摸进的那几张。
   */
  takeFromHand(seat: number, pred: (t: Tile) => boolean, n: number): Tile[] {
    const out: Tile[] = [];
    for (let i = this.hands[seat].length - 1; i >= 0 && out.length < n; i--) {
      if (pred(this.hands[seat][i])) {
        out.push(this.hands[seat].splice(i, 1)[0]);
      }
    }
    this.handCounts[seat] = this.hands[seat].length;
    return out;
  }

  /**
   * 出牌落地 (DISCARD 处理器与超时自动代打共用)。
   * tile 已从 hands[seat] 移除; 弃牌落点由客户端按 idx 自行计算, 服务端只发 idx。
   */
  performDiscard(seat: number, tile: Tile, auto: boolean): void {
    this.handCounts[seat] = this.hands[seat].length;
    // 弃牌即结束本回合可行动窗口: 认领窗口/延时摸牌期间 turnReady=false
    this.invalidateTurn();
    this.kongDrawSeat = -1;
    this.host.clearAutoTimers();
    this.host.log('info', 'game', auto ? '出牌 (超时自动代打)' : '出牌', {
      seat,
      tile: tile.type + '|' + tile.value,
    });
    const rec = { id: tile.id, type: tile.type, value: tile.value } as Tile;
    this.discards[seat].push(rec);
    this.lastDiscard = { seat, tile: rec };
    // 出牌后"刚摸到的牌"这一状态即失效, 否则下一次代打可能挑中一张已经打掉的牌
    if (this.lastDrawnTileId[seat] === tile.id) this.lastDrawnTileId[seat] = null;
    const idx = this.discards[seat].length - 1;
    this.broadcast({
      type: this.MSG.DISCARD_BC,
      tileId: tile.id,
      bySeat: seat,
      idx,
      faceUp: true,
      auto,
      tile: { id: tile.id, type: tile.type, value: tile.value },
    });
    // 进入认领窗口 (碰/杠/胡), 无人认领则推进下一家
    this.openClaimWindow(tile, seat);
  }

  // ============ 胡牌结算 ============

  /** 胡牌结算: 番数计算 + 连庄判定 + 累计计分 + 连庄加成 */
  doWin(seat: number, tile: Tile | null, fromSeat: number, selfDraw: boolean, winCtx: WinContext = {}): void {
    this.host.clearAutoTimers();
    if (this.claim && this.claim.timer) {
      this.host.cancel(this.claim.timer);
    }
    this.claim = null;
    this.pendingKong = null;
    // 庄家胡牌连庄, 否则下家成为新庄家
    const isDealerWin = seat === this.dealer;
    let score: ScoreOut | null = null;
    let bonusFan = 0; // 连庄加成番数
    let scoreError = false; // 算番异常时标记并按基准 1 番结算, 客户端显式提示
    let totalFan = 0; // 本局实际支付番数 (正常 = score.fan + bonusFan; 兜底 = 1)
    try {
      // 连庄加成: 庄家连续胡牌, 第 N+1 次额外 +N 番 (N=consecutiveDealerWins)。
      // 仅在连庄规则启用时有意义 —— 每局投骰定庄的配置下, 「庄家连续胡牌」不成立。
      if (this.rules.dealerContinue && isDealerWin && this.host.isOccupied(seat) && this.host.getDealerWins(seat) > 0) {
        bonusFan = this.host.getDealerWins(seat);
      }
      // RULE-08: 算番函数可经 host 注入 (仅测试/防御演练); 生产走 calcScore。
      const scoreFn = this.host.calcScore ?? calcScore;
      score = scoreFn({
        concealed: this.hands[seat],
        // melds[seat] 的 kind 是 string, lib 的 Meld.kind 是 MeldKind 联合类型,
        // 在协议层边界断言转换 (安全: kind 取值即 'pong'|'kong'|'ckong'|'addKong')
        melds: this.melds[seat] as unknown as LibMeld[],
        winTile: tile ?? undefined,
        selfDraw,
        isDealer: isDealerWin,
        lacksOneSuitBonus: true, // 雀局特有规则启用
        isAfterKong: !!winCtx.isAfterKong,
        isLastTile: !!winCtx.isLastTile,
        isRobKong: !!winCtx.isRobKong,
      });
      // 防御: 算番返回 null/非有限番数/负番/缺 breakdown 与抛异常同等处理,
      // 否则 score 为空时既不入账也不会被 catch 捕获。
      if (!score || !Number.isFinite(score.fan) || score.fan < 0 || !Array.isArray(score.breakdown)) {
        throw new Error('算番结果非法');
      }
      totalFan = score.fan + bonusFan;
      if (bonusFan > 0) {
        score.breakdown.push({
          name: '连庄加成',
          fan: bonusFan,
          reason: `连续 ${this.host.getDealerWins(seat)} 次庄家胡牌`,
        });
        score.fan = totalFan;
      }
    } catch (e: unknown) {
      this.host.log('error', 'game', '番数计算失败, 按基准 1 番结算', { err: (e as Error).message });
      score = { fan: 1, breakdown: [{ name: '结算异常', fan: 1, reason: '算番失败, 按基准 1 番计' }] };
      scoreError = true;
      // 兜底契约: 固定按基准 1 番入账 (不叠加连庄加成), score.fan 与实际支付同源。
      bonusFan = 0;
      totalFan = 1;
    }

    // R-04 无番拦截 (口径待产品最终确认, 代码注释与复盘报告同步写明):
    // 正常算番 (非 RULE-08 异常兜底) 时, 排除「庄家加成」「连庄加成」后, 结构/花色
    // 番合计为 0 的成形牌不构成有效胡牌。拦截在结算层之前: 不支付、不广播 WIN_BC、
    // 保留牌局, 仅向请求座位回错误。
    // 口径依据: README 番型表中「庄家加成」是座位身份加成而非独立成手番型; 国标/
    // 竞技口径要求有效手牌至少含 1 个牌型番。算番抛异常或返回非法结果走 RULE-08
    // 1 番兜底, 不参与本拦截。
    if (!scoreError) {
      const qualifyingFan = score.breakdown
        .filter((b) => b.name !== '庄家' && b.name !== '连庄加成')
        .reduce((acc, b) => acc + b.fan, 0);
      if (qualifyingFan <= 0) {
        this.host.log('info', 'game', '无番胡牌被拦截, 不结算', { seat, selfDraw, fromSeat });
        this.host.sendToSeat(seat, { type: this.MSG.ERROR, msg: '无番胡牌, 无效' });
        // 回滚: 未进入结算态, 保持 PLAY 可行动态 (认领窗口已在前面清理)。
        this.gameOver = false;
        this.phase = this.PHASE.PLAY;
        this.invalidateTurn();
        return;
      }
    }

    // 进入结算态: 一局结束, 阶段回到 WAITING (与流局对齐)。
    this.gameOver = true;
    this.phase = this.PHASE.WAITING;
    this.invalidateTurn();

    // ==== 支付 (与算番解耦, 无论正常算番还是异常兜底都在此处统一入账) ====
    // 旧实现把 addScore 写在 try 内, calcScore 抛错时 catch 只改了 score 而没有入账,
    // 出现 WIN_BC 宣称 1 番但账本无人支付 (RULE-08)。现在支付永远执行。
    // 累计计分 (零和守恒): 先算各 payer 的支付额, 胡牌者收「实际支付总额」。
    // 自摸与点炮必须共用同一口径: 若自摸让胡牌者 +N、三家各 −N, 每次自摸
    // 都会凭空多出 2N, 记分台账静默失真。
    if (score && this.host.isOccupied(seat)) {
      let income = 0;
      if (!selfDraw && fromSeat >= 0 && this.host.isOccupied(fromSeat)) {
        // 点炮: 点炮者付全部番数
        this.host.addScore(fromSeat, -totalFan);
        income = totalFan;
      } else if (selfDraw) {
        // 自摸: 三家按规则语义分摊, 胡牌者收三家实付之和 (守恒)
        const payers: number[] = [];
        for (let s = 0; s < 4; s++) {
          if (s !== seat && this.host.isOccupied(s)) payers.push(s);
        }
        if (this.rules.selfDrawPay === 'split' && payers.length > 0) {
          // 'split': 三家共付 totalFan, 均摊 + 余数按庄家起顺时针补齐
          const base = Math.floor(totalFan / payers.length);
          let rem = totalFan - base * payers.length;
          for (const p of payers) {
            const pay = base + (rem-- > 0 ? 1 : 0);
            this.host.addScore(p, -pay);
            income += pay;
          }
        } else {
          // 'all' (默认, 传统): 三家各付全额
          for (const p of payers) {
            this.host.addScore(p, -totalFan);
            income += totalFan;
          }
        }
      }
      this.host.addScore(seat, income);
    }
    // 更新连庄计数: 庄家胡牌则 +1, 否则清零
    // (consecutiveDealerWins 参与计分 —— 庄家连胡加番, 只统计胡牌;
    //  展示用的 honba 在此一并维护: 庄家胡牌连庄 +1, 闲家胡牌归零)
    if (isDealerWin && this.host.isOccupied(seat)) {
      this.host.addDealerWin(seat);
      // 本场随连庄规则开关: dealerContinue=false 时停用 (不再累计)
      if (this.rules.dealerContinue) this.honba += 1;
    } else {
      if (this.host.isOccupied(this.dealer) && this.host.getDealerWins(this.dealer) > 0) {
        this.host.clearDealerWins(this.dealer);
      }
      this.honba = 0;
    }
    const prevDealer = this.dealer;
    this.dealer = calcNextDealer({ winner: seat, isDraw: false, currentDealer: prevDealer });
    // 记录下局庄家目标: RESTART 后 startDicePhase 直接沿用 (骰子仅定会话首局庄)。
    // 规则开关关闭连庄时仍照常广播 newDealer 供客户端展示, 但下局选庄不消费它。
    this.pendingNextDealer = this.dealer;
    if (this.dealer === prevDealer) {
      this.host.log('info', 'game', '连庄', {
        dealer: this.dealer,
        reason: '庄家胡牌',
        consecutiveWins: this.host.isOccupied(this.dealer) ? this.host.getDealerWins(this.dealer) : 0,
      });
    } else {
      this.host.log('info', 'game', '换庄', { from: prevDealer, to: this.dealer });
    }
    this.host.log('info', 'game', '胡牌', {
      winner: seat,
      selfDraw,
      fromSeat: selfDraw ? null : fromSeat,
      winningTile: tile ? tile.type + '|' + tile.value : null,
      fan: score ? score.fan : null,
      newDealer: this.dealer,
    });
    this.broadcast({
      type: this.MSG.WIN_BC,
      seat,
      tile,
      fromSeat,
      selfDraw,
      hands: snapshotHandsOut(this.hands),
      melds: snapshotMeldsOut(this.melds),
      score,
      scoreError,
      newDealer: this.dealer,
      isRepeatDealer: this.dealer === prevDealer,
      // 累计计分快照 (让客户端显示当前各家总分)
      scores: this.scoreSnapshot(),
    });
    // 胡牌后广播房间状态, 同步累计计分到所有客户端
    this.host.broadcastRoom();
    // 胡牌结算后立即保存各家计分, 防止后续清座时丢失
    this.host.persistStats?.();
    // 阶段回到 WAITING (与流局对齐): 客户端顶栏据此显示"等待"并隐藏出牌行。
    // 必须放在 WIN_BC/broadcastRoom 之后 —— 先发 PHASE 会让客户端先切"等待"
    // 再收到结算消息, 阶段 UI 与结算弹层状态会短暂互相覆盖。
    this.broadcast({ type: this.MSG.PHASE, phase: this.PHASE.WAITING });
    this.host.onRoundEnd?.('win');
  }

  // ============ 暗杠 / 续杠 ============

  /** 统一处理暗杠 / 续杠: kind 为 'ckong' 或 'addKong', value 是目标牌 */
  doKong(seat: number, kind: string, value: Tile): boolean {
    if (kind === 'ckong') {
      // 先校验后取牌: takeFromHand 是原地 splice, 失败路径一旦已经取走牌就
      // 无法回滚 —— 畸形/越权 CLAIM 会让权威手牌静默少 1~3 张, 该家此后
      // 再也凑不出合法牌型。这里必须先确认"恰好 4 张"再动手。
      if ((countMap(this.hands[seat])[tileKey(value)] ?? 0) !== 4) return false;
      const taken = this.takeFromHand(seat, (t) => t.type === value.type && t.value === value.value, 4);
      if (taken.length !== 4) return false;
      this.melds[seat].push({ kind: 'ckong', tiles: taken, fromSeat: seat });
      // 杠后补牌即恢复为正常摸打回合: 碰留下的"只打不摸"闸门必须在这里解除,
      // 否则该家的自摸胡/暗杠会被 classifyClaimMsg 静默忽略 (杠上开花失效)。
      this.mustDiscardOnly = false;
      this.invalidateTurn();
      const mIdx = this.melds[seat].length - 1;
      // R-02: 暗杠 MELD_BC 按接收者过滤 —— 牌主收真实牌面/id, 非牌主只收背面,
      // 不得把暗杠四张牌值明文广播给对手。
      this.host.sendTileToAll(seat, (isOwner) => ({
        type: this.MSG.MELD_BC,
        seat,
        kind: 'ckong',
        tiles: isOwner
          ? taken.map((t) => ({ id: t.id, type: t.type, value: t.value }))
          : taken.map(() => ({ isBack: true })),
        fromSeat: seat,
        meldIdx: mIdx,
      }));
      this.markTurnReady();
      this.broadcast({
        type: this.MSG.TURN_CHANGE,
        seat,
        lastDiscardBy: -1,
        draw: false,
        wallRemaining: this.wallRemaining(),
        remainingMs: this.turnRemainingMs(),
      });
      this.kongDrawSeat = seat;
      // 牌墙已空时立刻流局, 不能带着少一张牌的手继续打
      if (!this.drawForSeat(seat, true)) {
        this.handleDraw();
        return true;
      }
      this.sendSelfOptions(seat);
      this.host.scheduleActionTimer(seat);
      this.host.onTurnReady?.(seat);
      return true;
    }
    if (kind === 'addKong') {
      // 同上: 碰副露与手中那张牌都必须先校验存在, 再取牌
      const md = this.melds[seat].find(
        (x) => x.kind === 'pong' && x.tiles[0].type === value.type && x.tiles[0].value === value.value
      );
      if (!md || (countMap(this.hands[seat])[tileKey(value)] ?? 0) < 1) return false;
      const one = this.takeFromHand(seat, (t) => t.type === value.type && t.value === value.value, 1);
      if (one.length !== 1) return false;
      // 续杠同样解除碰后闸门 (抢杠胡窗口期间该标志不参与判定,
      // pendingKong 完成分支会再次复位)
      this.mustDiscardOnly = false;
      this.invalidateTurn();

      // 抢杠胡检查 — 续杠前先检查其他玩家是否能胡这张牌。
      // 若有人能胡, 开认领窗口让其他玩家选择抢杠胡; 无人胡才执行续杠。
      // R-06: 抢杠胡广播/结算必须携带真实 tile (type/value/id), 不再用 id=-1 占位牌,
      // 否则回放/台账按 id 关联牌面时拿到占位值。one[0] 即从手牌取出的真实杠牌。
      const tileForClaim: Tile = one[0];
      let canRobKong = false;
      for (let s = 0; s < 4; s++) {
        if (s === seat || !this.host.isOccupied(s)) continue;
        // 模拟: 该玩家手里加上这张牌能否胡
        if (canWin(this.hands[s].concat([tileForClaim]), this.melds[s].length)) {
          canRobKong = true;
          break;
        }
      }
      if (canRobKong) {
        // 把这张牌放回手牌, 开认领窗口 (其他玩家可选 win 抢杠胡 或 pass)
        this.hands[seat].push(one[0]);
        this.handCounts[seat] = this.hands[seat].length;
        // 暂存续杠意图, 等认领窗口结束 (resolveClaims) 决定是否继续续杠
        this.pendingKong = { seat, kind: 'addKong', value, md };
        this.openClaimWindow(tileForClaim, seat, { robKong: true });
        return true;
      }

      md.kind = 'kong';
      md.tiles.push(one[0]);
      const mIdx = this.melds[seat].indexOf(md);
      this.broadcast({
        type: this.MSG.MELD_BC,
        seat,
        kind: 'kong',
        tiles: md.tiles,
        fromSeat: md.fromSeat,
        meldIdx: mIdx,
        upgrade: true,
      });
      this.markTurnReady();
      this.broadcast({
        type: this.MSG.TURN_CHANGE,
        seat,
        lastDiscardBy: -1,
        draw: false,
        wallRemaining: this.wallRemaining(),
        remainingMs: this.turnRemainingMs(),
      });
      this.kongDrawSeat = seat;
      if (!this.drawForSeat(seat, true)) {
        this.handleDraw();
        return true;
      }
      this.sendSelfOptions(seat);
      this.host.scheduleActionTimer(seat);
      this.host.onTurnReady?.(seat);
      return true;
    }
    return false;
  }

  // ============ 内部工具 ============

  /**
   * 被认领的弃牌从弃牌堆移除。
   *
   * 客户端在 MELD_BC 时会把该牌从本地弃牌堆删掉 (避免同一张牌同时出现在
   * 弃牌区与副露区); 服务端若保留, 重连/失步恢复下发的 discards 会把它重新
   * 画回弃牌区 —— "幽灵牌", 且弃牌落点 idx 会把被吃牌计入后产生空洞。
   * 因此两端必须以服务端这份为唯一口径: 认领成立即从 discards 删除。
   */
  private removeClaimedDiscard(tile: Tile, fromSeat: number): void {
    const arr = this.discards[fromSeat];
    const idx = arr.findIndex((t) => t.id === tile.id);
    if (idx >= 0) arr.splice(idx, 1);
    // lastDiscard 指向的牌已被吃走: 回退到该家上一张 (没有则置空),
    // 否则重连后高亮箭头会指向一张已经不在弃牌区的牌。
    if (this.lastDiscard && this.lastDiscard.tile.id === tile.id) {
      this.lastDiscard = arr.length ? { seat: fromSeat, tile: arr[arr.length - 1] } : null;
    }
  }

  private broadcast(msg: object): void {
    this.host.broadcast(msg);
  }

  /** 各家累计计分快照 (空座位记 0) */
  scoreSnapshot(): number[] {
    return [0, 1, 2, 3].map((s) => (this.host.isOccupied(s) ? this.host.getScore(s) : 0));
  }
}

// 本模块只为 WaitTile 的类型引用保留导出别名, 避免调用方再从 mahjong.ts 单独取
export type { Tile, WaitTile };

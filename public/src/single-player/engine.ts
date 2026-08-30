// ============================================================
// single-player/engine.ts — 本地单机引擎 (无 WebSocket)
// ============================================================
// 在浏览器内进程运行。与 server.ts 共用同一套权威流程实现:
// 一局的所有状态机与规则流转都在 lib/game-core.ts 的 GameCore 里,
// 本文件只负责两件事:
//   1. 把 GameCore 需要的 I/O 接成本地实现 (消息直接回调给客户端、setTimeout 定时)
//   2. 驱动 3 个 AI bot (投骰 / 发牌 / 出牌 / 认领 / 自摸 / 续杠 / 再来一局)
//
// 以前这里逐行复制了 server.ts 的 21 个流程函数, 是 fork 而非复用。那份副本
// 已经出过一次真实缺陷: computeSelfOptions 把胡牌手牌长度写死成 14 / 13,
// 只在零副露时成立, 碰/杠之后单机模式永远判不出自摸胡。现在两端共用
// GameCore, 任何单点修复都会同时生效于联机与单机。
//
// '/lib/*.ts' 是绝对 URL 而非相对路径。原因: vite root=public/, 跨出 root 的
// 相对 import 在 vite build 时会被当成外部 URL 而不打包, 运行时浏览器 fetch
// '/lib/mahjong.ts' 却找不到 public/lib/。故由 server/static.ts 提供 /lib/ 路由
// 映射到项目根 lib/, 并由 vite.config.mjs 的 serveLibInDev 插件让 npm run dev
// 也能 serve; 同时这些路径须列入 vite 的 rollupOptions.external。
//
// 注: /proto/ 走相对路径 —— 它在 public/ 内, 无需外部路由。
// ------------------------------------------------------------
import { canWin, tenpai, tileKey, type Tile, type WaitTile } from '/lib/mahjong.ts';
import type { ClaimResponse } from '/lib/game-flow.ts';
import { validateDiscard } from '/lib/game-flow.ts';
import { GameCore, type GameHost, type GameProtocol, type GameTiming, type Meld } from '/lib/game-core.ts';
// 相对路径而非 '/proto/protocol.mjs': 根绝对路径在浏览器可用 (由 server/static.ts
// 从 public/ 提供), 但在 Node 下会解析到文件系统根目录, 让本模块无法被测试导入。
import { DICE_ORDER, PHASE, MSG } from '../../proto/protocol.mjs';

// AI 名字 (座位 1/2/3, 人类固定座位 0)
const AI_NAMES = ['西风居士', '北辰道长', '东岭先生'];

// 本地节奏 (毫秒): 比联机略慢, 给玩家观察时间
const LOCAL_TIMING = {
  dealStep: 80, // 发牌每张间隔
  diceAnim: 1700, // 骰子动画时长 (匹配客户端)
  turnDelay: 950, // 弃牌后到下一家摸牌的间隔
  claimWindow: 6000, // 认领窗口时长
  aiThinkMin: 600, // AI 最少思考时间
  aiThinkMax: 1300, // AI 最多思考时间
  aiClaimDelay: 900, // AI 认领决策延迟
  aiRestartDelay: 400, // AI 再来一局准备延迟
};

class LocalEngine {
  // ----- 一局状态全部持有在 GameCore 里 (与联机服务端同一实现) -----
  private readonly core: GameCore;

  // ----- 单机特有的房间级状态 -----
  // 座位/玩家信息
  private readonly humanSeat: number;
  private readonly seatNames: string[] = ['', '', '', ''];
  private readonly onMessage: (msg: any) => void;
  private readonly scores = [0, 0, 0, 0];
  private readonly consecutiveDealerWins = [0, 0, 0, 0];
  private readonly restartReady = new Set<number>();
  private lastWinBcSnapshot: object | null = null;
  private msgSeq = 0;

  constructor(yourSeat: number, yourName: string, onMessage: (msg: any) => void) {
    this.humanSeat = yourSeat;
    this.onMessage = onMessage;

    // 构造 4 家座位: 人类在 yourSeat, 其余 3 个 AI 占位
    let aiIdx = 0;
    for (let i = 0; i < 4; i++) {
      this.seatNames[i] = i === yourSeat ? yourName : AI_NAMES[aiIdx++];
    }

    this.core = new GameCore(this.makeHost());

    // 模拟"4 人到齐"自动开局的流程: 先发 WELCOME, 短延迟后进入骰子阶段
    setTimeout(() => {
      this.emit({
        type: MSG.WELCOME,
        yourSeat,
        roomSeats: this.roomSeatList(),
        seatToken: 'local-single-player',
      });
      this.emit({ type: MSG.ROOM_STATE, seats: this.roomSeatList() });
      // 4 人到齐 → 重置一局数据 + 进入骰子阶段 (与 server.ts joinNew 流程一致)
      setTimeout(() => {
        this.core.resetRoundState();
        this.core.startDicePhase();
      }, 400);
    }, 60);
  }

  // ============ GameHost: 把 GameCore 的 I/O 接成本地实现 ============

  private makeHost(): GameHost {
    const proto: GameProtocol = { PHASE, MSG, DICE_ORDER };
    const timing: GameTiming = {
      diceAnim: LOCAL_TIMING.diceAnim,
      claimWindow: LOCAL_TIMING.claimWindow,
      turnDelay: LOCAL_TIMING.turnDelay,
      dealStep: LOCAL_TIMING.dealStep,
      // 单机没有测试模式, 快慢两档同值
      dealStepFast: LOCAL_TIMING.dealStep,
    };

    return {
      proto,
      timing,
      testMode: false,

      // --- 座位查询与计分 (单机 4 家恒满) ---
      isOccupied: () => true,
      seatName: (seat) => this.seatNames[seat],
      getScore: (seat) => this.scores[seat],
      addScore: (seat, delta) => {
        this.scores[seat] += delta;
      },
      getDealerWins: (seat) => this.consecutiveDealerWins[seat],
      addDealerWin: (seat) => {
        this.consecutiveDealerWins[seat] += 1;
      },
      clearDealerWins: (seat) => {
        this.consecutiveDealerWins[seat] = 0;
      },

      // --- 消息出口: 单机只有一个接收者 (人类座位) ---
      broadcast: (msg) => this.emit(msg),
      broadcastRoom: () => this.emit({ type: MSG.ROOM_STATE, seats: this.roomSeatList() }),
      sendToSeat: (_seat, msg) => this.emit(msg),
      // 发牌/摸牌的按接收者过滤: 单机只发给人类, isOwner 取决于是不是人类自己
      sendTileToAll: (ownerSeat, build) => this.emit(build(ownerSeat === this.humanSeat)),
      offerClaim: (seat, tile, fromSeat, options, deadline) => {
        // 只邀请人类点按钮; AI 走内部决策
        if (seat === this.humanSeat) {
          this.emit({ type: MSG.CLAIM_OFFER, tile, fromSeat, options, deadline });
        } else {
          this.aiDecideClaim(seat, options, tile, fromSeat);
        }
      },
      offerSelfOptions: (seat, opts) => {
        if (seat === this.humanSeat) this.emit({ type: MSG.SELF_OPTIONS, ...opts });
      },

      // --- 定时器: 单机直接 setTimeout, 无自动代打 ---
      schedule: (fn, ms) => setTimeout(fn, ms) as unknown as number,
      cancel: (handle) => clearTimeout(handle as number),
      clearAutoTimers: () => this.clearClaimTimer(),
      scheduleActionTimer: () => {},
      scheduleDiceTimer: () => {},
      scheduleDealTimer: () => {},

      // --- 日志: 单机静默常规流程, 只留 warn/error 便于排查 ---
      log: (level, tag, msg, meta) => {
        if (level === 'info' || level === 'debug') return;
        console[level === 'error' ? 'error' : 'warn'](`[single-player] [${tag}] ${msg}`, meta ?? '');
      },

      // --- 生命周期钩子: 这些钩子就是"AI 驱动器" ---
      onRoundReset: () => {
        this.restartReady.clear();
        this.lastWinBcSnapshot = null;
      },
      onDiceTurn: () => this.maybeAiRollDice(),
      onDealReady: () => this.maybeAiStartDeal(),
      onTurnReady: (seat) => {
        if (seat !== this.humanSeat) this.maybeAiActAfterDraw();
      },
      onRoundEnd: () => this.maybeAiRestart(),
    };
  }

  // ============ 本地消息派发 ============

  private roomSeatList() {
    return this.seatNames.map((name, i) => ({
      seat: i,
      name,
      ready: true,
      disconnected: false,
      score: this.scores[i],
    }));
  }

  private emit(msg: object) {
    const msgWithSeq = { ...(msg as Record<string, unknown>), seq: ++this.msgSeq };
    // 缓存 winBc 快照 (与 server 行为对齐, 虽然单机不需要重连)
    const m = msg as Record<string, unknown>;
    if (m.type === MSG.WIN_BC) this.lastWinBcSnapshot = msg;
    if (m.type === MSG.PHASE && (m.phase === PHASE.DICE || m.phase === PHASE.DEAL)) {
      this.lastWinBcSnapshot = null;
    }
    // 同步派发: 直接调用 onMessage (handleServer), 避免 setTimeout(0) 队列堵塞
    // 单机模式无 WebSocket 异步特性, 同步派发既快又简单
    // 注: 客户端 handleServer -> 各 onXxx 处理器均为纯渲染, 不会回调 engine,
    // 故不会递归爆栈。engine 的 emit 链都是单向的 (engine -> client)。
    this.onMessage(msgWithSeq);
  }

  private clearClaimTimer() {
    const claim = this.core.claim;
    if (claim && claim.timer) {
      clearTimeout(claim.timer as number);
      claim.timer = null;
    }
  }

  // ============ AI: 骰子 / 发牌 ============

  private maybeAiRollDice() {
    if (this.core.phase !== PHASE.DICE) return;
    if (this.core.diceCursor >= DICE_ORDER.length) return;
    const seat = DICE_ORDER[this.core.diceCursor];
    if (seat === this.humanSeat) return; // 人类需手动投
    const delay = randInt(LOCAL_TIMING.aiThinkMin, LOCAL_TIMING.aiThinkMax);
    setTimeout(() => {
      // 二次校验: 防止期间状态已变 (理论上不会)
      if (this.core.phase !== PHASE.DICE || this.core.diceCursor >= DICE_ORDER.length) return;
      if (DICE_ORDER[this.core.diceCursor] !== seat) return;
      this.core.rollDiceFor(seat);
    }, delay);
  }

  private maybeAiStartDeal() {
    if (this.core.phase !== PHASE.DEAL) return;
    if (this.core.dealing) return;
    if (this.core.dealer === this.humanSeat) return; // 人类庄家需手动点发牌
    const delay = randInt(LOCAL_TIMING.aiThinkMin, LOCAL_TIMING.aiThinkMax);
    setTimeout(() => {
      if (this.core.phase !== PHASE.DEAL || this.core.dealing) return;
      this.core.runDealSequence(this.core.dealer, false);
    }, delay);
  }

  // ============ AI: 摸牌后行动 ============

  private isAiSeat(seat: number): boolean {
    return seat !== this.humanSeat;
  }

  // AI 在轮到自己出牌后, 选择: 自摸胡 / 暗杠 / 续杠 / 出牌
  private maybeAiActAfterDraw() {
    if (this.core.gameOver || this.core.phase !== PHASE.PLAY) return;
    const seat = this.core.currentTurn;
    if (seat === this.humanSeat) return;
    const delay = randInt(LOCAL_TIMING.aiThinkMin, LOCAL_TIMING.aiThinkMax);
    setTimeout(() => {
      if (this.core.gameOver || this.core.phase !== PHASE.PLAY || this.core.currentTurn !== seat) return;
      const opts = this.core.computeSelfOptions(seat);
      // 1) 自摸胡优先
      if (opts.canWin) {
        this.aiSelfWin(seat);
        return;
      }
      // 2) 暗杠 (概率 60%)
      if (opts.ckong.length > 0 && Math.random() < 0.6) {
        const v = opts.ckong[Math.floor(Math.random() * opts.ckong.length)];
        this.core.doKong(seat, 'ckong', { id: -1, type: v.type as any, value: v.value as any });
        return;
      }
      // 3) 续杠 (概率 50%)
      if (opts.addKong.length > 0 && Math.random() < 0.5) {
        const v = opts.addKong[Math.floor(Math.random() * opts.addKong.length)];
        this.core.doKong(seat, 'addKong', { id: -1, type: v.type as any, value: v.value as any });
        return;
      }
      // 4) 出牌
      this.aiDiscard(seat);
    }, delay);
  }

  private aiSelfWin(seat: number) {
    if (this.core.gameOver) return;
    this.core.doWin(seat, null, -1, true, {
      isAfterKong: seat === this.core.kongDrawSeat,
      isLastTile: this.core.isLastTileDrawn(),
    });
  }

  private aiDiscard(seat: number) {
    const hand = this.core.hands[seat];
    if (!hand.length) return;
    // 选择要打出的牌 (AI 策略: 见 aiPickDiscard)
    const tile = aiPickDiscard(hand, this.core.melds[seat]);
    // 从手牌移除并执行
    const idx = this.core.hands[seat].findIndex((t) => t.id === tile.id);
    if (idx < 0) return;
    const removed = this.core.hands[seat].splice(idx, 1)[0];
    this.core.performDiscard(seat, removed, true);
  }

  // AI 决策认领 (碰/杠/胡/pass)
  private aiDecideClaim(seat: number, options: string[], tile: Tile, fromSeat: number) {
    const delay = randInt(LOCAL_TIMING.aiThinkMin, LOCAL_TIMING.aiClaimDelay);
    setTimeout(() => {
      const claim = this.core.claim;
      if (!claim || claim.fromSeat !== fromSeat) return; // 窗口已关闭
      if (!claim.offers[seat]) return; // 不再可认领
      let action: 'win' | 'kong' | 'pong' | 'pass' = 'pass';
      if (options.includes('win')) {
        action = 'win'; // 能胡必胡
      } else if (options.includes('kong')) {
        action = Math.random() < 0.8 ? 'kong' : 'pass';
      } else if (options.includes('pong')) {
        action = Math.random() < 0.45 ? 'pong' : 'pass';
      }
      claim.responses[seat] = { action, value: undefined };
      // 所有可认领者都已响应 → 立即裁决
      const allAnswered = Object.keys(claim.offers).every((s) => claim.responses[+s]);
      if (allAnswered) this.core.resolveClaims();
    }, delay);
  }

  // AI 自动准备再来一局
  private maybeAiRestart() {
    if (!this.core.gameOver) return;
    const delay = LOCAL_TIMING.aiRestartDelay + Math.random() * 600;
    setTimeout(() => {
      if (!this.core.gameOver) return;
      // 给所有 AI 座位打上准备标记
      for (let s = 0; s < 4; s++) {
        if (s === this.humanSeat) continue;
        if (!this.restartReady.has(s)) {
          this.restartReady.add(s);
        }
      }
      this.emit({
        type: MSG.RESTART_PROGRESS,
        ready: [...this.restartReady],
        total: 4,
      });
      // 如果人类也准备了, 立即开新局
      if (this.restartReady.size >= 4) {
        this.startNewRound();
      }
    }, delay);
  }

  private startNewRound() {
    this.core.resetRoundState();
    setTimeout(() => this.core.startDicePhase(), 300);
  }

  // ============ C→S 消息入口 (network.ts 调用) ============

  send(m: Record<string, unknown>) {
    try {
      this.handleMessage(m);
    } catch (e: unknown) {
      console.error('[single-player] 消息处理异常', { type: m.type, err: (e as Error).message });
      this.emit({ type: MSG.ERROR, msg: '本地引擎内部错误' });
    }
  }

  private handleMessage(m: Record<string, unknown>) {
    switch (m.type) {
      case MSG.JOIN:
        // 单机模式: JOIN 已在构造函数中处理, 忽略
        return;
      case MSG.ROLL_DICE:
        this.handleRollDice();
        return;
      case MSG.START_DEAL:
        this.handleStartDeal();
        return;
      case MSG.DISCARD:
        this.handleDiscard(m);
        return;
      case MSG.CLAIM:
        this.handleClaim(m);
        return;
      case MSG.RESTART:
        this.handleRestart();
        return;
      default:
        // 未知消息类型: 静默忽略 (TEST_DEAL 单机不支持)
        return;
    }
  }

  private handleRollDice() {
    if (this.core.phase !== PHASE.DICE) return;
    const curSeat = DICE_ORDER[this.core.diceCursor];
    if (curSeat === this.humanSeat) {
      this.core.rollDiceFor(curSeat);
    }
  }

  private handleStartDeal() {
    if (this.core.phase !== PHASE.DEAL || this.core.dealing) return;
    if (this.core.dealer !== this.humanSeat) return;
    this.core.runDealSequence(this.core.dealer, false);
  }

  private handleDiscard(m: Record<string, unknown>) {
    if (this.core.phase !== PHASE.PLAY || this.core.gameOver) return;
    const bySeat = this.humanSeat; // 单机: 只有人类发送 DISCARD
    const tileId = m.tileId as number;
    const validation = validateDiscard(
      this.core.hands[bySeat],
      tileId,
      this.core.currentTurn,
      bySeat,
      !!this.core.claim
    );
    if (!validation.ok) {
      this.emit({ type: MSG.ERROR, msg: validation.reason! });
      return;
    }
    const idx = this.core.hands[bySeat].findIndex((t) => t.id === tileId);
    if (idx < 0) {
      this.emit({ type: MSG.ERROR, msg: '你没有这张牌' });
      return;
    }
    const tile = this.core.hands[bySeat].splice(idx, 1)[0];
    this.core.performDiscard(bySeat, tile, false);
  }

  private handleClaim(m: Record<string, unknown>) {
    if (this.core.phase !== PHASE.PLAY || this.core.gameOver) return;
    const seat = this.humanSeat;
    const action = m.action as 'win' | 'kong' | 'pong' | 'ckong' | 'addKong' | 'pass';
    // A) 弃牌认领窗口
    if (this.core.claim && this.core.claim.offers[seat]) {
      if (action === 'pass' || this.core.claim.offers[seat].includes(action)) {
        const claimAction: 'win' | 'kong' | 'pong' | 'pass' =
          action === 'win' || action === 'kong' || action === 'pong' || action === 'pass' ? action : 'pass';
        this.core.claim.responses[seat] = { action: claimAction, value: undefined } as ClaimResponse;
        const allAnswered = Object.keys(this.core.claim.offers).every((s) => this.core.claim!.responses[+s]);
        if (allAnswered) this.core.resolveClaims();
      }
      return;
    }
    // B) 自己回合的自摸操作 (自摸胡 / 暗杠 / 续杠)
    if (seat === this.core.currentTurn && !this.core.claim && !this.core.mustDiscardOnly) {
      if (action === 'win') {
        if (canWin(this.core.hands[seat], this.core.melds[seat].length)) {
          this.core.doWin(seat, null, -1, true, {
            isAfterKong: seat === this.core.kongDrawSeat,
            isLastTile: this.core.isLastTileDrawn(),
          });
        }
        return;
      }
      if (action === 'ckong' || action === 'addKong') {
        this.core.doKong(seat, action, m.value as Tile);
        return;
      }
    }
  }

  private handleRestart() {
    if (!this.core.gameOver && this.core.phase !== PHASE.WAITING) return;
    this.restartReady.add(this.humanSeat);
    this.emit({
      type: MSG.RESTART_PROGRESS,
      ready: [...this.restartReady],
      total: 4,
    });
    // AI 已自动准备 (在 maybeAiRestart 中), 若全员准备就开新局
    if (this.restartReady.size >= 4) {
      this.startNewRound();
    }
  }
}

// ============ AI 出牌策略 (模块级纯函数) ============

/**
 * 选择要打出的牌 (贪心 + 启发式):
 * 1) 若打某张牌可入听牌 (hand 14 → 13 张有 waits), 优先打这张
 * 2) 否则: 优先打孤立字牌 (手中仅有 1 张的风/箭)
 * 3) 否则: 优先打孤立的 1/9 (端牌)
 * 4) 否则: 打 sorted hand 的右端 (最高数值的牌)
 */
function aiPickDiscard(hand: Tile[], melds: Meld[]): Tile {
  const meldCount = melds.length;
  // (1) 听牌优先: 尝试打每张, 看是否入听
  // 胡牌长度 = 未完成面子数 * 3 + 2 (零副露 14, 每多一个副露减 3)。
  // 硬编码 14 会让有副露的 AI 永远进不来这条分支, 于是从不主动往听牌方向打。
  if (hand.length === (4 - meldCount) * 3 + 2) {
    const candidates: { tile: Tile; waits: WaitTile[] }[] = [];
    for (let i = 0; i < hand.length; i++) {
      const tryHand = hand.slice(0, i).concat(hand.slice(i + 1));
      try {
        const waits = tenpai(tryHand, meldCount);
        if (waits.length > 0) candidates.push({ tile: hand[i], waits });
      } catch {
        /* skip */
      }
    }
    if (candidates.length > 0) {
      // 取 waits 数最多的候选 (听牌面越宽越好)
      candidates.sort((a, b) => b.waits.length - a.waits.length);
      return candidates[0].tile;
    }
  }
  // (2) 孤立字牌
  const keyCounts: Record<string, number> = {};
  for (const t of hand) keyCounts[tileKey(t)] = (keyCounts[tileKey(t)] || 0) + 1;
  const isolatedFeng = hand.find((t) => t.type === 'feng' && keyCounts[tileKey(t)] === 1);
  if (isolatedFeng) return isolatedFeng;
  // (3) 孤立端牌 (1/9 数子)
  const isolatedTerminal = hand.find(
    (t) =>
      (t.type === 'wan' || t.type === 'tong' || t.type === 'tiao') &&
      (t.value === 1 || t.value === 9) &&
      keyCounts[tileKey(t)] === 1
  );
  if (isolatedTerminal) return isolatedTerminal;
  // (4) 排序后打右端 (最高数值)
  const sorted = hand.slice().sort((a, b) => {
    const typeOrder = { wan: 0, tong: 1, tiao: 2, feng: 3 } as Record<string, number>;
    if (a.type !== b.type) return typeOrder[a.type] - typeOrder[b.type];
    if (a.type === 'feng') {
      const chOrder = ['東', '南', '西', '北', '中', '發', '白'];
      return chOrder.indexOf(a.value as string) - chOrder.indexOf(b.value as string);
    }
    return (a.value as number) - (b.value as number);
  });
  // 从右端开始找孤立牌
  for (let i = sorted.length - 1; i >= 0; i--) {
    if (keyCounts[tileKey(sorted[i])] === 1) return sorted[i];
  }
  // 兜底: 打右端
  return sorted[sorted.length - 1];
}

// 工具: 区间随机整数
function randInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

export { LocalEngine, AI_NAMES };

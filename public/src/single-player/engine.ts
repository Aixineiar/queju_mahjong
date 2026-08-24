// ============================================================
// single-player/engine.ts — 本地单机引擎 (无 WebSocket)
// ============================================================
// 在浏览器内进程运行, 复刻 server.ts 的权威状态机:
//   - 维护 deck/hands/melds/discards/turn 等全部游戏状态
//   - 处理来自人类玩家的 C→S 消息 (JOIN/ROLL_DICE/START_DEAL/DISCARD/CLAIM/RESTART)
//   - 通过 onMessage 回调把 S→C 广播直接派发给客户端 handleServer
//   - 驱动 3 个 AI bot: 自动投骰/发牌/出牌/认领/自摸/续杠/再来一局
//
// 复用 lib/mahjong.ts (canWin/calcScore/tenpai/tileKey) + lib/game-flow.ts
// (resolveClaim/calcNextDealer/validateDiscard/calcClaimOptions) 的纯函数,
// 不依赖 ws/http/node, 可在浏览器运行。
//
// P3-fix: import 路径改为绝对 URL '/lib/*.ts'。原因: vite root=public/, 跨出 root 的
// 相对 import 在 vite build 时会被当成外部 URL 不打包进 bundle, 运行时浏览器
// fetch '/lib/mahjong.ts' 但 public/lib/ 不存在, server/static.ts 走 .ts 转译
// 分支 readFile ENOENT 返回 500。修复: server/static.ts 加 /lib/ 路由映射到项目根
// lib/, 同时 vite.config.mjs 加 serveLibInDev 插件让 npm run dev 也能 serve。
// ------------------------------------------------------------
import {
  tileKey,
  canWin,
  calcScore,
  tenpai,
  type Tile,
  type Meld as LibMeld,
  type WaitTile,
} from '/lib/mahjong.ts';
import {
  resolveClaim,
  calcNextDealer,
  validateDiscard,
  calcClaimOptions,
  type SimpleTile,
  type ClaimResponse,
} from '/lib/game-flow.ts';
import { DICE_ORDER, PHASE, MSG } from '/proto/protocol.mjs';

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

// 边界断言: lib 的 Meld 与 server 的 Meld 字段兼容, 在边界处一次性断言
const claimCanWin = (hand: SimpleTile[], meldCount: number): boolean =>
  canWin(hand as Tile[], meldCount);
const claimTileKey = (t: SimpleTile): string => tileKey(t as Tile);

interface Meld {
  kind: 'pong' | 'kong' | 'ckong' | 'addKong';
  tiles: Tile[];
  fromSeat: number;
  meldIdx?: number;
  upgrade?: boolean;
}

interface ClaimState {
  tile: Tile;
  fromSeat: number;
  offers: Record<number, string[]>;
  responses: Record<number, ClaimResponse>;
  timer: number | null;
  deadline: number;
}

interface SelfOptions {
  canWin: boolean;
  ckong: { type: string; value: number | string }[];
  addKong: { type: string; value: number | string }[];
  tenpaiHints: { discard: { type: string; value: number | string } | null; waits: WaitTile[] }[] | null;
}

class LocalEngine {
  // ----- 游戏状态 (与 server.ts 模块级状态一一对应) -----
  private deck: Tile[] = [];
  private dealCursor = 0;
  private backCursor = 0;
  private hands: Tile[][] = [[], [], [], []];
  private melds: Meld[][] = [[], [], [], []];
  private discards: Tile[][] = [[], [], [], []];
  private handCounts = [0, 0, 0, 0];
  private diceResults: Record<number, number[]> = {};
  private diceCursor = 0;
  private dealer = -1;
  private currentTurn = -1;
  private phase: string = PHASE.WAITING;
  private gameOver = false;
  private dealing = false;
  private mustDiscardOnly = false;
  private claim: ClaimState | null = null;
  private pendingKong: { seat: number; kind: string; value: Tile; md: Meld } | null = null;
  private kongDrawSeat = -1;
  private scores = [0, 0, 0, 0];
  private consecutiveDealerWins = [0, 0, 0, 0];
  private restartReady = new Set<number>();
  private lastWinBcSnapshot: object | null = null;
  private msgSeq = 0;

  // 座位/玩家信息
  private humanSeat: number;
  private seatNames: string[] = ['', '', '', ''];
  private readonly onMessage: (msg: any) => void;

  constructor(yourSeat: number, yourName: string, onMessage: (msg: any) => void) {
    this.humanSeat = yourSeat;
    this.onMessage = onMessage;

    // 构造 4 家座位: 人类在 yourSeat, 其余 3 个 AI 占位
    let aiIdx = 0;
    for (let i = 0; i < 4; i++) {
      this.seatNames[i] = i === yourSeat ? yourName : AI_NAMES[aiIdx++];
    }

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
        this.resetRoundState();
        this.startDicePhase();
      }, 400);
    }, 60);
  }

  // ============ 工具方法 ============

  private roomSeatList() {
    return this.seatNames.map((name, i) => ({
      seat: i,
      name,
      ready: true,
      disconnected: false,
      score: this.scores[i],
    }));
  }

  private wallRemaining(): number {
    return Math.max(0, this.backCursor - this.dealCursor + 1);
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

  private broadcast(msg: object) {
    // 单机模式: 全部广播只发给人类座位
    this.emit(msg);
  }

  private sendToSeat(_seat: number, msg: object) {
    // 单机模式: 始终发给人类座位 (AI bot 内部处理)
    this.emit(msg);
  }

  private playerOrderOf(dealerSeat: number): number[] {
    const order: number[] = [];
    for (let i = 0; i < 4; i++) order.push((dealerSeat + i) % 4);
    return order;
  }

  private takeFromHand(seat: number, pred: (t: Tile) => boolean, n: number): Tile[] {
    const out: Tile[] = [];
    for (let i = this.hands[seat].length - 1; i >= 0 && out.length < n; i--) {
      if (pred(this.hands[seat][i])) {
        out.push(this.hands[seat].splice(i, 1)[0]);
      }
    }
    this.handCounts[seat] = this.hands[seat].length;
    return out;
  }

  private snapshotHandsOut() {
    return this.hands.map((h) => h.map((t) => ({ id: t.id, type: t.type, value: t.value })));
  }

  private snapshotMeldsOut() {
    return this.melds.map((ms) =>
      ms.map((md) => ({
        kind: md.kind,
        tiles: md.tiles.map((t) => ({ id: t.id, type: t.type, value: t.value })),
        fromSeat: md.fromSeat,
        meldIdx: md.meldIdx,
        upgrade: !!md.upgrade,
      }))
    );
  }

  private buildDeck(): Tile[] {
    const d: Tile[] = [];
    let id = 0;
    const numericSuits = ['wan', 'tong', 'tiao'] as const;
    for (const type of numericSuits) {
      for (let v = 1; v <= 9; v++) {
        for (let k = 0; k < 4; k++) d.push({ id: id++, type, value: v as Tile['value'] });
      }
    }
    const fengValues: Tile['value'][] = ['東', '南', '西', '北', '中', '發', '白'];
    for (const c of fengValues) {
      for (let k = 0; k < 4; k++) d.push({ id: id++, type: 'feng', value: c });
    }
    // Fisher-Yates 洗牌
    for (let i = d.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [d[i], d[j]] = [d[j], d[i]];
    }
    return d;
  }

  private resetRoundState() {
    this.deck = this.buildDeck();
    this.dealCursor = 0;
    this.backCursor = this.deck.length - 1;
    this.handCounts = [0, 0, 0, 0];
    this.hands = [[], [], [], []];
    this.melds = [[], [], [], []];
    this.discards = [[], [], [], []];
    this.claim = null;
    this.mustDiscardOnly = false;
    this.gameOver = false;
    this.kongDrawSeat = -1;
    this.pendingKong = null;
    this.dealer = -1;
    this.currentTurn = -1;
    this.diceResults = {};
    this.diceCursor = 0;
    this.dealing = false;
    this.restartReady.clear();
    this.lastWinBcSnapshot = null;
  }

  // ============ 自摸选项计算 (与 server.ts computeSelfOptions 等价) ============

  private computeSelfOptions(seat: number): SelfOptions {
    const hand = this.hands[seat];
    const meldCount = this.melds[seat].length;
    const canWinFlag = hand.length === 14 ? canWin(hand, meldCount) : false;

    // 统计手牌中每张牌的数量
    const tileCountByKey: Record<string, { type: string; value: number | string; count: number }> = {};
    for (const t of hand) {
      const key = tileKey(t);
      if (!tileCountByKey[key]) tileCountByKey[key] = { type: t.type, value: t.value as any, count: 0 };
      tileCountByKey[key].count++;
    }

    // 暗杠: 手中有 4 张同牌
    const ckongList: { type: string; value: number | string }[] = [];
    for (const key of Object.keys(tileCountByKey)) {
      if (tileCountByKey[key].count === 4) {
        ckongList.push({ type: tileCountByKey[key].type, value: tileCountByKey[key].value });
      }
    }

    // 续杠: 手中有 1 张与已有碰同牌
    const addKongList: { type: string; value: number | string }[] = [];
    for (const md of this.melds[seat]) {
      if (md.kind === 'pong') {
        const firstTile = md.tiles[0];
        if (tileCountByKey[tileKey(firstTile)]) {
          addKongList.push({ type: firstTile.type, value: firstTile.value as any });
        }
      }
    }

    // 听牌提示
    let tenpaiHints: SelfOptions['tenpaiHints'] = null;
    if (hand.length === 14 && meldCount < 5) {
      const hints: NonNullable<SelfOptions['tenpaiHints']> = [];
      for (let i = 0; i < hand.length; i++) {
        const tryHand = hand.slice(0, i).concat(hand.slice(i + 1));
        try {
          const waits = tenpai(tryHand, meldCount);
          if (waits.length > 0) {
            hints.push({
              discard: { type: hand[i].type, value: hand[i].value },
              waits,
            });
          }
        } catch {
          /* tenpai 异常: 跳过 */
        }
      }
      if (hints.length > 0) tenpaiHints = hints;
    } else if (hand.length === 13 && meldCount < 5) {
      try {
        const waits = tenpai(hand, meldCount);
        if (waits.length > 0) {
          tenpaiHints = [{ discard: null, waits }];
        }
      } catch {
        /* tenpai 异常: 跳过 */
      }
    }

    return { canWin: canWinFlag, ckong: ckongList, addKong: addKongList, tenpaiHints };
  }

  private sendSelfOptions(seat: number) {
    if (this.gameOver) return;
    if (seat !== this.humanSeat) return; // 单机只给人类发
    const opts = this.computeSelfOptions(seat);
    if (opts.canWin || opts.ckong.length || opts.addKong.length || opts.tenpaiHints) {
      this.sendToSeat(seat, { type: MSG.SELF_OPTIONS, ...opts });
    }
  }

  // ============ 骰子阶段 ============

  private startDicePhase() {
    this.phase = PHASE.DICE;
    this.diceResults = {};
    this.diceCursor = 0;
    this.broadcast({ type: MSG.PHASE, phase: PHASE.DICE });
    const firstSeat = DICE_ORDER[0];
    this.broadcast({ type: MSG.DICE_TURN, seat: firstSeat });
    // 若第一家是 AI, 自动投骰
    this.maybeAiRollDice();
  }

  private rollDiceFor(seat: number) {
    const a = 1 + Math.floor(Math.random() * 6);
    const b = 1 + Math.floor(Math.random() * 6);
    this.diceResults[seat] = [a, b];
    this.broadcast({ type: MSG.DICE_ROLL_START, seat });
    this.broadcast({ type: MSG.DICE_RESULT, seat, values: [a, b], sum: a + b });
    // 等骰子动画播完再进入下一位
    setTimeout(() => this.nextDice(), LOCAL_TIMING.diceAnim + 500);
  }

  private nextDice() {
    this.diceCursor++;
    if (this.diceCursor >= DICE_ORDER.length) {
      // 全部投完 -> 选庄 (点数最高者为庄, 同点按投掷顺序, 先投者胜)
      let best = -1, bestSum = -1;
      for (const seat of DICE_ORDER) {
        const s = (this.diceResults[seat] || []).reduce((a, b) => a + b, 0);
        if (s > bestSum) {
          bestSum = s;
          best = seat;
        }
      }
      this.dealer = best;
      this.phase = PHASE.DEAL;
      const dealerDice = this.diceResults[this.dealer] || [1, 1];
      const diceSum = dealerDice[0] + dealerDice[1];
      const diceMin = Math.min(dealerDice[0], dealerDice[1]);
      this.broadcast({ type: MSG.PHASE, phase: PHASE.DEAL, dealer: this.dealer, diceSum, diceMin });
      // 若庄家是 AI, 自动发牌
      this.maybeAiStartDeal();
      return;
    }
    this.broadcast({ type: MSG.DICE_TURN, seat: DICE_ORDER[this.diceCursor] });
    this.maybeAiRollDice();
  }

  private maybeAiRollDice() {
    if (this.phase !== PHASE.DICE) return;
    if (this.diceCursor >= DICE_ORDER.length) return;
    const seat = DICE_ORDER[this.diceCursor];
    if (seat === this.humanSeat) return; // 人类需手动投
    const delay = randInt(LOCAL_TIMING.aiThinkMin, LOCAL_TIMING.aiThinkMax);
    setTimeout(() => {
      // 二次校验: 防止期间状态已变 (理论上不会)
      if (this.phase !== PHASE.DICE || this.diceCursor >= DICE_ORDER.length) return;
      if (DICE_ORDER[this.diceCursor] !== seat) return;
      this.rollDiceFor(seat);
    }, delay);
  }

  // ============ 发牌阶段 ============

  private maybeAiStartDeal() {
    if (this.phase !== PHASE.DEAL) return;
    if (this.dealing) return;
    if (this.dealer === this.humanSeat) return; // 人类庄家需手动点发牌
    const delay = randInt(LOCAL_TIMING.aiThinkMin, LOCAL_TIMING.aiThinkMax);
    setTimeout(() => {
      if (this.phase !== PHASE.DEAL || this.dealing) return;
      this.runDealSequence(this.dealer, false);
    }, delay);
  }

  private runDealSequence(dealerSeat: number, _test: boolean) {
    if (this.dealing) return; // 幂等
    this.dealing = true;
    const order = this.playerOrderOf(dealerSeat);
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

    const takeTile = (): Tile | null => this.deck[this.dealCursor++] ?? null;

    let i = 0;
    const dealNext = () => {
      if (i >= sequence.length) return this.finishDeal(order);
      const { seat, jump } = sequence[i];
      const tile = takeTile();
      if (!tile) return this.finishDeal(order);
      this.hands[seat].push(tile);
      this.handCounts[seat] = this.hands[seat].length;
      const isOwner = seat === this.humanSeat;
      this.sendToSeat(seat, {
        type: MSG.DEAL,
        tile: isOwner ? { id: tile.id, type: tile.type, value: tile.value } : { id: tile.id, isBack: true },
        toSeat: seat,
        handIdx: handIdx[seat],
        faceUp: isOwner,
        jump: !!jump,
      });
      handIdx[seat]++;
      i++;
      setTimeout(dealNext, LOCAL_TIMING.dealStep);
    };
    dealNext();
  }

  private finishDeal(order: number[]) {
    this.dealing = false;
    this.currentTurn = order[0]; // 庄家先出
    this.phase = PHASE.PLAY;
    this.broadcast({ type: MSG.DEAL_END });
    this.broadcast({ type: MSG.PHASE, phase: PHASE.PLAY, turn: this.currentTurn, dealer: this.dealer });
    this.broadcast({
      type: MSG.TURN_CHANGE,
      seat: this.currentTurn,
      lastDiscardBy: -1,
      draw: false,
      wallRemaining: this.wallRemaining(),
    });
    // 庄家起手 14 张, 可能可自摸胡/暗杠/续杠
    this.sendSelfOptions(this.currentTurn);
    // 若庄家是 AI, AI 自动出牌 (因为庄家已经摸了 14 张, 不需要再摸)
    if (this.currentTurn !== this.humanSeat) {
      this.maybeAiActAfterDraw();
    }
  }

  // ============ 摸牌 / 回合推进 ============

  private drawForSeat(seat: number, fromBack: boolean): Tile | null {
    if (this.dealCursor > this.backCursor) return null;
    const tile = fromBack ? this.deck[this.backCursor--] : this.deck[this.dealCursor++];
    if (!tile) return null;
    this.hands[seat].push(tile);
    this.handCounts[seat] = this.hands[seat].length;
    const isOwner = seat === this.humanSeat;
    this.sendToSeat(seat, {
      type: MSG.DRAW_BC,
      bySeat: seat,
      handIdx: this.handCounts[seat] - 1,
      tile: isOwner ? { id: tile.id, type: tile.type, value: tile.value } : { id: tile.id, isBack: true },
      fromBack: !!fromBack,
    });
    return tile;
  }

  private advanceTurn(delay: number = LOCAL_TIMING.turnDelay) {
    if (this.gameOver) return;
    this.claim = null;
    this.mustDiscardOnly = false;
    this.kongDrawSeat = -1;
    const next = (this.currentTurn + 1) % 4;
    this.currentTurn = next;
    setTimeout(() => {
      if (this.gameOver || this.currentTurn !== next) return;
      this.broadcast({
        type: MSG.TURN_CHANGE,
        seat: next,
        lastDiscardBy: -1,
        draw: true,
        wallRemaining: this.wallRemaining(),
      });
      const drawn = this.drawForSeat(next, false);
      if (!drawn) {
        this.handleDraw();
        return;
      }
      this.sendSelfOptions(next);
      // 若是 AI, 自动出牌
      if (next !== this.humanSeat) {
        this.maybeAiActAfterDraw();
      }
    }, delay);
  }

  private handleDraw() {
    this.clearClaimTimer();
    this.gameOver = true;
    this.phase = PHASE.WAITING;
    // 流局听牌罚分 — 与 server.ts 一致
    const tenpaiResults = [false, false, false, false];
    for (let i = 0; i < 4; i++) {
      if (i === this.humanSeat || this.isAiSeat(i)) {
        try {
          const hand = this.hands[i];
          if (hand.length === 13) {
            const waits = tenpai(hand, this.melds[i].length);
            tenpaiResults[i] = waits.length > 0;
          }
        } catch {
          tenpaiResults[i] = false;
        }
      }
    }
    const listeners = tenpaiResults.filter(Boolean).length;
    const nonListeners = 4 - listeners;
    if (listeners > 0 && listeners < 4 && nonListeners > 0) {
      const penalty = 1;
      const reward = Math.floor((nonListeners * penalty) / listeners);
      for (let i = 0; i < 4; i++) {
        if (tenpaiResults[i]) this.scores[i] += reward;
        else this.scores[i] -= penalty;
      }
    }
    this.broadcast({
      type: MSG.WIN_BC,
      seat: -1,
      tile: null,
      fromSeat: -1,
      selfDraw: false,
      draw: true,
      hands: this.snapshotHandsOut(),
      melds: this.snapshotMeldsOut(),
      newDealer: this.dealer,
      isRepeatDealer: true,
      score: null,
      scores: [...this.scores],
      tenpai: tenpaiResults,
    });
    this.broadcast({ type: MSG.ROOM_STATE, seats: this.roomSeatList() });
    this.broadcast({ type: MSG.PHASE, phase: PHASE.WAITING });
    // AI 自动准备再来一局
    this.maybeAiRestart();
  }

  // ============ 弃牌 + 认领窗口 ============

  private openClaimWindow(tile: Tile, bySeat: number, opts?: { robKong?: boolean }) {
    const offers: Record<number, string[]> = {};
    for (let s = 0; s < 4; s++) {
      if (s === bySeat) continue;
      const opts_ = calcClaimOptions(
        this.hands[s] as unknown as SimpleTile[],
        this.melds[s].length,
        tile as unknown as SimpleTile,
        claimCanWin,
        claimTileKey
      );
      const filtered = opts?.robKong ? opts_.filter((o) => o === 'win') : opts_;
      if (filtered.length) offers[s] = filtered;
    }
    if (Object.keys(offers).length === 0) {
      this.advanceTurn();
      return;
    }
    const deadline = Date.now() + LOCAL_TIMING.claimWindow;
    this.claim = { tile, fromSeat: bySeat, offers, responses: {}, timer: null, deadline };
    // 仅给人类座位发 CLAIM_OFFER; AI bot 内部决策
    if (offers[this.humanSeat]) {
      this.sendToSeat(this.humanSeat, {
        type: MSG.CLAIM_OFFER,
        tile,
        fromSeat: bySeat,
        options: offers[this.humanSeat],
        deadline,
      });
    }
    // AI 决策 (延迟, 模拟思考时间)
    for (const sStr of Object.keys(offers)) {
      const s = +sStr;
      if (s === this.humanSeat) continue;
      this.aiDecideClaim(s, offers[s], tile, bySeat);
    }
    // 认领窗口超时兜底 (人类未响应也强制结束)
    this.claim.timer = setTimeout(() => this.resolveClaims(), LOCAL_TIMING.claimWindow) as unknown as number;
  }

  private clearClaimTimer() {
    if (this.claim && this.claim.timer) {
      clearTimeout(this.claim.timer);
      this.claim.timer = null;
    }
  }

  private resolveClaims() {
    if (!this.claim) return;
    const cur = this.claim;
    this.claim = null;
    this.clearClaimTimer();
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
        const one = this.takeFromHand(
          pk.seat,
          (t) => t.type === pk.value.type && t.value === pk.value.value,
          1
        );
        if (one.length === 1) {
          pk.md.kind = 'kong';
          pk.md.tiles.push(one[0]);
          const mIdx = this.melds[pk.seat].indexOf(pk.md);
          this.broadcast({
            type: MSG.MELD_BC,
            seat: pk.seat,
            kind: 'kong',
            tiles: pk.md.tiles,
            fromSeat: pk.md.fromSeat,
            meldIdx: mIdx,
            upgrade: true,
          });
          this.broadcast({
            type: MSG.TURN_CHANGE,
            seat: pk.seat,
            lastDiscardBy: -1,
            draw: false,
            wallRemaining: this.wallRemaining(),
          });
          this.kongDrawSeat = pk.seat;
          this.drawForSeat(pk.seat, true);
          this.sendSelfOptions(pk.seat);
          if (pk.seat !== this.humanSeat) this.maybeAiActAfterDraw();
          return;
        }
        // takeFromHand 失败: 推进回合避免死局
        this.advanceTurn();
        return;
      }
      this.advanceTurn();
      return;
    }
    const tile = cur.tile;
    const fromSeat = cur.fromSeat;
    if (winAction === 'win') {
      this.doWin(winner, tile, fromSeat, false, {
        isRobKong: !!(this.pendingKong && this.pendingKong.kind === 'addKong'),
      });
      return;
    }
    if (winAction === 'kong') {
      const taken = this.takeFromHand(winner, (t) => tileKey(t) === tileKey(tile), 3);
      const tiles = taken.concat([tile]);
      this.melds[winner].push({ kind: 'kong', tiles, fromSeat });
      this.broadcast({
        type: MSG.MELD_BC,
        seat: winner,
        kind: 'kong',
        tiles,
        fromSeat,
        meldIdx: this.melds[winner].length - 1,
      });
      this.currentTurn = winner;
      this.broadcast({
        type: MSG.TURN_CHANGE,
        seat: winner,
        lastDiscardBy: fromSeat,
        draw: false,
        wallRemaining: this.wallRemaining(),
      });
      this.kongDrawSeat = winner;
      this.drawForSeat(winner, true);
      this.sendSelfOptions(winner);
      if (winner !== this.humanSeat) this.maybeAiActAfterDraw();
      return;
    }
    if (winAction === 'pong') {
      const taken = this.takeFromHand(winner, (t) => tileKey(t) === tileKey(tile), 2);
      const tiles = taken.concat([tile]);
      this.melds[winner].push({ kind: 'pong', tiles, fromSeat });
      this.broadcast({
        type: MSG.MELD_BC,
        seat: winner,
        kind: 'pong',
        tiles,
        fromSeat,
        meldIdx: this.melds[winner].length - 1,
      });
      this.currentTurn = winner;
      this.mustDiscardOnly = true;
      this.broadcast({
        type: MSG.TURN_CHANGE,
        seat: winner,
        lastDiscardBy: fromSeat,
        draw: false,
        mustDiscardOnly: true,
        wallRemaining: this.wallRemaining(),
      });
      if (winner !== this.humanSeat) this.maybeAiActAfterDraw();
      return;
    }
  }

  private performDiscard(seat: number, tile: Tile, auto: boolean) {
    this.handCounts[seat] = this.hands[seat].length;
    this.kongDrawSeat = -1;
    this.discards[seat].push({ id: tile.id, type: tile.type, value: tile.value });
    const idx = this.discards[seat].length - 1;
    this.broadcast({
      type: MSG.DISCARD_BC,
      tileId: tile.id,
      bySeat: seat,
      idx,
      faceUp: true,
      auto,
      tile: { id: tile.id, type: tile.type, value: tile.value },
    });
    this.openClaimWindow(tile, seat);
  }

  // ============ 胡牌结算 ============

  private doWin(
    seat: number,
    tile: Tile | null,
    fromSeat: number,
    selfDraw: boolean,
    winCtx: { isAfterKong?: boolean; isLastTile?: boolean; isRobKong?: boolean } = {}
  ) {
    this.clearClaimTimer();
    this.gameOver = true;
    this.phase = PHASE.WAITING;
    this.claim = null;
    this.pendingKong = null;
    const isDealerWin = seat === this.dealer;
    let score: { fan: number; breakdown: Array<{ name: string; fan: number; reason: string }> } | null = null;
    let bonusFan = 0;
    let scoreError = false;
    try {
      if (isDealerWin && this.consecutiveDealerWins[seat] > 0) {
        bonusFan = this.consecutiveDealerWins[seat];
      }
      score = calcScore({
        concealed: this.hands[seat],
        melds: this.melds[seat] as unknown as LibMeld[],
        winTile: tile ?? undefined,
        selfDraw,
        isDealer: isDealerWin,
        lacksOneSuitBonus: true,
        isAfterKong: !!winCtx.isAfterKong,
        isLastTile: !!winCtx.isLastTile,
        isRobKong: !!winCtx.isRobKong,
      });
      if (score) {
        const totalFan = score.fan + bonusFan;
        this.scores[seat] += totalFan;
        if (bonusFan > 0) {
          score.breakdown.push({
            name: '连庄加成',
            fan: bonusFan,
            reason: `连续 ${this.consecutiveDealerWins[seat]} 次庄家胡牌`,
          });
          score.fan = totalFan;
        }
        if (!selfDraw && fromSeat >= 0) {
          this.scores[fromSeat] -= totalFan;
        } else if (selfDraw) {
          for (let s = 0; s < 4; s++) {
            if (s !== seat) this.scores[s] -= totalFan;
          }
        }
      }
    } catch (e: unknown) {
      console.error('[single-player] 算番失败, 按基准 1 番结算', e);
      score = { fan: 1, breakdown: [{ name: '结算异常', fan: 1, reason: '算番失败, 按基准 1 番计' }] };
      scoreError = true;
    }
    // 连庄计数
    if (isDealerWin) {
      this.consecutiveDealerWins[seat] += 1;
    } else if (this.consecutiveDealerWins[this.dealer] > 0) {
      this.consecutiveDealerWins[this.dealer] = 0;
    }
    const prevDealer = this.dealer;
    this.dealer = calcNextDealer({
      winner: seat,
      selfDraw,
      isDraw: false,
      currentDealer: prevDealer,
    });
    this.broadcast({
      type: MSG.WIN_BC,
      seat,
      tile,
      fromSeat,
      selfDraw,
      hands: this.snapshotHandsOut(),
      melds: this.snapshotMeldsOut(),
      score,
      scoreError,
      newDealer: this.dealer,
      isRepeatDealer: this.dealer === prevDealer,
      scores: [...this.scores],
    });
    this.broadcast({ type: MSG.ROOM_STATE, seats: this.roomSeatList() });
    // AI 自动准备再来一局
    this.maybeAiRestart();
  }

  // ============ 暗杠 / 续杠 ============

  private doKong(seat: number, kind: string, value: Tile): boolean {
    if (kind === 'ckong') {
      const taken = this.takeFromHand(seat, (t) => t.type === value.type && t.value === value.value, 4);
      if (taken.length !== 4) return false;
      this.melds[seat].push({ kind: 'ckong', tiles: taken, fromSeat: seat });
      const mIdx = this.melds[seat].length - 1;
      this.broadcast({
        type: MSG.MELD_BC,
        seat,
        kind: 'ckong',
        tiles: taken,
        fromSeat: seat,
        meldIdx: mIdx,
      });
      this.broadcast({
        type: MSG.TURN_CHANGE,
        seat,
        lastDiscardBy: -1,
        draw: false,
        wallRemaining: this.wallRemaining(),
      });
      this.kongDrawSeat = seat;
      this.drawForSeat(seat, true);
      this.sendSelfOptions(seat);
      if (seat !== this.humanSeat) this.maybeAiActAfterDraw();
      return true;
    }
    if (kind === 'addKong') {
      const md = this.melds[seat].find(
        (x) => x.kind === 'pong' && x.tiles[0].type === value.type && x.tiles[0].value === value.value
      );
      const one = this.takeFromHand(seat, (t) => t.type === value.type && t.value === value.value, 1);
      if (!md || one.length !== 1) return false;
      // 抢杠胡检查
      const tileForClaim: Tile = { id: -1, type: value.type, value: value.value };
      let canRobKong = false;
      for (let s = 0; s < 4; s++) {
        if (s === seat) continue;
        if (canWin(this.hands[s].concat([tileForClaim]), this.melds[s].length)) {
          canRobKong = true;
          break;
        }
      }
      if (canRobKong) {
        this.hands[seat].push(one[0]);
        this.handCounts[seat] = this.hands[seat].length;
        this.pendingKong = { seat, kind: 'addKong', value, md };
        this.openClaimWindow(tileForClaim, seat, { robKong: true });
        return true;
      }
      md.kind = 'kong';
      md.tiles.push(one[0]);
      const mIdx = this.melds[seat].indexOf(md);
      this.broadcast({
        type: MSG.MELD_BC,
        seat,
        kind: 'kong',
        tiles: md.tiles,
        fromSeat: md.fromSeat,
        meldIdx: mIdx,
        upgrade: true,
      });
      this.broadcast({
        type: MSG.TURN_CHANGE,
        seat,
        lastDiscardBy: -1,
        draw: false,
        wallRemaining: this.wallRemaining(),
      });
      this.kongDrawSeat = seat;
      this.drawForSeat(seat, true);
      this.sendSelfOptions(seat);
      if (seat !== this.humanSeat) this.maybeAiActAfterDraw();
      return true;
    }
    return false;
  }

  // ============ AI 决策 ============

  private isAiSeat(seat: number): boolean {
    return seat !== this.humanSeat;
  }

  // AI 在轮到自己出牌后, 选择: 自摸胡 / 暗杠 / 续杠 / 出牌
  private maybeAiActAfterDraw() {
    if (this.gameOver || this.phase !== PHASE.PLAY) return;
    const seat = this.currentTurn;
    if (seat === this.humanSeat) return;
    const delay = randInt(LOCAL_TIMING.aiThinkMin, LOCAL_TIMING.aiThinkMax);
    setTimeout(() => {
      if (this.gameOver || this.phase !== PHASE.PLAY || this.currentTurn !== seat) return;
      const opts = this.computeSelfOptions(seat);
      // 1) 自摸胡优先
      if (opts.canWin) {
        this.aiSelfWin(seat);
        return;
      }
      // 2) 暗杠 (概率 60%)
      if (opts.ckong.length > 0 && Math.random() < 0.6) {
        const v = opts.ckong[Math.floor(Math.random() * opts.ckong.length)];
        this.doKong(seat, 'ckong', { id: -1, type: v.type as any, value: v.value as any });
        return;
      }
      // 3) 续杠 (概率 50%)
      if (opts.addKong.length > 0 && Math.random() < 0.5) {
        const v = opts.addKong[Math.floor(Math.random() * opts.addKong.length)];
        this.doKong(seat, 'addKong', { id: -1, type: v.type as any, value: v.value as any });
        return;
      }
      // 4) 出牌
      this.aiDiscard(seat);
    }, delay);
  }

  private aiSelfWin(seat: number) {
    if (this.gameOver) return;
    this.doWin(seat, null, -1, true, {
      isAfterKong: seat === this.kongDrawSeat,
      isLastTile: this.dealCursor > this.backCursor,
    });
  }

  private aiDiscard(seat: number) {
    const hand = this.hands[seat];
    if (!hand.length) return;
    // 选择要打出的牌 (AI 策略: 见 aiPickDiscard)
    const tile = aiPickDiscard(hand, this.melds[seat]);
    // 从手牌移除并执行
    const idx = this.hands[seat].findIndex((t) => t.id === tile.id);
    if (idx < 0) return;
    const removed = this.hands[seat].splice(idx, 1)[0];
    this.performDiscard(seat, removed, true);
  }

  // AI 决策认领 (碰/杠/胡/pass)
  private aiDecideClaim(seat: number, options: string[], tile: Tile, fromSeat: number) {
    const delay = randInt(LOCAL_TIMING.aiThinkMin, LOCAL_TIMING.aiClaimDelay);
    setTimeout(() => {
      if (!this.claim || this.claim.fromSeat !== fromSeat) return; // 窗口已关闭
      if (!this.claim.offers[seat]) return; // 不再可认领
      let action: 'win' | 'kong' | 'pong' | 'pass' = 'pass';
      if (options.includes('win')) {
        action = 'win'; // 能胡必胡
      } else if (options.includes('kong')) {
        action = Math.random() < 0.8 ? 'kong' : 'pass';
      } else if (options.includes('pong')) {
        action = Math.random() < 0.45 ? 'pong' : 'pass';
      }
      this.claim.responses[seat] = { action, value: undefined };
      // 所有可认领者都已响应 → 立即裁决
      const allAnswered = Object.keys(this.claim.offers).every((s) => this.claim!.responses[+s]);
      if (allAnswered) this.resolveClaims();
    }, delay);
  }

  // AI 自动准备再来一局
  private maybeAiRestart() {
    if (!this.gameOver) return;
    const delay = LOCAL_TIMING.aiRestartDelay + Math.random() * 600;
    setTimeout(() => {
      if (!this.gameOver) return;
      // 给所有 AI 座位打上准备标记
      for (let s = 0; s < 4; s++) {
        if (s === this.humanSeat) continue;
        if (!this.restartReady.has(s)) {
          this.restartReady.add(s);
        }
      }
      this.broadcast({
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
    this.resetRoundState();
    setTimeout(() => this.startDicePhase(), 300);
  }

  // ============ C→S 消息入口 (network.ts 调用) ============

  // 调试用: 暴露内部状态 (生产可移除)
  public debugState() {
    return {
      phase: this.phase,
      dealer: this.dealer,
      currentTurn: this.currentTurn,
      dealing: this.dealing,
      gameOver: this.gameOver,
      deckSize: this.deck.length,
      dealCursor: this.dealCursor,
      backCursor: this.backCursor,
      handCounts: [...this.handCounts],
      humanSeat: this.humanSeat,
      hasClaim: !!this.claim,
      msgSeq: this.msgSeq,
    };
  }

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
        this.handleRollDice(m);
        return;
      case MSG.START_DEAL:
        this.handleStartDeal(m);
        return;
      case MSG.DISCARD:
        this.handleDiscard(m);
        return;
      case MSG.CLAIM:
        this.handleClaim(m);
        return;
      case MSG.RESTART:
        this.handleRestart(m);
        return;
      default:
        // 未知消息类型: 静默忽略 (TEST_DEAL 单机不支持)
        return;
    }
  }

  private handleRollDice(_m: Record<string, unknown>) {
    if (this.phase !== PHASE.DICE) return;
    const curSeat = DICE_ORDER[this.diceCursor];
    if (curSeat === this.humanSeat) {
      this.rollDiceFor(curSeat);
    }
  }

  private handleStartDeal(_m: Record<string, unknown>) {
    if (this.phase !== PHASE.DEAL || this.dealing) return;
    if (this.dealer !== this.humanSeat) return;
    this.runDealSequence(this.dealer, false);
  }

  private handleDiscard(m: Record<string, unknown>) {
    if (this.phase !== PHASE.PLAY || this.gameOver) return;
    const bySeat = this.humanSeat; // 单机: 只有人类发送 DISCARD
    const tileId = m.tileId as number;
    const validation = validateDiscard(
      this.hands[bySeat] as unknown as SimpleTile[],
      tileId,
      this.currentTurn,
      bySeat,
      !!this.claim
    );
    if (!validation.ok) {
      this.emit({ type: MSG.ERROR, msg: validation.reason! });
      return;
    }
    const idx = this.hands[bySeat].findIndex((t) => t.id === tileId);
    if (idx < 0) {
      this.emit({ type: MSG.ERROR, msg: '你没有这张牌' });
      return;
    }
    const tile = this.hands[bySeat].splice(idx, 1)[0];
    this.performDiscard(bySeat, tile, false);
  }

  private handleClaim(m: Record<string, unknown>) {
    if (this.phase !== PHASE.PLAY || this.gameOver) return;
    const seat = this.humanSeat;
    const action = m.action as 'win' | 'kong' | 'pong' | 'ckong' | 'addKong' | 'pass';
    // A) 弃牌认领窗口
    if (this.claim && this.claim.offers[seat]) {
      if (action === 'pass' || this.claim.offers[seat].includes(action)) {
        const claimAction: 'win' | 'kong' | 'pong' | 'pass' =
          action === 'win' || action === 'kong' || action === 'pong' || action === 'pass' ? action : 'pass';
        this.claim.responses[seat] = { action: claimAction, value: undefined };
        const allAnswered = Object.keys(this.claim.offers).every((s) => this.claim!.responses[+s]);
        if (allAnswered) this.resolveClaims();
      }
      return;
    }
    // B) 自己回合的自摸操作 (自摸胡 / 暗杠 / 续杠)
    if (seat === this.currentTurn && !this.claim && !this.mustDiscardOnly) {
      if (action === 'win') {
        if (canWin(this.hands[seat], this.melds[seat].length)) {
          this.doWin(seat, null, -1, true, {
            isAfterKong: seat === this.kongDrawSeat,
            isLastTile: this.dealCursor > this.backCursor,
          });
        }
        return;
      }
      if (action === 'ckong' || action === 'addKong') {
        const value = m.value as Tile;
        this.doKong(seat, action, value);
        return;
      }
    }
  }

  private handleRestart(_m: Record<string, unknown>) {
    if (!this.gameOver && this.phase !== PHASE.WAITING) return;
    this.restartReady.add(this.humanSeat);
    this.broadcast({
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
  if (hand.length === 14) {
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
    (t) => (t.type === 'wan' || t.type === 'tong' || t.type === 'tiao') && (t.value === 1 || t.value === 9) && keyCounts[tileKey(t)] === 1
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

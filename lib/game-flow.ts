// ============================================================
// lib/game-flow.ts — 核心游戏流程纯函数 (可单元测试)
// ============================================================
// 不依赖 ws/broadcast/seats 等运行时状态,
// 输入明确参数 → 输出明确结果, 便于单元测试覆盖核心规则。
// ------------------------------------------------------------

// SimpleTile: 接受任何 { type: string|Suit, value: number|string|TileValue },
// lib/mahjong.ts 的强类型 Tile (Suit/TileValue) 可直接传入, 无需桥接断言
export interface SimpleTile {
  type: string;
  value: number | string;
}

export interface ClaimResponse {
  action: 'win' | 'kong' | 'pong' | 'pass';
  value?: SimpleTile;
}

export interface ClaimOffer {
  tile: SimpleTile;
  fromSeat: number;
  offers: Record<number, string[]>;
  responses: Record<number, ClaimResponse>;
}

export interface ClaimResult {
  winner: number;
  winAction: string | null;
  winRank: number;
}

export interface CalcNextDealerArgs {
  winner: number;
  isDraw: boolean;
  currentDealer: number;
}

/**
 * 裁决认领窗口: 按优先级 胡>杠>碰 选出胜者
 * 多家胡时取从弃牌者顺时针最近的
 *
 * @param offer 认领窗口状态
 * @returns 胜者 seat / 胜出动作 / 优先级排名; winner=-1 表示无人认领
 */
export function resolveClaim(offer: ClaimOffer): ClaimResult {
  const rank: Record<string, number> = { win: 3, kong: 2, pong: 1 };
  let winner = -1;
  let winAction: string | null = null;
  let winRank = 0;

  // 胡可能多家: 取从弃牌者顺时针最近的
  // order = [fromSeat+1, fromSeat+2, fromSeat+3] (mod 4)
  const order: number[] = [];
  for (let k = 1; k <= 3; k++) order.push((offer.fromSeat + k) % 4);

  for (const s of order) {
    const r = offer.responses[s];
    if (!r || r.action === 'pass') continue;
    const rk = rank[r.action] || 0;
    if (rk > winRank) {
      winRank = rk;
      winner = s;
      winAction = r.action;
    }
  }

  return { winner, winAction, winRank };
}

/**
 * 计算下一局庄家
 * 庄家胡牌或流局 → 连庄; 否则下家做庄
 *
 * 连庄只取决于"是不是庄家自己胡的", 与自摸/点炮无关 —— 所以没有 selfDraw 参数。
 *
 * @param args.winner 胡牌者 seat (-1 表示流局)
 * @param args.isDraw 是否流局
 * @param args.currentDealer 当前庄家
 * @returns 新庄家 seat
 */
export function calcNextDealer(args: CalcNextDealerArgs): number {
  const { winner, isDraw, currentDealer } = args;
  const isDealerWin = winner === currentDealer;
  if (isDraw || isDealerWin) {
    return currentDealer; // 连庄
  }
  return (currentDealer + 1) % 4; // 换庄
}

/**
 * 校验出牌是否合法
 *
 * @param hand 玩家手牌
 * @param tileId 要出的牌 id
 * @param currentTurn 当前回合 seat
 * @param mySeat 玩家自己 seat
 * @param claimActive 是否处于认领窗口
 * @param turnReady 本回合是否已就绪 (已摸牌/发牌完成/碰后/杠后); advanceTurn 的延时摸牌窗口传 false
 * @returns { ok, reason?, code? } — code 是机器可读错误码:
 *          客户端按 code 做失步恢复/弹窗分级, 中文 reason 仅作展示,
 *          两端不再靠正则匹配文案维持契约。
 */
export function validateDiscard(
  hand: SimpleTile[],
  tileId: number,
  currentTurn: number,
  mySeat: number,
  claimActive: boolean,
  turnReady = true
): { ok: boolean; reason?: string; code?: string } {
  if (claimActive) {
    return { ok: false, reason: '等待碰杠胡处理', code: 'claim_active' };
  }
  if (currentTurn !== mySeat) {
    return { ok: false, reason: '不是你的回合', code: 'not_your_turn' };
  }
  // 回合已切到该家但尚未摸牌 (advanceTurn 的 turnDelay 窗口): 不得提前出牌。
  // 复用 not_your_turn 错误码: 客户端现有 CODE_DESYNC 会交给权威 SYNC 恢复。
  if (!turnReady) {
    return { ok: false, reason: '尚未摸牌，还不能出牌', code: 'not_your_turn' };
  }
  // SimpleTile 不含 id, 但调用方传入的 Tile 有; 运行时按 id 匹配
  if (!hand.some((t: any) => t.id === tileId)) {
    return { ok: false, reason: '你没有这张牌', code: 'no_such_tile' };
  }
  return { ok: true };
}

/**
 * 计算认领选项 (碰/杠/胡)
 *
 * @param hand 玩家手牌
 * @param melds 玩家副露数
 * @param tile 弃牌
 * @param canWinFn 和牌判定函数 (注入, 避免循环依赖)
 * @param tileKeyFn 牌键函数 (注入)
 * @returns 选项数组 ['win', 'kong', 'pong'] 等
 */
export function calcClaimOptions(
  hand: SimpleTile[],
  melds: number,
  tile: SimpleTile,
  canWinFn: (hand: SimpleTile[], meldCount: number) => boolean,
  tileKeyFn: (t: SimpleTile) => string
): string[] {
  const opts: string[] = [];
  // 胡(点炮): 暗牌+该牌 能和
  if (canWinFn(hand.concat([tile]), melds)) opts.push('win');
  const cnt = hand.filter((t) => tileKeyFn(t) === tileKeyFn(tile)).length;
  // 可以杠的时候也能选碰 (cnt>=3 时同时给 kong 和 pong, 让玩家自主选择)
  if (cnt >= 3) {
    opts.push('kong');
    opts.push('pong');
  } else if (cnt >= 2) {
    opts.push('pong');
  }
  return opts;
}

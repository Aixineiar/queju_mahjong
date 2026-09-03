// ============================================================
// server/timers.ts — 自动超时代打 (防挂机)
// ============================================================
// 投骰子/发牌/出牌长时间无操作时服务器自动代打, 避免一个玩家挂机卡死整局。
// NODE_ENV=test 下禁用 (TEST_MODE), 保证 e2e 测试时序确定;
// MANUAL_TEST 保持真实节奏。
//
// core 经 getCore() 晚绑定: GameCore 构造时 host 就需要
// clearAutoTimers/scheduleXxxTimer, 而 core 实例此时还不存在。
// ------------------------------------------------------------
import { DICE_ORDER, PHASE } from '../public/proto/protocol.mjs';
import type { GameCore } from '../lib/game-core.ts';
import { TIMING, tick, TEST_MODE } from './scheduler.ts';
import { logger } from './logger.ts';

export interface AutoTimers {
  scheduleActionTimer(seat: number): void;
  scheduleDiceTimer(): void;
  scheduleDealTimer(): void;
  clearDiceTimer(): void;
  clearAutoTimers(): void;
}

export function createAutoTimers(getCore: () => GameCore): AutoTimers {
  let actionTimer: NodeJS.Timeout | null = null;
  let actionTimerToken = 0;
  let diceTimer: NodeJS.Timeout | null = null;
  let diceTimerToken = 0;
  let dealTimer: NodeJS.Timeout | null = null;
  let dealTimerToken = 0;

  function clearActionTimer() {
    if (actionTimer) {
      clearTimeout(actionTimer);
      actionTimer = null;
    }
    actionTimerToken++;
  }
  function clearDiceTimer() {
    if (diceTimer) {
      clearTimeout(diceTimer);
      diceTimer = null;
    }
    diceTimerToken++;
  }
  function clearDealTimer() {
    if (dealTimer) {
      clearTimeout(dealTimer);
      dealTimer = null;
    }
    dealTimerToken++;
  }

  function scheduleActionTimer(seat: number) {
    if (TEST_MODE) return;
    const core = getCore();
    clearActionTimer();
    const token = actionTimerToken;
    actionTimer = tick(() => {
      actionTimer = null;
      if (token !== actionTimerToken || core.gameOver || core.phase !== PHASE.PLAY || core.currentTurn !== seat) return;
      const hand = core.hands[seat];
      if (!hand.length) return;
      logger.warn('game', '出牌超时, 服务器自动代打', { seat });
      // 摸切: 优先打出刚摸进的那张。随机出牌会把刚摸到的听牌/胡牌张打掉,
      // 对这个玩家是纯粹的损失, 也不符合麻将惯例。摸到的牌已被副露取走时
      // (例如暗杠后) 才回退到随机。
      let pickIdx = hand.findIndex((t) => t.id === core.lastDrawnTileId[seat]);
      if (pickIdx < 0) pickIdx = Math.floor(Math.random() * hand.length);
      const tile = hand.splice(pickIdx, 1)[0];
      // 弃牌坐标改由客户端按 idx 自行计算, 服务端只发 idx
      core.performDiscard(seat, tile, true);
    }, TIMING.turnTimeout);
  }

  function scheduleDiceTimer() {
    if (TEST_MODE) return;
    const core = getCore();
    clearDiceTimer();
    if (core.phase !== PHASE.DICE || core.diceCursor >= DICE_ORDER.length) return;
    const seat = DICE_ORDER[core.diceCursor];
    const token = diceTimerToken;
    diceTimer = tick(() => {
      diceTimer = null;
      if (token !== diceTimerToken || core.phase !== PHASE.DICE || core.diceCursor >= DICE_ORDER.length) return;
      if (DICE_ORDER[core.diceCursor] !== seat) return;
      logger.warn('game', '投骰子超时, 服务器自动代投', { seat });
      core.rollDiceFor(seat);
    }, TIMING.diceTimeout);
  }

  function scheduleDealTimer() {
    if (TEST_MODE) return;
    const core = getCore();
    clearDealTimer();
    const token = dealTimerToken;
    dealTimer = tick(() => {
      dealTimer = null;
      if (token !== dealTimerToken || core.phase !== PHASE.DEAL) return;
      logger.warn('game', '发牌超时, 服务器自动开始发牌', { dealer: core.dealer });
      core.runDealSequence(core.dealer, false);
    }, TIMING.dealTimeout);
  }

  function clearAutoTimers() {
    clearActionTimer();
    clearDiceTimer();
    clearDealTimer();
  }

  return { scheduleActionTimer, scheduleDiceTimer, scheduleDealTimer, clearDiceTimer, clearAutoTimers };
}

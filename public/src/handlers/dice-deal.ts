// ============================================================
// handlers/dice-deal.ts — 骰子与发牌消息处理
// ============================================================
// 处理骰子阶段、发牌阶段、回合切换:
// PHASE, DICE_TURN, DICE_ROLL_START, DICE_RESULT,
// DEAL, DEAL_END, TURN_CHANGE
import { gameState } from '../state/game-state.ts';
import { handState } from '../state/hand-state.ts';
import type { ServerMsg } from './index.ts';
import { sceneRefs } from '../state/scene-refs.ts';
import { networkRefs } from '../state/network-refs.ts';
import { DIR_NAME, PHASE, MY_SEAT, handTrack, seatTotal, slotAlong } from '../constants.ts';
import { T, fmtFill } from '../i18n/index.ts';
import {
  createStandTile,
  createStandTileBack,
  relayoutOpp,
  resetBoard,
  forceCompleteResetAnim,
  highlightLastDiscard,
} from '../board.ts';
import {
  toast,
  setPhaseUI,
  updateRoundIndicator,
  updateDiscardBtn,
  hideClaimBar,
  renderPlayers,
  startTurnCountdown,
  stopTurnCountdown,
  hideWinOverlay,
  autoSortEnabled,
  pushLog,
  updateWallMeter,
  WALL_METER_CAPACITY,
  clearDiscardFeed,
  setTenpaiHint,
} from '../ui.ts';
import {
  popWallTile,
  popWallTileJumpDeal,
  showDiceResult,
  startJumpDeal,
  setWallStart,
  setDealerMark,
} from '../scene.ts';
import { flyTileTo } from '../animation/tile-anims.ts';
import { world } from '../physics.ts';
import * as interaction from '../interaction.ts';
import { playSound } from '../audio.ts';

function onPhase(m: ServerMsg) {
  setPhaseUI(m.phase);
  // 圈风/局数/本场 (DICE/DEAL/PLAY 阶段的服务器消息附带; WAITING 无附带, 保留上次显示)
  if ((m as any).roundWind) updateRoundIndicator(m as any);
  // 牌墙余量同步显示 (PHASE.DICE/DEAL/PLAY 各阶段刷新, PLAY 时由 TURN_CHANGE 推送)
  if (networkRefs.ui.wallCount) {
    networkRefs.ui.wallCount.textContent =
      m.phase === PHASE.PLAY && typeof (m as any).wallRemaining === 'number'
        ? String((m as any).wallRemaining)
        : m.phase === PHASE.WAITING || m.phase === PHASE.DICE
          ? '—'
          : networkRefs.ui.wallCount.textContent || '—';
  }
  // 余牌计量条: 新局重建时回满刻度, PLAY 按实际余量
  if (m.phase === PHASE.PLAY && typeof (m as any).wallRemaining === 'number') {
    updateWallMeter((m as any).wallRemaining);
  } else if (m.phase === PHASE.DICE) {
    updateWallMeter(WALL_METER_CAPACITY); // 满刻度 83 (136-53), 单一来源 ui.ts
  }
  if (m.phase === PHASE.DICE) {
    const willAnimate = gameState.gameEnded;
    gameState.gameEnded = false;
    for (let s = 0; s < 4; s++) gameState.playerInfo[s].dice = null;
    renderPlayers();
    resetBoard(willAnimate, () => {
      // 动画结束后, 如果当前轮到本玩家投骰子, 补显示投骰子按钮
      // (服务器可能在动画期间已广播 DICE_TURN, onDiceTurn 因 boardAnimEndTime 延后了)
      if (gameState.pendingDiceTurnForMe) {
        gameState.pendingDiceTurnForMe = false;
        _showDiceTurnUIForMe();
      }
    });
    toast(willAnimate ? T.toastWallReshuffle : T.toastWallResetStart);
  } else if (m.phase === PHASE.DEAL) {
    gameState.dealerSeat = m.dealer;
    gameState.myDealer = m.dealer === MY_SEAT;
    gameState.gameEnded = false;
    gameState._jumpDealStarted = false; // 重置跳牌阶段标记
    setDealerMark(m.dealer); // 桌面庄家位标记
    // 再来一局时 PHASE.DEAL 可能在重整牌墙动画期间到达, 此时牌墙还没重建好
    gameState._pendingWallStart =
      m.diceSum && m.diceMin ? { dealer: m.dealer, diceSum: m.diceSum, diceMin: m.diceMin } : null;
    hideWinOverlay(); // 同上: 必须取消定时器, 只移除 show 类不够
    hideClaimBar();
    clearDiscardFeed();
    setTenpaiHint(null);
    for (const s of [0, 1, 2, 3]) {
      for (const g of handState.meldGroups[s])
        for (const o of g.objs) {
          sceneRefs.seatPivot!.remove(o.mesh);
          if (o.body) world.removeBody(o.body);
        }
      handState.meldGroups[s] = [];
    }
    pushLog(fmtFill(T.logDealerFmt, { dir: DIR_NAME[m.dealer] }), 'vio');
    renderPlayers();
    if (gameState.myDealer) {
      if (networkRefs.ui.dealBtn) (networkRefs.ui.dealBtn as any).disabled = false;
      if (networkRefs.ui.dealCenter) networkRefs.ui.dealCenter.classList.add('show');
      toast(fmtFill(T.toastYouDealerFmt, { dir: DIR_NAME[m.dealer] }), 2500);
    } else {
      if (networkRefs.ui.dealCenter) networkRefs.ui.dealCenter.classList.remove('show');
      toast(fmtFill(T.toastDealerWaitFmt, { dir: DIR_NAME[m.dealer] }), 2000);
    }
  } else if (m.phase === PHASE.PLAY) {
    gameState.currentTurn = m.turn;
    if (networkRefs.ui.turnText) {
      networkRefs.ui.turnText.textContent = DIR_NAME[m.turn] + (m.turn === MY_SEAT ? T.turnTagMe : '');
    }
    updateDiscardBtn();
    pushLog(T.logPhasePlay, 'acc');
    if (m.turn === MY_SEAT) {
      toast(T.toastYourTurn, 1500);
      startTurnCountdown();
    } else {
      stopTurnCountdown();
    }
    renderPlayers();
  }
}

function _showDiceTurnUIForMe() {
  if (!networkRefs.ui.diceCenter || !networkRefs.ui.diceSub || !networkRefs.ui.rollBtn) return;
  networkRefs.ui.diceSub!.textContent = T.diceSubYourTurn;
  networkRefs.ui.diceCenter.classList.add('show');
  networkRefs.ui.rollBtn.disabled = false;
}

function onDiceTurn(m: ServerMsg) {
  if (!networkRefs.ui.diceCenter || !networkRefs.ui.diceSub || !networkRefs.ui.rollBtn) return;
  if (m.seat === MY_SEAT) {
    if (gameState.boardAnimEndTime && Date.now() < gameState.boardAnimEndTime) {
      gameState.pendingDiceTurnForMe = true;
      // 仍然更新副文本, 让玩家知道轮到自己了
      networkRefs.ui.diceSub!.textContent = T.diceSubWaitRearrange;
      networkRefs.ui.diceCenter.classList.remove('show'); // 不显示按钮, 只显示文字
      return;
    }
    _showDiceTurnUIForMe();
  } else {
    networkRefs.ui.diceCenter.classList.remove('show');
    networkRefs.ui.diceSub!.textContent = fmtFill(T.diceSubWaitFmt, { dir: DIR_NAME[m.seat] });
  }
}

function onDiceRollStart(_m?: ServerMsg) {
  // 客户端这里只隐藏投骰子按钮, 动画由 DICE_RESULT 触发 (原版完整动画)
  if (networkRefs.ui.diceCenter) networkRefs.ui.diceCenter.classList.remove('show');
}

function onDiceResult(m: ServerMsg) {
  // 骰子落定音效: 与翻滚动画同步起播 (三连击合成音)
  playSound('dice');
  // 点数文本 (toast + 玩家列表) 由动画 onComplete 回调显示, 不立即显示
  showDiceResult(m.values, () => {
    showDiceResultText(m.values, m.seat, m.sum);
  });
}

function onDeal(m: ServerMsg) {
  const toSeat = m.toSeat;
  const isMine = toSeat === MY_SEAT;
  // 重整牌墙的飞牌动画还在进行时立即同步完成,
  // 否则 wallTiles 顺序错乱, 发牌会从错误位置飞出
  forceCompleteResetAnim();
  if (gameState._pendingWallStart) {
    setWallStart(
      gameState._pendingWallStart.dealer,
      gameState._pendingWallStart.diceSum,
      gameState._pendingWallStart.diceMin
    );
    gameState._pendingWallStart = null;
  }
  // 第一个 jump:true 时启动跳牌阶段 (初始化取牌 offset 队列)
  if (m.jump && !gameState._jumpDealStarted) {
    startJumpDeal();
    gameState._jumpDealStarted = true;
  }
  const startPos = m.jump ? popWallTileJumpDeal() : popWallTile();
  const tr = handTrack(toSeat);
  const total = seatTotal(toSeat, gameState.dealerSeat);
  const along = slotAlong(m.handIdx, total);
  if (isMine) {
    const id = m.tile.id ?? ++handState.myIdCounter;
    const obj = createStandTile(m.tile.type, m.tile.value, id);
    sceneRefs.seatPivot!.add(obj.mesh);
    obj.body.position.set(startPos.x, startPos.y, startPos.z);
    handState.myHand[m.handIdx] = obj;
    flyTileTo(obj as never, along as never, tr.rotY, undefined);
  } else {
    const obj = createStandTileBack(++handState.myIdCounter);
    sceneRefs.seatPivot!.add(obj.mesh);
    obj.body.position.set(startPos.x, startPos.y, startPos.z);
    handState.oppHands[toSeat][m.handIdx] = obj;
    flyTileTo(obj as never, along as never, tr.rotY, undefined);
  }
}

function onDealEnd(_m?: ServerMsg) {
  if (networkRefs.ui.statusText) networkRefs.ui.statusText.textContent = T.statusDealDone;
  // 服务器可能自动开始发牌 (庄家超时), 客户端此时没人点过按钮, 主动收起发牌面板
  if (networkRefs.ui.dealCenter) networkRefs.ui.dealCenter.classList.remove('show');
  updateDiscardBtn();
  renderPlayers();
  setTimeout(() => {
    // 开局自动理牌。发牌是按 handIdx (发牌顺序) 落位的, 与牌面顺序无关,
    // 所以发完必然是乱序的。自动理牌必须同时覆盖摸牌路径 (onDrawBc) 与开局
    // 这一次, 否则玩家要手动点一次「整理」才排好。
    if (autoSortEnabled()) {
      interaction.sortMyHand();
    }
    interaction.recomputeSlots();
    interaction.relayoutHand(false);
    for (const seat of [0, 1, 2, 3]) relayoutOpp(seat);
  }, 600);
}

function onTurnChange(m: ServerMsg) {
  gameState.currentTurn = m.seat;
  gameState.lastDiscardBy = m.lastDiscardBy;
  // TURN_CHANGE 广播附带 wallRemaining, 实时刷新顶栏余牌计数 + 计量条
  if (networkRefs.ui.wallCount && typeof (m as any).wallRemaining === 'number') {
    networkRefs.ui.wallCount.textContent = String((m as any).wallRemaining);
    updateWallMeter((m as any).wallRemaining);
  }
  if (networkRefs.ui.turnText) {
    networkRefs.ui.turnText.textContent = DIR_NAME[m.seat] + (m.seat === MY_SEAT ? T.turnTagMe : '');
  }
  hideClaimBar();
  updateDiscardBtn();
  renderPlayers();
  highlightLastDiscard();
  if (m.seat === MY_SEAT) {
    toast(T.toastYourTurn, 1200);
    startTurnCountdown();
  } else {
    stopTurnCountdown();
  }
}

// 这样玩家看到完整的翻滚+落定动画后, 点数才出现 (toast + 玩家列表)
function showDiceResultText(values: any, seat: any, sum: any) {
  gameState.playerInfo[seat].dice = values;
  renderPlayers();
  if (seat === MY_SEAT) {
    toast(fmtFill(T.toastDiceRolledFmt, { sum, a: values[0], b: values[1] }), 2200);
  }
}

export { onPhase, onDiceTurn, onDiceRollStart, onDiceResult, onDeal, onDealEnd, onTurnChange, showDiceResultText };

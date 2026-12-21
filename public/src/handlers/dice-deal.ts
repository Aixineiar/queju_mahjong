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
import { PHASE, MY_SEAT, handTrack, seatTotal, slotAlong } from '../constants.ts';
import { T, fmtFill, dirLabel } from '../i18n/index.ts';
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
  syncTurnClock,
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
import { world } from '../core/physics.ts';
import * as interaction from '../interaction.ts';
import { playSound } from '../core/audio.ts';
import { asSeat, asInteger } from '../core/net-guard.ts';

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
    pushLog(fmtFill(T.logDealerFmt, { dir: dirLabel(m.dealer) }), 'vio');
    renderPlayers();
    if (gameState.myDealer) {
      if (networkRefs.ui.dealBtn) (networkRefs.ui.dealBtn as any).disabled = false;
      if (networkRefs.ui.dealCenter) networkRefs.ui.dealCenter.classList.add('show');
      toast(fmtFill(T.toastYouDealerFmt, { dir: dirLabel(m.dealer) }), 2500);
    } else {
      if (networkRefs.ui.dealCenter) networkRefs.ui.dealCenter.classList.remove('show');
      toast(fmtFill(T.toastDealerWaitFmt, { dir: dirLabel(m.dealer) }), 2000);
    }
  } else if (m.phase === PHASE.PLAY) {
    const turn = asSeat(m.turn);
    if (turn === undefined) return; // U-03: 非法座位不越界写状态
    gameState.currentTurn = turn;
    // 玩家行倒计时用服务端 remainingMs 锚定 (缺失时 syncTurnClock 退回满回合时长)
    syncTurnClock(m.remainingMs);
    if (networkRefs.ui.turnText) {
      networkRefs.ui.turnText.textContent = dirLabel(turn) + (turn === MY_SEAT ? T.turnTagMe : '');
    }
    updateDiscardBtn();
    pushLog(T.logPhasePlay, 'acc');
    if (turn === MY_SEAT) {
      toast(T.toastYourTurn, 1500);
      startTurnCountdown(m.remainingMs);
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
  const seat = asSeat(m.seat);
  if (seat === undefined) return; // U-03: 非法座位跳过
  if (seat === MY_SEAT) {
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
    networkRefs.ui.diceSub!.textContent = fmtFill(T.diceSubWaitFmt, { dir: dirLabel(seat) });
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
  // U-03: 座位与手牌索引守卫, 非法载荷跳过本条发牌
  const toSeat = asSeat(m.toSeat);
  const handIdx = asInteger(m.handIdx, 0, 13);
  if (toSeat === undefined || handIdx === undefined) return;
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
  const along = slotAlong(handIdx, total);
  if (isMine) {
    const id = m.tile.id ?? ++handState.myIdCounter;
    const obj = createStandTile(m.tile.type, m.tile.value, id);
    sceneRefs.seatPivot!.add(obj.mesh);
    obj.body.position.set(startPos.x, startPos.y, startPos.z);
    handState.myHand[handIdx] = obj;
    flyTileTo(obj as never, along as never, tr.rotY, undefined);
  } else {
    const obj = createStandTileBack(++handState.myIdCounter);
    sceneRefs.seatPivot!.add(obj.mesh);
    obj.body.position.set(startPos.x, startPos.y, startPos.z);
    const opp = (handState.oppHands[toSeat] ??= []);
    opp[handIdx] = obj;
    flyTileTo(obj as never, along as never, tr.rotY, undefined);
  }
}

function onDealEnd(_m?: ServerMsg) {
  if (networkRefs.ui.statusText) networkRefs.ui.statusText.textContent = T.statusDealDone;
  // 服务器可能自动开始发牌 (庄家超时), 客户端此时没人点过按钮, 主动收起发牌面板
  if (networkRefs.ui.dealCenter) networkRefs.ui.dealCenter.classList.remove('show');
  updateDiscardBtn();
  renderPlayers();
  // 开局自动理牌: 发牌是按 handIdx (发牌顺序) 落位的, 与牌面顺序无关, 发完必然是乱序的。
  // 必须在 DEAL_END 当场完成 —— 原先的 setTimeout(600ms) 会让庄家已经进入出牌阶段后
  // 的 600ms 里仍看到一副乱序手牌 (用户反馈: 刚发完牌不生效, 要摸一张才排好)。
  // 注意: 发牌步进 55/80ms 短于发牌飞行 110ms, DEAL_END 时最后一张可能还在空中;
  // 不能只 relayoutHand(false) —— 旧飞行补间后续帧会按旧终点把位置覆盖回去,
  // 改由 settleDealHand 先收尾仍在飞的发牌补间, 再吸附到排序后的槽位。
  // 自动理牌关闭时保持发牌顺序, 飞行补间也不打断 (与原先行为一致)。
  const autoSort = autoSortEnabled();
  if (autoSort) interaction.sortMyHand();
  interaction.recomputeSlots();
  if (autoSort) interaction.settleDealHand();
  for (const seat of [0, 1, 2, 3]) relayoutOpp(seat);
}

function onTurnChange(m: ServerMsg) {
  const seat = asSeat(m.seat);
  if (seat === undefined) return; // U-03: 非法座位跳过本条回合切换
  gameState.currentTurn = seat;
  gameState.lastDiscardBy = m.lastDiscardBy;
  // TURN_CHANGE 带服务端剩余毫秒; 同一座位续杠/补牌也会重置, 所以每次都重锚。
  syncTurnClock(m.remainingMs);
  // TURN_CHANGE 广播附带 wallRemaining, 实时刷新顶栏余牌计数 + 计量条
  if (networkRefs.ui.wallCount && typeof (m as any).wallRemaining === 'number') {
    networkRefs.ui.wallCount.textContent = String((m as any).wallRemaining);
    updateWallMeter((m as any).wallRemaining);
  }
  if (networkRefs.ui.turnText) {
    networkRefs.ui.turnText.textContent = dirLabel(seat) + (seat === MY_SEAT ? T.turnTagMe : '');
  }
  hideClaimBar();
  updateDiscardBtn();
  renderPlayers();
  highlightLastDiscard();
  if (seat === MY_SEAT) {
    toast(T.toastYourTurn, 1200);
    startTurnCountdown(m.remainingMs);
  } else {
    stopTurnCountdown();
  }
}

// 这样玩家看到完整的翻滚+落定动画后, 点数才出现 (toast + 玩家列表)
function showDiceResultText(values: any, seat: any, sum: any) {
  const validSeat = asSeat(seat);
  if (validSeat === undefined) return; // U-03: 非法座位不越界写 playerInfo
  gameState.playerInfo[validSeat].dice = values;
  renderPlayers();
  if (validSeat === MY_SEAT) {
    toast(fmtFill(T.toastDiceRolledFmt, { sum, a: values[0], b: values[1] }), 2200);
  }
}

export { onPhase, onDiceTurn, onDiceRollStart, onDiceResult, onDeal, onDealEnd, onTurnChange, showDiceResultText };

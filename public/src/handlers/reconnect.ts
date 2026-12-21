// ============================================================
// handlers/reconnect.ts — 重连状态恢复
// ============================================================
// 处理 RECONNECT_STATE 消息: applyReconnectState (主) + restore* 恢复子函数
import * as THREE from 'three';
import * as CANNON from '../core/physics.ts';
import { gameState } from '../state/game-state.ts';
import type { ServerMsg } from './index.ts';
import { handState } from '../state/hand-state.ts';
import { sceneRefs } from '../state/scene-refs.ts';
import { interactionState } from '../state/interaction-state.ts';
import { networkRefs } from '../state/network-refs.ts';
import {
  MY_SEAT,
  STAND_TILE_Y,
  GROUND_Y,
  HALF_D,
  EMISSIVE,
  handTrack,
  slotAlong,
  alongToWorld,
  discardCell,
  tileSortKey,
} from '../constants.ts';
import {
  resetBoard,
  createStandTile,
  createStandTileBack,
  obtainTileObj,
  setEmissive,
  highlightLastDiscard,
  syncDiscardLayouts,
  syncMeldLayouts,
} from '../board.ts';
import {
  hideLoader,
  toast,
  renderPlayers,
  updateDiscardBtn,
  showClaimBar,
  hideClaimBar,
  showWinOverlay,
  updateRoundIndicator,
  updateWallMeter,
  setTenpaiHint,
  startTurnCountdown,
  stopTurnCountdown,
  syncTurnClock,
  autoSortEnabled,
} from '../ui.ts';
import { reconnectClaimRemaining, reconnectSelfOptionsRemaining, reconnectTurnRemaining } from '../core/timing.ts';
import { layFlatTile, meldAlong } from '../animation/tile-anims.ts';
import { setWallStart, setDealerMark } from '../scene.ts';
import { T, phaseName, fmtFill, dirLabel } from '../i18n/index.ts';
import { buildWallMesh } from '../wall-ops.ts';
import * as interaction from '../interaction.ts';
import { yawQuat, restBody } from '../core/geo.ts';
import {
  buildClaimOfferButtons,
  buildSelfOptionButtons,
  tenpaiHintsSubtitle,
  claimOfferSubtitle,
} from '../ui/claim-buttons.ts';
import { filterReconnectSelfOptions } from '../core/claim-text.ts';
import { asSeat } from '../core/net-guard.ts';

// 完整重连状态恢复, 主函数仅是调用序列
function applyReconnectState(m: ServerMsg) {
  resetBoard();
  restorePhase(m);
  updateRoundIndicator(m as any); // 圈风/局数/本场
  restoreDice(m);
  restoreMyHand(m);
  restoreOppHands(m);
  restoreMelds(m);
  restoreDiscards(m);
  // 第五轮：副露最终统一吸附旧桌角外沿（restoreMelds 初放 + syncMeldLayouts(false) 按实际
  // 牌数 3/4 列纠正加杠等状态），无动画；弃牌仍按实际张数幂等吸附居中。
  syncDiscardLayouts(false);
  syncMeldLayouts(false);
  restoreWallConsumption(m); // 根据已发手牌消耗牌墙
  restoreLastDiscard(m); // 恢复最后弃牌高亮
  restoreUI(m);
  restoreClaimAndSelfOptions(m); // 恢复认领窗口/自摸选项
  hideLoader();
  toast(T.toastReconnected, 2000);
}

// 恢复最后弃牌的高亮 (箭头)
function restoreLastDiscard(m: any) {
  if (m.lastDiscardId != null) {
    gameState.lastDiscardId = m.lastDiscardId;
    gameState.lastDiscardBy = m.lastDiscardBy >= 0 ? m.lastDiscardBy : -1;
    // 旧注释声称「highlightLastDiscard 已在 restoreDiscards 中被 tossDiscard
    // 隐式触发」是错的 — restoreDiscards 直接 set position, 不调 tossDiscard 也不调
    // highlightLastDiscard。重连后必须显式调 highlightLastDiscard() 才能恢复弃牌箭头 +
    // emissive 高亮, 否则要等下一次 TURN_CHANGE 才生效。
    highlightLastDiscard();
  }
}

// 恢复认领窗口 (CLAIM_OFFER) 和自摸选项 (SELF_OPTIONS), 与实时路径共用按钮构建
function restoreClaimAndSelfOptions(m: any) {
  // 先清掉可能残留的旧选项条: 重连期间服务端可能已经推进过回合
  hideClaimBar();
  setTenpaiHint(null);
  if (m.claimOffer) {
    showClaimBar(
      buildClaimOfferButtons(m.claimOffer.options || []),
      claimOfferSubtitle(m.claimOffer.fromSeat, m.claimOffer.tile),
      { remainingMs: reconnectClaimRemaining(m.claimOffer), deadline: m.claimOffer.deadline }
    );
  } else if (m.selfOptions) {
    // NEW-001: 即使旧服务端仍把 selfOptions 塞进 mustDiscardOnly 重连包, 也不显示自摸/杠。
    const so = filterReconnectSelfOptions(m.selfOptions, !!m.mustDiscardOnly);
    const btns = buildSelfOptionButtons(so);
    const hints = tenpaiHintsSubtitle(so.tenpaiHints);
    setTenpaiHint(hints);
    if (btns.length) {
      // UI-05: 用服务端发来的剩余毫秒恢复自摸选项倒计时, 不能按完整 60s 重算。
      // 旧服务端没有 remaining 字段时不编造满时长 (显示无倒计时的操作条)。
      const remainingMs = reconnectSelfOptionsRemaining(m);
      showClaimBar(btns, hints ? hints + T.claimActionableSuffix : T.claimActionableOnly, { remainingMs });
    } else if (hints) {
      showClaimBar([{ label: T.claimContinue, cls: 'pass', onClick: () => hideClaimBar() }], hints, null, {
        hintOnly: true,
      });
    }
  }
}

// 重连后根据服务端 wallCursor/wallBackCursor 标记牌墙消耗
// 服务端 buildReconnectState 返回 wallCursor=dealCursor / wallBackCursor=backCursor,
// 客户端直接用这两个权威值, 不再自己推算
// wallCursor 语义 = "已取数", 与 setWallStart 的 0 起点、服务端 dealCursor 完全对齐
// (骰子留作牌尾的几张已在 setWallStart 里重排到数组末尾, 不计入已取数)
function restoreWallConsumption(m: any) {
  // 先用骰子信息重排 wallTiles(与服务端对齐)
  if (m.dealer != null && m.dealerDiceSum != null && m.dealerDiceMin != null && m.dealerDiceSum > 0) {
    setWallStart(m.dealer, m.dealerDiceSum, m.dealerDiceMin);
  }

  // 牌墙头消耗(发牌 + 正常摸牌) — 服务端 dealCursor 是重排后的累计取牌数
  const frontConsumed = m.wallCursor != null ? m.wallCursor : 0;
  // 牌墙尾消耗(杠后摸牌) — 服务端 backCursor 是从 deck.length-1 递减的索引, 转成消耗数
  const backConsumed = m.wallBackCursor != null ? (m.wallTotal != null ? m.wallTotal - 1 - m.wallBackCursor : 0) : 0;

  // 标记前 frontConsumed 张 wallRecords 为 taken: 统一标记后一次性重建合并几何
  const frontSkip = Math.min(frontConsumed, sceneRefs.wallRecords.length);
  for (let i = 0; i < frontSkip; i++) {
    const rec = sceneRefs.wallRecords[i];
    if (rec && !rec.taken) rec.taken = true;
  }
  sceneRefs.wallCursor = frontSkip;

  // 标记前 backConsumed 张 wallBackRecords 为 taken
  const backSkip = Math.min(backConsumed, sceneRefs.wallBackRecords.length);
  for (let i = 0; i < backSkip; i++) {
    const rec = sceneRefs.wallBackRecords[i];
    if (rec && !rec.taken) rec.taken = true;
  }
  sceneRefs.wallBackCursor = backSkip;

  // 重建合并 mesh (一次完成)
  buildWallMesh();
}

// 子函数 1: 恢复 phase / dealer / currentTurn / gameEnded
function restorePhase(m: any) {
  gameState.phase = m.phase;
  // U-03: 庄家/当前座位索引守卫, 非法值不越界写状态
  const dealer = asSeat(m.dealer);
  const currentTurn = asSeat(m.currentTurn);
  if (dealer !== undefined) {
    gameState.dealerSeat = dealer;
    gameState.myDealer = dealer === MY_SEAT;
    setDealerMark(dealer); // 桌面庄家位标记
  }
  if (currentTurn !== undefined) gameState.currentTurn = currentTurn;
  gameState.gameEnded = !!m.gameOver;
  // 注意: 不调 setPhaseUI, 它会关掉所有 UI, 我们手动恢复
  if (networkRefs.ui.statusText) {
    networkRefs.ui.statusText.textContent = phaseName(m.phase);
  }
}

// 子函数 2: 恢复骰子结果
function restoreDice(m: any) {
  if (!m.diceResults) return;
  for (const seatStr of Object.keys(m.diceResults)) {
    // U-03: 字符串键转座位号, 非 0..3 的 NaN/越界键跳过, 不越界写 playerInfo
    const seat = asSeat(Number(seatStr));
    if (seat === undefined) continue;
    gameState.playerInfo[seat].dice = m.diceResults[seat];
  }
  renderPlayers();
}

// 重连/SYNC 恢复手牌时的顺序: 自动理牌开启时按 tileSortKey 稳定排序
// (与 DEAL_END 开局整理、onDrawBc 摸牌插入的顺序完全一致), 关闭时保持服务端原序。
// 服务端 yourHand 按发牌+摸牌的原始顺序返回, 不排序的话重连/失步恢复会回到乱序,
// 直到下一次摸牌才被插回有序 (用户反馈『只有摸牌阶段才生效』的另一条路径)。
function orderReconnectHand(yourHand: any[], autoSort: boolean): any[] {
  if (!autoSort) return yourHand;
  return yourHand.slice().sort((a: any, b: any) => tileSortKey(a) - tileSortKey(b));
}

// 子函数 3: 恢复自己手牌 (正面朝上)
function restoreMyHand(m: any) {
  if (!m.yourHand || !m.yourHand.length) return;
  const tr = handTrack(MY_SEAT);
  // 自动理牌开启时: 先按牌序排好再逐张落位 → 重连第一帧就是排序态 (没有先乱后整的闪烁)。
  // 不修改 m.yourHand 原数组, 也不改 tile.id/引用语义 (createStandTile 仍按 id 建牌)。
  const ordered = orderReconnectHand(m.yourHand, autoSortEnabled());
  const total = ordered.length;
  ordered.forEach((tile: any, idx: any) => {
    const obj = createStandTile(tile.type, tile.value, tile.id);
    sceneRefs.seatPivot!.add(obj.mesh);
    const along = slotAlong(idx, total);
    const pos = alongToWorld(MY_SEAT as number, along as number);
    obj.body.position.set(pos.x, STAND_TILE_Y, pos.z);
    const q = yawQuat(tr.rotY);
    obj.body.quaternion.set(q.x, q.y, q.z, q.w);
    obj.body.type = CANNON.Body.KINEMATIC;
    restBody(obj.body);
    interactionState.dirtyBodies.set(obj.body, obj.mesh);
    handState.myHand.push(obj);
  });
  interaction.recomputeSlots();
}

// 子函数 4: 恢复别人手牌 (牌背)
function restoreOppHands(m: any) {
  for (let s = 0; s < 4; s++) {
    if (s === MY_SEAT) continue;
    const cnt = m.handCounts[s] || 0;
    const tr = handTrack(s);
    const q = yawQuat(tr.rotY);
    const opp = (handState.oppHands[s] ??= []);
    for (let i = 0; i < cnt; i++) {
      const obj = createStandTileBack(++handState.myIdCounter);
      sceneRefs.seatPivot!.add(obj.mesh);
      const along = slotAlong(i, cnt);
      const pos = alongToWorld(s as number, along as number);
      obj.body.position.set(pos.x, STAND_TILE_Y, pos.z);
      obj.body.quaternion.set(q.x, q.y, q.z, q.w);
      obj.body.type = CANNON.Body.KINEMATIC;
      restBody(obj.body);
      interactionState.dirtyBodies.set(obj.body, obj.mesh);
      opp.push(obj);
    }
  }
}

// 子函数 5: 恢复副露
function restoreMelds(m: any) {
  if (!m.melds) return;
  for (let s = 0; s < 4; s++) {
    const seatMelds = m.melds[s] || [];
    const groups = (handState.meldGroups[s] ??= []);
    seatMelds.forEach((md: any, slot: any) => {
      const objs: any[] = [];
      const prevKinds = groups.map((g: any) => g.kind);
      md.tiles.forEach((tv: any, col: any) => {
        const isBack = md.kind === 'ckong' && (col === 0 || col === 3);
        const obj = obtainTileObj(s, tv, isBack);
        setEmissive(obj.mesh, EMISSIVE.OFF);
        layFlatTile(obj, s, meldAlong(s, slot, col, prevKinds));
        objs.push(obj);
      });
      groups.push({ meldIdx: slot, slot, objs, kind: md.kind });
    });
  }
}

// 子函数 6: 恢复弃牌堆
function restoreDiscards(m: any) {
  if (!m.discards) return;
  for (let s = 0; s < 4; s++) {
    const arr = m.discards[s] || [];
    arr.forEach((tile: any, idx: any) => {
      const id = tile.id ?? ++handState.myIdCounter;
      const obj = createStandTile(tile.type, tile.value, id);
      sceneRefs.seatPivot!.add(obj.mesh);
      // 第三轮「四方归序」：按该家实际张数 arr.length 精确居中（两参默认 42 会当成满员布局）
      const cell = discardCell(s, idx, arr.length);
      const tr = handTrack(s);
      const yaw = yawQuat(tr.rotY);
      const flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
      const q = yaw.multiply(flat);
      obj.body.position.set(cell.x, GROUND_Y + HALF_D, cell.z);
      obj.body.quaternion.set(q.x, q.y, q.z, q.w);
      obj.body.type = CANNON.Body.KINEMATIC;
      restBody(obj.body);
      interactionState.dirtyBodies.set(obj.body, obj.mesh);
      handState.discardTiles.push({ id: tile.id, obj, bySeat: s });
    });
  }
}

// 子函数 7: 按阶段恢复 UI
function restoreUI(m: any) {
  // 重连后立即用权威游标推算牌墙余量并显示 (TURN_CHANGE 不会重发)
  if (networkRefs.ui.wallCount && m.wallCursor != null && m.wallBackCursor != null && m.wallTotal != null) {
    const remaining = Math.max(0, m.wallBackCursor - m.wallCursor + 1);
    networkRefs.ui.wallCount.textContent = String(remaining);
    updateWallMeter(remaining);
  } else if (networkRefs.ui.wallCount) {
    networkRefs.ui.wallCount.textContent = '—';
  }
  if (m.phase === 'dice') {
    if (m.diceCursor !== undefined && m.diceOrder) {
      // U-03: 座位索引守卫, 非法当前骰子座位跳过 UI 恢复
      const curSeat = asSeat(m.diceOrder[m.diceCursor]);
      if (curSeat === undefined) return;
      if (curSeat === MY_SEAT) {
        if (networkRefs.ui.diceCenter) networkRefs.ui.diceCenter.classList.add('show');
        if (networkRefs.ui.diceSub) networkRefs.ui.diceSub!.textContent = T.diceSubYourTurn;
        if (networkRefs.ui.rollBtn) networkRefs.ui.rollBtn.disabled = false;
      } else {
        if (networkRefs.ui.diceCenter) networkRefs.ui.diceCenter.classList.remove('show');
        if (networkRefs.ui.diceSub)
          networkRefs.ui.diceSub!.textContent = fmtFill(T.diceSubWaitFmt, { dir: dirLabel(curSeat) });
      }
    }
  } else if (m.phase === 'deal') {
    if (gameState.myDealer) {
      if (networkRefs.ui.dealBtn) (networkRefs.ui.dealBtn as any).disabled = false;
      if (networkRefs.ui.dealCenter) networkRefs.ui.dealCenter.classList.add('show');
    } else {
      if (networkRefs.ui.dealCenter) networkRefs.ui.dealCenter.classList.remove('show');
    }
  } else if (m.phase === 'play') {
    // UI-05: 出牌回合重连也恢复回合计时。turnRemainingMs 仅在有在跑的 action timer
    // 时是非负数 (认领窗/未 turnReady 为 null) — 为 null 时清掉旧计时, 不编造 60s。
    const turnRemaining = reconnectTurnRemaining(m);
    stopTurnCountdown();
    syncTurnClock(turnRemaining ?? null);
    const turn = asSeat(m.currentTurn);
    if (turn !== undefined && networkRefs.ui.turnText) {
      networkRefs.ui.turnText.textContent = dirLabel(turn) + (turn === MY_SEAT ? T.turnTagMe : '');
    }
    updateDiscardBtn();
    if (m.isMyTurn) {
      if (turnRemaining !== undefined) startTurnCountdown(turnRemaining);
      toast(m.mustDiscardOnly ? T.toastPongDiscard : T.toastYourTurn, 2000);
    }
  }
  if (m.gameOver) {
    if (networkRefs.ui.winTitle) networkRefs.ui.winTitle.textContent = T.winEndedTitle;
    if (networkRefs.ui.winInfo) networkRefs.ui.winInfo.textContent = T.winEndedInfo;
    showWinOverlay();
  }
}

export { applyReconnectState, orderReconnectHand };

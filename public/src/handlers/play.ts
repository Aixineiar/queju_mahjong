// ============================================================
// handlers/play.ts — 出牌/认领/副露消息处理
// ============================================================
// 处理出牌阶段消息: DISCARD_BC, DRAW_BC, CLAIM_OFFER, SELF_OPTIONS, MELD_BC
// WIN_BC 与 RESTART_PROGRESS 见 handlers/win.ts
import { gameState } from '../state/game-state.ts';
import { handState } from '../state/hand-state.ts';
import type { ServerMsg } from './index.ts';
import { sceneRefs } from '../state/scene-refs.ts';
import { interactionState } from '../state/interaction-state.ts';
import {
  MY_SEAT,
  DIR_NAME,
  STAND_TILE_Y,
  CFG,
  EMISSIVE,
  handTrack,
  discardCell,
  tileSortKey,
  tileLabel,
} from '../constants.ts';
import { T, fmtFill } from '../i18n/index.ts';
import {
  createStandTile,
  createStandTileBack,
  relayoutOpp,
  setEmissive,
  highlightLastDiscard,
  obtainTileObj,
} from '../board.ts';
import {
  toast,
  updateDiscardBtn,
  hideClaimBar,
  showClaimBar,
  CLAIM_LABEL,
  autoSortEnabled,
  pushLog,
  pushDiscard,
  setTenpaiHint,
  renderPlayers,
} from '../ui.ts';
import { playSound } from '../audio.ts';
import { flyTileTo, flyToFlat, layFlatTile, meldAlong, tossDiscard } from '../animation/tile-anims.ts';
import { popWallTile, popWallTileBack } from '../scene.ts';
import { world } from '../physics.ts';
import * as interaction from '../interaction.ts';
import { emit, EV } from '../events.ts';
import {
  buildClaimOfferButtons,
  buildSelfOptionButtons,
  tenpaiHintsSubtitle,
  claimOfferSubtitle,
} from '../claim-buttons.ts';

function onDiscardBc(m: ServerMsg) {
  // 任何一次出牌落地都意味着上一轮的自摸选项/认领窗口已失效:
  // 服务端在超时后直接代打 (不下发撤销消息), 不在这里收起选项条的话,
  // 玩家会看到一组点了也无效的按钮。
  hideClaimBar();
  // 落牌音效: 自己的牌已在 finalizeThrow 播过, 这里只给别家/代打补上
  if (m.bySeat !== MY_SEAT) playSound('discard');
  // 记录弃牌起点 = AI 手牌末位坐标 (或 MY_SEAT 超时代打的手牌坐标)。
  // 起点必须取自手牌位置: 若直接把牌放到弃牌槽, tossDiscard 的起点等于终点,
  // 动画退化为原地起跳, 看起来像牌"凭空出现"在弃牌槽里。
  let startX: number | null = null;
  let startZ: number | null = null;
  if (m.bySeat === MY_SEAT) {
    // 自己的弃牌: 本地已处理 (主动打出) 则跳过;
    // 服务器超时自动代打时本地手牌还持有这张牌, 需要同步移除
    if (handState.discardTiles.some((d: any) => d.id === m.tileId)) return;
    const mi = handState.myHand.findIndex((o: any) => o.id === m.tileId);
    if (mi >= 0) {
      const o = handState.myHand.splice(mi, 1)[0];
      // 记录手牌坐标作为新 obj 的动画起点
      startX = o.mesh.position.x;
      startZ = o.mesh.position.z;
      sceneRefs.seatPivot!.remove(o.mesh);
      if (o.body) world.removeBody(o.body);
      if (interactionState.selected === o) interaction.clearSelect();
      emit(EV.HAND_CHANGED);
      toast(T.toastAutoDiscard, 2200);
    }
  } else if (handState.oppHands[m.bySeat] && handState.oppHands[m.bySeat].length) {
    const back = handState.oppHands[m.bySeat].pop();
    // 记录 AI 手牌末位坐标作为新 obj 的动画起点
    startX = back!.mesh.position.x;
    startZ = back!.mesh.position.z;
    sceneRefs.seatPivot!.remove(back!.mesh);
    if (back!.body) world.removeBody(back!.body);
    relayoutOpp(m.bySeat);
  }
  // 弃牌落点改由客户端按服务端下发的 idx 计算 (单一布局源 discardCell),
  // 兼容旧版本无 idx 字段时按当前弃牌数兜底
  const idx =
    typeof m.idx === 'number' ? m.idx : handState.discardTiles.filter((d: any) => d.bySeat === m.bySeat).length;
  const placed = discardCell(m.bySeat, idx);
  const tr = handTrack(m.bySeat);
  const rotY = tr.rotY;
  const tv = m.tile || { type: 'feng', value: '白' };
  const id = m.tileId ?? ++handState.myIdCounter;
  const obj = createStandTile(tv.type, tv.value, id);
  sceneRefs.seatPivot!.add(obj.mesh);
  // 起点: 优先用记录的手牌末位坐标, 兑底用弃牌槽 (原行为)
  obj.body.position.set(startX ?? placed.x, STAND_TILE_Y, startZ ?? placed.z);
  obj.body.quaternion.set(0, 0, 0, 1);
  handState.discardTiles.push({ id: m.tileId, obj, bySeat: m.bySeat });
  gameState.lastDiscardId = m.tileId;
  gameState.lastDiscardBy = m.bySeat;
  tossDiscard(obj, placed.x, placed.z, rotY);
  highlightLastDiscard();
  // 战况日志: 出牌流 (含超时代打)
  pushLog(fmtFill(T.logDiscardFmt, { dir: DIR_NAME[m.bySeat], tile: tileLabel(m.tile) }), 'sys');
  // 右侧"最近弃牌流" (即使之后被碰/杠吃掉也保留在流里)
  pushDiscard(m.bySeat, m.tile || null);
  // 自己出牌后, 上一轮听牌提示失效
  if (m.bySeat === MY_SEAT) setTenpaiHint(null);
  renderPlayers();
}

function onDrawBc(m: ServerMsg) {
  // 摸牌音效 (自己与对家都播, 让"轮转"有听觉反馈)
  playSound('draw');
  const startPos = m.fromBack ? popWallTileBack() : popWallTile();
  const sp = CFG.tile.w + CFG.spacing.handGap;
  if (m.bySeat === MY_SEAT && m.tile) {
    const id = m.tile.id ?? ++handState.myIdCounter;
    const obj = createStandTile(m.tile.type, m.tile.value, id);
    sceneRefs.seatPivot!.add(obj.mesh);
    obj.body.position.set(startPos.x, startPos.y, startPos.z);
    const tr = handTrack(MY_SEAT);
    // 自动理牌开关 (默认开) — 摸牌按 tileSortKey 插入手牌右侧位置, 触发让位动画
    if (autoSortEnabled()) {
      const myKey = tileSortKey(obj as any);
      let i = 0;
      while (i < handState.myHand.length && tileSortKey(handState.myHand[i] as any) <= myKey) i++;
      handState.myHand.splice(i, 0, obj);
      emit(EV.HAND_CHANGED); // 通知 interaction recomputeSlots + relayoutHand(让位)
      interaction.relayoutHand(true, obj);
      const along = handState.handSlotPos[i];
      flyTileTo(obj, along, tr.rotY, () => {
        toast(T.toastDrawn, 1000);
      });
    } else {
      const n0 = handState.myHand.length;
      const along = (n0 - (n0 - 1) / 2) * sp;
      handState.myHand.push(obj);
      flyTileTo(obj, along, tr.rotY, () => {
        toast(T.toastDrawn, 1000);
      });
    }
    updateDiscardBtn();
  } else {
    const obj = createStandTileBack(++handState.myIdCounter);
    sceneRefs.seatPivot!.add(obj.mesh);
    obj.body.position.set(startPos.x, startPos.y, startPos.z);
    const n0 = handState.oppHands[m.bySeat].length;
    const along = (n0 - (n0 - 1) / 2) * sp;
    handState.oppHands[m.bySeat].push(obj);
    const tr = handTrack(m.bySeat);
    flyTileTo(obj as any, along as any, tr.rotY, null as any);
  }
  renderPlayers();
}

function onClaimOffer(m: ServerMsg) {
  showClaimBar(
    buildClaimOfferButtons(m.options || []),
    claimOfferSubtitle(m.fromSeat, m.tile || { type: 'feng', value: '白' }),
    m.deadline
  );
}

function onSelfOptions(m: ServerMsg) {
  const so = m as unknown as {
    canWin?: boolean;
    ckong?: { type: string; value: number | string }[];
    addKong?: { type: string; value: number | string }[];
    tenpaiHints?: {
      discard: { type: string; value: number | string } | null;
      waits: { type: string; value: number | string }[];
    }[];
  };
  const btns = buildSelfOptionButtons(so);
  const hints = tenpaiHintsSubtitle(so.tenpaiHints);
  // 左侧自己的玩家行也常驻显示听牌提示
  setTenpaiHint(hints);
  if (!btns.length) {
    // 无可操作但有听牌提示: 仍展示提示条 (仅一个"继续"按钮)
    if (hints) {
      showClaimBar([{ label: T.claimContinue, cls: 'pass', onClick: () => hideClaimBar() }], hints, 0);
    }
    return;
  }
  // deadline: 服务端按 turnTimeout 下发的绝对时间戳, 到点后服务端会代打;
  // 0/缺失时按"无服务器超时"处理 (旧服务端), 不显示倒计时。
  const deadline = typeof (m as { deadline?: number }).deadline === 'number' ? m.deadline : 0;
  showClaimBar(btns, hints ? hints + T.claimActionableSuffix : T.claimActionableOnly, deadline);
}

function onMeldBc(m: ServerMsg) {
  // 碰/杠: 双音上行提示 (所有人共享同一广播, 播一次即可)
  playSound('meld');
  const seat = m.seat,
    kind = m.kind,
    tiles = m.tiles || [];
  // 构造 prevKinds: 前面所有组的 kind 数组, 用于 meldAlong 累加偏移
  const prevKinds = handState.meldGroups[seat].map((g: any) => g.kind);

  if (m.upgrade) {
    const g =
      handState.meldGroups[seat].find((x: any) => x.meldIdx === m.meldIdx) ||
      handState.meldGroups[seat][handState.meldGroups[seat].length - 1];
    const tv = tiles[tiles.length - 1];
    const obj = obtainTileObj(seat, tv, false);
    if (seat === MY_SEAT) {
      interaction.recomputeSlots();
      interaction.relayoutHand(true);
    }
    const prevKindsForUpgrade = handState.meldGroups[seat].filter((x: any) => x !== g).map((x: any) => x.kind);
    const targetAlong = meldAlong(seat, g ? g.slot : 0, 3, prevKindsForUpgrade);
    // 用 onDone 回调在帧率波动时也能精确吸附
    flyToFlat(obj as any, seat, targetAlong, () => {
      try {
        layFlatTile(obj, seat, targetAlong);
      } catch {
        /* 牌已被清理 */
      }
    });
    if (g) g.objs.push(obj);
    toast(fmtFill(T.toastAddKongFmt, { dir: DIR_NAME[seat] }), 1400);
    pushLog(fmtFill(T.logMeldFmt, { dir: DIR_NAME[seat], action: T.claimAddKong }), 'vio');
    renderPlayers();
    return;
  }
  let claimedObj = null;
  if (m.fromSeat >= 0 && m.fromSeat !== seat) {
    const claimedId = tiles[tiles.length - 1].id;
    const di = handState.discardTiles.findIndex((d: any) => d.id === claimedId);
    if (di >= 0) {
      claimedObj = handState.discardTiles[di].obj;
      handState.discardTiles.splice(di, 1);
    }
  }
  if (claimedObj) setEmissive(claimedObj.mesh, EMISSIVE.OFF);
  if (interactionState.discardArrow) interactionState.discardArrow.visible = false;
  gameState.lastDiscardId = null;
  gameState.lastDiscardObj = null;
  interactionState.arrowToken++;

  const slot = handState.meldGroups[seat].length;
  const objs: any[] = [];
  // 碰: 3 张 (2 手牌 + 1 弃牌); 明杠: 4 张 (3 手牌 + 1 弃牌); 暗杠: 4 张全手牌
  const handTiles = kind === 'ckong' ? tiles.slice() : tiles.slice(0, tiles.length - 1);
  // 每张牌动画完成时各自吸附到精确位置, 帧率波动也不影响;
  // 取消路径同样有保证: animation/core.ts 的 finish 机制让被取消的动画
  // 吸附到终点并触发 onDone, 不再需要 setTimeout 时长兜底
  const settle = (obj: any, targetAlong: number) => () => {
    try {
      layFlatTile(obj, seat, targetAlong);
    } catch {
      /* 牌已被清理 */
    }
  };
  let col = 0;
  handTiles.forEach((tv: any) => {
    const isBack = kind === 'ckong' && (col === 0 || col === 3);
    const obj = obtainTileObj(seat, tv, isBack);
    setEmissive(obj.mesh, EMISSIVE.OFF);
    const targetAlong = meldAlong(seat, slot, col, prevKinds);
    flyToFlat(obj as any, seat, targetAlong, settle(obj, targetAlong));
    objs.push(obj);
    col++;
  });
  if (seat === MY_SEAT) {
    interaction.recomputeSlots();
    interaction.relayoutHand(true);
  } else relayoutOpp(seat);
  if (claimedObj) {
    const targetAlong = meldAlong(seat, slot, col, prevKinds);
    flyToFlat(claimedObj as any, seat, targetAlong, settle(claimedObj, targetAlong));
    objs.push(claimedObj as any);
  }
  handState.meldGroups[seat].push({ meldIdx: m.meldIdx, slot, objs, kind });
  toast(`${DIR_NAME[seat]} ${(CLAIM_LABEL as any)[kind] || ''}`, 1400);
  // 战况日志: 副露动作
  pushLog(fmtFill(T.logMeldFmt, { dir: DIR_NAME[seat], action: (CLAIM_LABEL as any)[kind] || kind }), 'vio');
  renderPlayers();
}

export { onDiscardBc, onDrawBc, onClaimOffer, onSelfOptions, onMeldBc };

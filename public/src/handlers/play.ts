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
import { MY_SEAT, STAND_TILE_Y, CFG, EMISSIVE, handTrack, discardCell, tileSortKey, tileLabel } from '../constants.ts';
import { T, fmtFill, dirLabel } from '../i18n/index.ts';
import {
  createStandTile,
  createStandTileBack,
  relayoutOpp,
  setEmissive,
  highlightLastDiscard,
  obtainTileObj,
  syncDiscardLayouts,
  syncMeldLayouts,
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
import { playSound } from '../core/audio.ts';
import { flyTileTo, flyToFlat, layFlatTile, meldAlong, tossDiscard } from '../animation/tile-anims.ts';
import { popWallTile, popWallTileBack } from '../scene.ts';
import { world } from '../core/physics.ts';
import * as interaction from '../interaction.ts';
import { emit, EV } from '../core/events.ts';
import {
  buildClaimOfferButtons,
  buildSelfOptionButtons,
  tenpaiHintsSubtitle,
  claimOfferSubtitle,
} from '../ui/claim-buttons.ts';
import { showMeldCallout } from '../ui/feedback-ui.ts';
import { asSeat, asArray, hasMeldGroup } from '../core/net-guard.ts';

function onDiscardBc(m: ServerMsg) {
  // 任何一次出牌落地都意味着上一轮的自摸选项/认领窗口已失效:
  // 服务端在超时后直接代打 (不下发撤销消息), 不在这里收起选项条的话,
  // 玩家会看到一组点了也无效的按钮。
  hideClaimBar();
  // U-03: 座位索引守卫 — 非法座位不越界取 oppHands/playerInfo, 本条消息跳过
  const seat = asSeat(m.bySeat);
  if (seat === undefined) return;
  // 落牌音效: 自己的牌已在 finalizeThrow 播过, 这里只给别家/代打补上
  if (seat !== MY_SEAT) playSound('discard');
  // 记录弃牌起点 = AI 手牌末位坐标 (或 MY_SEAT 超时代打的手牌坐标)。
  // 起点必须取自手牌位置: 若直接把牌放到弃牌槽, tossDiscard 的起点等于终点,
  // 动画退化为原地起跳, 看起来像牌"凭空出现"在弃牌槽里。
  let startX: number | null = null;
  let startZ: number | null = null;
  if (seat === MY_SEAT) {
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
  } else {
    const opp = (handState.oppHands[seat] ??= []);
    if (opp.length) {
      const back = opp.pop();
      // 记录 AI 手牌末位坐标作为新 obj 的动画起点
      startX = back!.mesh.position.x;
      startZ = back!.mesh.position.z;
      sceneRefs.seatPivot!.remove(back!.mesh);
      if (back!.body) world.removeBody(back!.body);
      relayoutOpp(seat);
    }
  }
  // 弃牌落点改由客户端按服务端下发的 idx 计算 (单一布局源 discardCell),
  // 兼容旧版本无 idx 字段时按当前弃牌数兜底
  const countBefore = handState.discardTiles.filter((d: any) => d.bySeat === seat).length;
  const idx = typeof m.idx === 'number' ? m.idx : countBefore;
  // 第三轮「四方归序」：totalAfter=该家落牌后的实际张数 → 按实际张数精确居中
  const totalAfter = Math.max(countBefore + 1, idx + 1);
  const placed = discardCell(seat, idx, totalAfter);
  const tr = handTrack(seat);
  const rotY = tr.rotY;
  const tv = m.tile || { type: 'feng', value: '白' };
  const id = m.tileId ?? ++handState.myIdCounter;
  const obj = createStandTile(tv.type, tv.value, id);
  sceneRefs.seatPivot!.add(obj.mesh);
  // 起点: 优先用记录的手牌末位坐标, 兑底用弃牌槽 (原行为)
  obj.body.position.set(startX ?? placed.x, STAND_TILE_Y, startZ ?? placed.z);
  obj.body.quaternion.set(0, 0, 0, 1);
  handState.discardTiles.push({ id: m.tileId, obj, bySeat: seat });
  gameState.lastDiscardId = m.tileId;
  gameState.lastDiscardBy = seat;
  // 旧牌按新张数重新居中（半格平移动画 200ms）；新牌排他，走 tossDiscard 抛物线
  syncDiscardLayouts(true, [seat], obj);
  tossDiscard(obj, placed.x, placed.z, rotY);
  // 副露固定旧桌角外沿，不随弃牌数变化；调用仅作幂等同步（无位移）。
  syncMeldLayouts(true, [seat]);
  highlightLastDiscard();
  // 战况日志: 出牌流 (含超时代打)
  pushLog(fmtFill(T.logDiscardFmt, { dir: dirLabel(seat), tile: tileLabel(m.tile) }), 'sys');
  // 右侧"最近弃牌流" (即使之后被碰/杠吃掉也保留在流里)
  pushDiscard(seat, m.tile || null);
  // 自己出牌后, 上一轮听牌提示失效
  if (seat === MY_SEAT) setTenpaiHint(null);
  renderPlayers();
}

function onDrawBc(m: ServerMsg) {
  // 摸牌音效 (自己与对家都播, 让"轮转"有听觉反馈)
  playSound('draw');
  // U-03: 座位索引守卫, 非法座位跳过本条摸牌
  const seat = asSeat(m.bySeat);
  if (seat === undefined) return;
  const startPos = m.fromBack ? popWallTileBack() : popWallTile();
  const sp = CFG.tile.w + CFG.spacing.handGap;
  if (seat === MY_SEAT && m.tile) {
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
    const opp = (handState.oppHands[seat] ??= []);
    const n0 = opp.length;
    const along = (n0 - (n0 - 1) / 2) * sp;
    opp.push(obj);
    const tr = handTrack(seat);
    flyTileTo(obj as any, along as any, tr.rotY, null as any);
  }
  renderPlayers();
}

function onClaimOffer(m: ServerMsg) {
  showClaimBar(
    buildClaimOfferButtons(m.options || []),
    claimOfferSubtitle(m.fromSeat, m.tile || { type: 'feng', value: '白' }),
    { remainingMs: m.remainingMs, deadline: m.deadline }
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
      showClaimBar([{ label: T.claimContinue, cls: 'pass', onClick: () => hideClaimBar() }], hints, null, {
        hintOnly: true,
      });
    }
    return;
  }
  // remainingMs = 服务端发送时的相对剩余 (单调时钟锚定, 不受本机钟偏影响);
  // 旧服务端仅有绝对 deadline 时交给 timing.ts 做兼容回退; 两者皆缺则不显示倒计时。
  showClaimBar(btns, hints ? hints + T.claimActionableSuffix : T.claimActionableOnly, {
    remainingMs: m.remainingMs,
    deadline: m.deadline,
  });
}

/** MELD_BC 反馈 hook: 碰/明杠/暗杠/续杠形成时的题字 callout (仅表现层, 不改任何牌/坐标/顺序) */
function showMeldFeedback(m: ServerMsg, tiles: { type: string; value: number | string }[]): void {
  const last = tiles.length ? tiles[tiles.length - 1] : null;
  const from = typeof m.fromSeat === 'number' ? m.fromSeat : -1;
  showMeldCallout({
    seat: m.seat,
    kind: m.upgrade ? 'addKong' : String(m.kind || 'pong'),
    upgrade: !!m.upgrade,
    fromSeat: from,
    mySeat: MY_SEAT,
    seatName: gameState.playerInfo[m.seat]?.name || '',
    fromName: from >= 0 ? gameState.playerInfo[from]?.name || '' : '',
    tile: last ? tileLabel(last) : '',
  });
}

function onMeldBc(m: ServerMsg) {
  // 碰/杠: 双音上行提示 (所有人共享同一广播, 播一次即可)
  playSound('meld');
  // U-03: 座位索引守卫, 非法座位跳过本条副露
  const seat = asSeat(m.seat);
  if (seat === undefined) return;
  const kind = m.kind;
  const tiles = asArray<{ type: string; value: string | number; id?: number }>(m.tiles);
  const groups = (handState.meldGroups[seat] ??= []);

  if (m.upgrade) {
    const g = groups.find((x: any) => x.meldIdx === m.meldIdx) || groups[groups.length - 1];
    const tv = tiles[tiles.length - 1];
    const obj = obtainTileObj(seat, tv, false);
    if (seat === MY_SEAT) {
      interaction.recomputeSlots();
      interaction.relayoutHand(true);
    }
    if (g) {
      // 加杠后该组 3→4 列：整家按实际列数重排旧桌角外沿（后续组顺延 .84）
      g.objs.push(obj);
      syncMeldLayouts(true, [seat]);
    } else {
      // 防御：找不到副露组时退回旧外沿落位（正常协议不会走到）
      const targetAlong = meldAlong(seat, 0, 3, []);
      flyToFlat(obj as any, seat, targetAlong, () => {
        try {
          layFlatTile(obj, seat, targetAlong);
        } catch {
          /* 牌已被清理 */
        }
      });
    }
    toast(fmtFill(T.toastAddKongFmt, { dir: dirLabel(seat) }), 1400);
    pushLog(fmtFill(T.logMeldFmt, { dir: dirLabel(seat), action: T.claimAddKong }), 'vio');
    showMeldFeedback(m, tiles);
    renderPlayers();
    return;
  }
  // U-14: 按 seat+meldIdx 幂等去重 — 重复广播/回放同一副露不再二次入列、重复动画
  if (hasMeldGroup(groups, seat, m.meldIdx)) return;
  let claimedObj = null;
  let claimedFromSeat = -1;
  if (m.fromSeat >= 0 && m.fromSeat !== seat && tiles.length) {
    const claimedId = tiles[tiles.length - 1].id;
    const di = handState.discardTiles.findIndex((d: any) => d.id === claimedId);
    if (di >= 0) {
      claimedObj = handState.discardTiles[di].obj;
      handState.discardTiles.splice(di, 1);
      claimedFromSeat = m.fromSeat;
    }
  }
  // 第三轮：被吃家弃牌 −1 → 剩余弃牌按新张数重新居中（与新 total 的末行同轴）
  if (claimedFromSeat >= 0) syncDiscardLayouts(true, [claimedFromSeat]);
  if (claimedObj) setEmissive(claimedObj.mesh, EMISSIVE.OFF);
  if (interactionState.discardArrow) interactionState.discardArrow.visible = false;
  gameState.lastDiscardId = null;
  gameState.lastDiscardObj = null;
  interactionState.arrowToken++;

  const slot = groups.length;
  const objs: any[] = [];
  // 碰: 3 张 (2 手牌 + 1 弃牌); 明杠: 4 张 (3 手牌 + 1 弃牌); 暗杠: 4 张全手牌
  const handTiles = kind === 'ckong' ? tiles.slice() : tiles.slice(0, tiles.length - 1);
  // 第五轮：落点统一由 board.syncMeldLayouts → meldTargets(seat, groups) 给出 →
  // 旧 meldAlong/flatSlot 桌角外沿（3 张碰 / 4 张明杠暗杠补杠续杠按实际列数累计）。
  // 逐张吸附由 tweenBody 的 onDone/取消收尾保证（帧率波动也精确到位）。
  let col = 0;
  handTiles.forEach((tv: any) => {
    const isBack = kind === 'ckong' && (col === 0 || col === 3);
    const obj = obtainTileObj(seat, tv, isBack);
    setEmissive(obj.mesh, EMISSIVE.OFF);
    objs.push(obj);
    col++;
  });
  if (seat === MY_SEAT) {
    interaction.recomputeSlots();
    interaction.relayoutHand(true);
  } else relayoutOpp(seat);
  if (claimedObj) objs.push(claimedObj as any);
  groups.push({ meldIdx: m.meldIdx, slot, objs, kind });
  // 本组入列后整家副露按实际列数落回旧桌角外沿（新增/加杠会改变总宽 → 后续组顺延）；
  // 被吃家弃牌由上面 syncDiscardLayouts 按新张数居中，副露位置与弃牌数无关。
  syncMeldLayouts(true, claimedFromSeat >= 0 && claimedFromSeat !== seat ? [seat, claimedFromSeat] : [seat]);
  // U-14: 未知 kind 给友好兜底标签, 不再输出空串
  const meldLabel = (CLAIM_LABEL as any)[kind] || T.claimUnknown;
  toast(`${dirLabel(seat)} ${meldLabel}`, 1400);
  // 战况日志: 副露动作
  pushLog(fmtFill(T.logMeldFmt, { dir: dirLabel(seat), action: meldLabel }), 'vio');
  showMeldFeedback(m, tiles);
  renderPlayers();
}

export { onDiscardBc, onDrawBc, onClaimOffer, onSelfOptions, onMeldBc };

// ============================================================
// ui.ts — DOM UI 「雅座」(顶栏 / 对局面板 / 场况面板 / 战况 / 行动坞 / 弹卡)
// ------------------------------------------------------------
// 信息架构 (2026-10 重构, 对应用户诉求第 6 条):
//   · 顶栏常驻: 雀印 / 房间码 / 圈局 / 余牌+进度 / 方位 / 阶段 / 当前
//   · 左侧「对局」面板常驻: 4 行玩家 (分数、副露/弃牌/手牌、当前倒计时、听牌提示)
//   · 右侧「场况」面板常驻: 余牌大进度、庄家/当前/阶段/房间、最近弃牌流、
//     整理/自动理牌/速度/音效/帮助/设置 (全部平铺, 不再藏工具按钮) + 余牌统计 Tab
//   · 左下战况日志常驻 (最近 8 条可视, 最多保留 40 条)
//   · 底部行动坞常驻: 有行动显示行动, 无行动显示"等待其他玩家"
//   · <768px: 上拉 sheet (对局/场况/战况) + 固定行动坞; 面板展开时 3D 上移缩小
//
// 对 handlers 暴露的函数签名保持兼容, 消息处理层无需感知视觉重构。
// 所有动态 DOM 走 DOM API (玩家名防注入), 不拼 innerHTML。
// ------------------------------------------------------------
import { DIR_NAME, PHASE, CFG, TURN_TIMEOUT_MS, MY_SEAT, ROOM_CODE, SINGLE_MODE, tileLabel } from './constants.ts';
import { T, phaseName, roundMetaText, fmtFill } from './i18n/index.ts';
import { playSound } from './audio.ts';
import { gameState } from './state/game-state.ts';
import { handState, myTotalTiles } from './state/hand-state.ts';
import { interactionState } from './state/interaction-state.ts';
import { emit, EV } from './events.ts';
import { renderVisibleStats } from './visible-stats.ts';

function $<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

/** 建元素小工具: 所有动态 DOM 都走 DOM API, 不经 innerHTML 拼接 (玩家名防注入) */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function isMobile(): boolean {
  return window.matchMedia('(max-width: 767px)').matches;
}

// ============ toast 轻提示 ============
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function toast(msg: any, dur = 1600) {
  const t = $('toast');
  if (!t) return;
  t.textContent = msg ?? '';
  t.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), dur);
}

// ============ 原生 <dialog> 弹窗统一开关 ============
function showWinOverlay(): void {
  const d = $<HTMLDialogElement>('winOverlay');
  if (!d || d.open) return;
  d.showModal();
}

function hideErrorOverlay(): void {
  const d = $<HTMLDialogElement>('errorOverlay');
  if (!d || !d.open) return;
  d.close();
}

function showError(title: any, msg: any) {
  const d = $<HTMLDialogElement>('errorOverlay');
  if (!d) return;
  const t = $('errorTitle');
  const m = $('errorMsg');
  if (t) t.textContent = title || T.errorTitle;
  if (m) m.textContent = msg || '';
  if (!d.open) d.showModal();
}

// 错误分级。主判定: 服务端下发的机器可读 code; 文案正则仅作为旧服务端回退。
function handleServerError(msg: any, code?: unknown) {
  const severe = /没有这张牌|内部错误|即将关闭|非法 JSON|缺少 type/;
  const desync = /没有这张牌|不是你的回合|等待碰杠胡处理|tileId 非法|内部错误/;
  const fatal = /游戏已开始|座位已被占用/;
  const CODE_DESYNC = new Set(['no_such_tile', 'not_your_turn', 'claim_active', 'invalid_tile_id', 'internal']);
  const isDesync = (typeof code === 'string' && CODE_DESYNC.has(code)) || (!code && desync.test(msg));
  if (fatal.test(msg)) {
    showError(T.errCannotJoin, msg);
    setTimeout(() => (location.href = 'index.html'), 2000);
    return;
  }
  if (typeof code === 'string' || severe.test(msg)) {
    if (isDesync) emit(EV.RESYNC_REQUEST);
    showError(T.errorTitle, msg);
    return;
  }
  toast(msg, 2000);
}

// ============ 玩家行 (左侧 4 行, 增量渲染) ============
interface PlayerRowRefs {
  root: HTMLElement;
  seat: HTMLElement;
  name: HTMLElement;
  score: HTMLElement;
  meld: HTMLElement;
  discard: HTMLElement;
  hand: HTMLElement;
  tagDealer: HTMLElement;
  tagTurn: HTMLElement;
  tagOff: HTMLElement;
  tagMe: HTMLElement;
  tagAi: HTMLElement;
  time: HTMLElement;
  tenpai: HTMLElement;
}
let _playerRows: PlayerRowRefs[] = [];

function buildPlayerRow(seat: number): PlayerRowRefs {
  const root = el('div', 'prow');
  root.dataset.seat = String(seat);
  root.setAttribute('role', 'listitem');

  const seatEl = el('div', 'p-seat', DIR_NAME[seat]);
  root.appendChild(seatEl);

  const main = el('div', 'p-main');
  const nameRow = el('div', 'p-name-row');
  const name = el('span', 'p-name');
  const tagDealer = el('span', 'tag tag-dealer', T.dealerTag);
  const tagTurn = el('span', 'tag tag-turn', T.turnNowTag);
  const tagAi = el('span', 'tag tag-ai', T.aiTag);
  const tagOff = el('span', 'tag tag-off', T.disconnectedTag);
  const tagMe = el('span', 'tag tag-me', T.meTag);
  for (const t of [tagDealer, tagTurn, tagAi, tagOff, tagMe]) t.hidden = true;
  nameRow.append(name, tagDealer, tagMe, tagAi, tagOff, tagTurn);
  const time = el('span', 'p-time num');
  time.hidden = true;
  nameRow.appendChild(time);
  main.appendChild(nameRow);

  const meta = el('div', 'p-meta');
  const score = el('span', 'p-score num');
  const stat = (labelKey: string) => {
    const w = el('span', 'p-stat');
    const i = el('i');
    i.textContent = T[labelKey];
    i.title =
      labelKey === 'statMeld' ? T.statMeldFull : labelKey === 'statDiscard' ? T.statDiscardFull : T.statHandFull;
    const b = el('b');
    w.append(i, b);
    return { w, b };
  };
  const sMeld = stat('statMeld');
  const sDiscard = stat('statDiscard');
  const sHand = stat('statHand');
  meta.append(score, sMeld.w, sDiscard.w, sHand.w);
  main.appendChild(meta);

  const tenpai = el('div', 'p-tenpai');
  tenpai.hidden = true;
  main.appendChild(tenpai);

  root.appendChild(main);
  return {
    root,
    seat: seatEl,
    name,
    score,
    meld: sMeld.b,
    discard: sDiscard.b,
    hand: sHand.b,
    tagDealer,
    tagTurn,
    tagOff,
    tagMe,
    tagAi,
    time,
    tenpai,
  };
}

let _tenpaiHint: string | null = null;
let _lastTurnSeat = -1;
let _turnEndAt = 0;
let _turnTimer: ReturnType<typeof setInterval> | null = null;

function stopTurnTimer() {
  if (_turnTimer) {
    clearInterval(_turnTimer);
    _turnTimer = null;
  }
  _lastTurnSeat = -1;
  _turnEndAt = 0;
  for (const r of _playerRows) {
    r.time.hidden = true;
    r.tagTurn.hidden = true;
  }
}

function syncTurnTimer() {
  const active = gameState.phase === PHASE.PLAY && gameState.currentTurn >= 0;
  if (!active) {
    stopTurnTimer();
    return;
  }
  if (gameState.currentTurn !== _lastTurnSeat) {
    stopTurnTimer();
    _lastTurnSeat = gameState.currentTurn;
    _turnEndAt = Date.now() + TURN_TIMEOUT_MS;
    _turnTimer = setInterval(updateTurnTime, 500);
  }
  updateTurnTime();
}

function updateTurnTime() {
  const active = gameState.phase === PHASE.PLAY && gameState.currentTurn >= 0;
  const left = active ? Math.max(0, Math.ceil((_turnEndAt - Date.now()) / 1000)) : 0;
  for (const r of _playerRows) {
    const seat = Number(r.root.dataset.seat);
    const on = active && seat === gameState.currentTurn;
    r.tagTurn.hidden = !on;
    r.time.hidden = !on;
    if (on) r.time.textContent = `${left}s`;
  }
}

function renderPlayers() {
  const box = $('playersBox');
  if (!box) return;
  if (_playerRows.length !== 4 || _playerRows.some((c) => c.root.parentElement !== box)) {
    box.textContent = '';
    _playerRows = [0, 1, 2, 3].map((s) => {
      const refs = buildPlayerRow(s);
      box.appendChild(refs.root);
      return refs;
    });
  }
  const inPlay = gameState.phase === PHASE.PLAY;
  for (let s = 0; s < 4; s++) {
    const p = gameState.playerInfo[s];
    const isTurn = inPlay && s === gameState.currentTurn;
    const refs = _playerRows[s];
    const meldCount = handState.meldGroups[s]?.length ?? 0;
    let discardCount = 0;
    for (const d of handState.discardTiles) if (d.bySeat === s) discardCount++;
    const handCount = s === MY_SEAT ? handState.myHand.length : (handState.oppHands[s]?.length ?? 0);
    const name = p.name || T.emptySeat;

    refs.root.classList.toggle('turn', isTurn);
    refs.root.classList.toggle('disconnected', !!p.disconnected);
    refs.root.setAttribute(
      'aria-label',
      fmtFill(T.seatAriaFmt, { dir: DIR_NAME[s], name }) + (isTurn ? ` · ${T.turnNowTag}` : '')
    );
    refs.seat.textContent = DIR_NAME[s];
    refs.name.textContent = name;
    refs.tagDealer.hidden = s !== gameState.dealerSeat;
    refs.tagMe.hidden = s !== MY_SEAT || !!p.disconnected;
    refs.tagOff.hidden = !p.disconnected;
    refs.tagAi.hidden = !(SINGLE_MODE && s !== MY_SEAT);
    refs.tagTurn.hidden = !isTurn;

    // 正负用 ▲/▼ + 符号双重编码: 色觉障碍用户不依赖红/绿也能分辨
    refs.score.className = 'p-score num' + (p.score > 0 ? ' pos' : p.score < 0 ? ' neg' : '');
    refs.score.textContent = (p.score > 0 ? '▲ +' : p.score < 0 ? '▼ ' : '') + p.score;

    refs.meld.textContent = String(meldCount);
    refs.discard.textContent = String(discardCount);
    refs.hand.textContent = String(handCount);
    refs.meld.parentElement!.title = fmtFill(T.statMeldFmt, { n: meldCount });
    refs.discard.parentElement!.title = fmtFill(T.statDiscardFmt, { n: discardCount });
    refs.hand.parentElement!.title = fmtFill(T.statHandFmt, { n: handCount });

    const hint = s === MY_SEAT ? _tenpaiHint : null;
    refs.tenpai.hidden = !hint;
    refs.tenpai.textContent = hint || '';
  }
  syncTurnTimer();
  updateSituationFacts();
  renderDiscardFeed();
  syncDock();
}

// ============ 右侧场况 ============
function setText(id: string, text: string) {
  const n = $(id);
  if (n) n.textContent = text;
}

function updateSituationFacts() {
  setText('rightDealer', gameState.dealerSeat >= 0 ? DIR_NAME[gameState.dealerSeat] : '—');
  setText(
    'rightTurn',
    gameState.currentTurn >= 0
      ? DIR_NAME[gameState.currentTurn] + (gameState.currentTurn === MY_SEAT ? T.turnTagMe : '')
      : '—'
  );
  setText('rightPhase', phaseName(gameState.phase));
  setText('rightRoom', ROOM_CODE || '—');
}

// ============ 最近弃牌流 ============
const DISCARD_FEED_MAX = 6;
let _discards: Array<{ seat: number; type: string; value: number | string }> = [];

/** 记一条弃牌 (由 handlers/play.ts 在 DISCARD_BC 时调用) */
function pushDiscard(seat: number, tile: { type: string; value: number | string } | null | undefined) {
  if (!tile) return;
  _discards.push({ seat, type: tile.type, value: tile.value });
  if (_discards.length > DISCARD_FEED_MAX) _discards.splice(0, _discards.length - DISCARD_FEED_MAX);
  renderDiscardFeed();
}

function clearDiscardFeed() {
  _discards = [];
  renderDiscardFeed();
}

/** 重连/刷新后若本地已有弃牌, 补一份到最近弃牌流 (仅在流为空时) */
function syncFeedFromState() {
  if (_discards.length || !handState.discardTiles.length) return;
  for (const d of handState.discardTiles.slice(-DISCARD_FEED_MAX)) {
    _discards.push({ seat: d.bySeat, type: d.obj.type, value: d.obj.value });
  }
  renderDiscardFeed();
}

function renderDiscardFeed() {
  const feed = $('discardFeed');
  if (!feed) return;
  syncFeedFromState();
  feed.textContent = '';
  if (!_discards.length) {
    feed.appendChild(el('li', 'discard-feed-empty', T.noDiscards));
    return;
  }
  for (let i = _discards.length - 1; i >= 0; i--) {
    const d = _discards[i];
    const li = el('li');
    const dot = el('span', 'dot ' + (d.type === 'wan' || d.type === 'tong' || d.type === 'tiao' ? d.type : 'feng'));
    dot.setAttribute('aria-hidden', 'true');
    const seat = el('span', 'd-seat', DIR_NAME[d.seat]);
    const tile = el('span', 'd-tile', tileLabel(d));
    li.append(dot, seat, tile);
    feed.appendChild(li);
  }
}

/** 自己一行显示的听牌提示 (由 SELF_OPTIONS 的 tenpaiHints 生成) */
function setTenpaiHint(hint: string | null) {
  _tenpaiHint = hint && hint.trim() ? hint : null;
  const row = _playerRows[MY_SEAT];
  if (row) {
    row.tenpai.hidden = !_tenpaiHint;
    row.tenpai.textContent = _tenpaiHint || '';
  }
}

// ============ 战况记录 ============
const LOG_MAX = 40;

/**
 * 追加一条战况日志。kind 决定配色: sys(默认灰)/acc(玉绿)/vio(黄铜)/pos(绿)/neg(朱砂)。
 * 日志面板常驻, 不再有未读红点。
 */
function pushLog(msg: string, kind: 'sys' | 'acc' | 'vio' | 'pos' | 'neg' = 'sys') {
  const feed = $('logFeed');
  if (!feed) return;
  const t = new Date();
  const ts = `${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
  const item = el('div', 'log-item ' + kind);
  item.appendChild(el('span', 'log-t num', ts));
  item.appendChild(el('span', 'log-msg', msg));
  feed.appendChild(item);
  while (feed.childElementCount > LOG_MAX) {
    feed.removeChild(feed.firstElementChild!);
  }
  feed.scrollTop = feed.scrollHeight;
  updateSituationFacts();
}

// ============ 工具弹卡 (帮助 / 设置) ============
type PopName = 'help' | 'settings' | 'log' | 'stats';
const POP_ID: Record<string, string> = {
  help: 'helpPop',
  settings: 'settingsPop',
};
const POP_BTN: Record<string, string> = {
  help: 'btnHelp',
  settings: 'btnSettings',
};

function setPopOpen(pop: PopName, open: boolean) {
  const id = POP_ID[pop];
  if (!id) return; // 战况/统计已常驻, 不再有独立弹卡
  const node = $(id);
  if (!node) return;
  node.classList.toggle('show', open);
  node.setAttribute('aria-hidden', String(!open));
  const btn = $(POP_BTN[pop]);
  if (btn) btn.setAttribute('aria-expanded', String(open));
}

function closeAllPops() {
  setPopOpen('help', false);
  setPopOpen('settings', false);
}

function togglePop(pop: 'help' | 'settings') {
  const node = $(POP_ID[pop]);
  const open = !!node?.classList.contains('show');
  closeAllPops();
  if (!open) setPopOpen(pop, true);
}

// ============ 余牌计量条 ============
// 满刻度 = 发牌结束后牌墙余量 = 136 - 53 = 83。
export const WALL_METER_CAPACITY = CFG.wall.perSide * CFG.wall.layers * 4 - 53;

function updateWallMeter(count: number) {
  const pct = Math.max(0, Math.min(100, (count / WALL_METER_CAPACITY) * 100)) + '%';
  const fill = $('wallMeterFill');
  if (fill) fill.style.width = pct;
  const rightFill = $('rightWallFill');
  if (rightFill) rightFill.style.width = pct;
  const rightNum = $('rightWallCount');
  if (rightNum) rightNum.textContent = String(count);
}

// ============ 圈风/局数/本场 ============
function updateRoundIndicator(m: { roundWind?: string; handNumber?: number; honba?: number }) {
  const node = $('roundText');
  if (!node) return;
  if (typeof m.roundWind !== 'string' || typeof m.handNumber !== 'number') return;
  node.textContent = roundMetaText(m.roundWind, m.handNumber, m.honba ?? 0);
}

// ============ 行动坞 / 出牌行 ============
const DOCK_ACTION_IDS = ['claimBar', 'diceCenter', 'dealCenter', 'restartFloat', 'playRow'];

function dockIdleText(): string {
  if (gameState.phase === PHASE.PLAY) {
    if (gameState.currentTurn >= 0 && gameState.currentTurn !== MY_SEAT) {
      return fmtFill(T.dockWaitingDirFmt, { dir: DIR_NAME[gameState.currentTurn] });
    }
    return T.dockWaiting;
  }
  if (gameState.phase === PHASE.DICE) return T.dockWaitDice;
  if (gameState.phase === PHASE.DEAL) return T.dockWaitDeal;
  return T.dockWaiting;
}

function syncDock() {
  const idle = $('dockIdle');
  if (!idle) return;
  const busy = DOCK_ACTION_IDS.some((id) => $(id)?.classList.contains('show'));
  idle.hidden = busy;
  if (!busy) {
    const txt = $('dockIdleText');
    if (txt) txt.textContent = dockIdleText();
  }
}

function syncPlayRow() {
  const row = $('playRow');
  if (!row) return;
  const myTurn = gameState.phase === PHASE.PLAY && gameState.currentTurn === gameState.MY_SEAT;
  row.classList.toggle('show', myTurn);
  syncDock();
}

function setPhaseUI(p: any) {
  gameState.phase = p;
  const status = $('statusText');
  if (status) status.textContent = phaseName(p);
  const diceCenter = $('diceCenter');
  if (diceCenter) diceCenter.classList.remove('show');
  if (p !== PHASE.DEAL) {
    const dealCenter = $('dealCenter');
    if (dealCenter) dealCenter.classList.remove('show');
  }
  syncPlayRow();
  syncTurnTimer();
  updateSituationFacts();
  if (p !== PHASE.PLAY) stopTurnCountdown();
  syncDock();
}

// 更新"打出"按钮状态 (含行动坞出牌行显隐)
function updateDiscardBtn() {
  const btn = $<HTMLButtonElement>('discardBtn');
  syncPlayRow();
  if (!btn) return;
  btn.disabled = !(
    gameState.phase === PHASE.PLAY &&
    gameState.currentTurn === MY_SEAT &&
    myTotalTiles() >= 14 &&
    interactionState.selected &&
    handState.myHand.includes(interactionState.selected)
  );
}

// ============ 认领卡 (碰 / 杠 / 胡 / 过) ============
let claimTimer: ReturnType<typeof setInterval> | null = null;
const CLAIM_LABEL = {
  get pong() {
    return T.claimPong;
  },
  get kong() {
    return T.claimKong;
  },
  get ckong() {
    return T.claimCkong;
  },
  get addKong() {
    return T.claimAddKong;
  },
  get win() {
    return T.claimWin;
  },
};

function hideClaimBar() {
  const bar = $('claimBar');
  const btns = $('claimBtns');
  if (bar) bar.classList.remove('show', 'urgent');
  if (btns) btns.textContent = '';
  if (claimTimer) {
    clearInterval(claimTimer);
    claimTimer = null;
  }
  syncDock();
}

function showClaimBar(buttons: any, subText: any, deadline: any) {
  const bar = $('claimBar');
  const btnsEl = $('claimBtns');
  const sub = $('claimSub');
  if (!bar || !btnsEl || !sub) return;
  btnsEl.textContent = '';
  let hasWin = false;
  for (const b of buttons) {
    const node = el('button', b?.cls ? `cb-${b.cls}` : 'cb');
    node.textContent = b?.label ?? '';
    if (b?.cls === 'win') hasWin = true;
    node.onclick = () => {
      hideClaimBar();
      b?.onClick?.();
    };
    btnsEl.appendChild(node);
  }
  bar.classList.toggle('urgent', hasWin);
  bar.classList.add('show');
  const hasDeadline = typeof deadline === 'number' && deadline > 0;
  const deadlineMs = hasDeadline ? deadline : 0;
  const updateLeft = () => {
    if (!hasDeadline) {
      sub.textContent = subText;
      return;
    }
    const leftMs = deadlineMs - Date.now();
    const left = Math.max(0, Math.ceil(leftMs / 1000));
    sub.textContent = subText + fmtFill(T.claimCountdownFmt, { sec: left });
    if (left <= 0) hideClaimBar();
  };
  updateLeft();
  if (claimTimer) clearInterval(claimTimer);
  claimTimer = hasDeadline ? setInterval(updateLeft, 250) : null;
  syncDock();
}

// ============ 回合倒计时 (仅本玩家回合) ============
let countdownTimer: ReturnType<typeof setInterval> | null = null;
const COUNTDOWN_LOW_MS = 10 * 1000;

function startTurnCountdown() {
  const wrap = $('countdownWrap');
  const text = $('countdownText');
  const bar = $('countdownBar');
  if (!wrap || !text || !bar) return;
  stopTurnCountdown();
  const deadline = Date.now() + TURN_TIMEOUT_MS;
  let lastTickSec = -1;
  wrap.classList.add('show');
  wrap.setAttribute('aria-hidden', 'false');
  syncPlayRow();
  const update = () => {
    const left = Math.max(0, deadline - Date.now());
    const sec = Math.ceil(left / 1000);
    text.textContent = `${T.countdownLabel} ${sec}s`;
    bar.style.width = `${(left / TURN_TIMEOUT_MS) * 100}%`;
    const low = left <= COUNTDOWN_LOW_MS;
    bar.classList.toggle('low', low);
    wrap.classList.toggle('low', low);
    if (low && sec !== lastTickSec) {
      lastTickSec = sec;
      playSound('tick');
    }
    if (left <= 0) stopTurnCountdown();
  };
  update();
  countdownTimer = setInterval(update, 250);
}

function stopTurnCountdown() {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  const wrap = $('countdownWrap');
  if (wrap) {
    wrap.classList.remove('show', 'low');
    wrap.setAttribute('aria-hidden', 'true');
  }
}

// ============ Loader ============
let loaderHidden = false;
function hideLoader() {
  if (loaderHidden) return;
  loaderHidden = true;
  const node = $('loader');
  if (node) node.classList.add('hide');
}

// ============ 胡牌弹窗 ============
let winOverlayTimer: ReturnType<typeof setTimeout> | null = null;
let winOverlayDismissed = false;
let winOverlayDismiss: (() => void) | null = null;

function resetWinOverlayState() {
  if (winOverlayTimer !== null) {
    clearTimeout(winOverlayTimer);
    winOverlayTimer = null;
  }
  if (winOverlayDismiss) {
    const d = $<HTMLDialogElement>('winOverlay');
    if (d) {
      try {
        d.removeEventListener('click', winOverlayDismiss);
      } catch {
        /* ignore */
      }
    }
  }
  winOverlayDismiss = null;
  winOverlayDismissed = false;
}

function hideWinOverlay(): void {
  resetWinOverlayState();
  const d = $<HTMLDialogElement>('winOverlay');
  if (d && d.open) d.close();
}

function armWinOverlayAutoDismiss(onAfterDismiss: () => void): void {
  resetWinOverlayState();
  winOverlayDismiss = () => {
    if (winOverlayDismissed) return;
    winOverlayDismissed = true;
    hideWinOverlay();
    onAfterDismiss();
  };
  const d = $<HTMLDialogElement>('winOverlay');
  if (d) d.addEventListener('click', winOverlayDismiss);
  winOverlayTimer = setTimeout(winOverlayDismiss, 4000);
}

// ============ 设置: 自动理牌 / 速度 ============
function autoSortEnabled(): boolean {
  try {
    return localStorage.getItem('mj_autosort') !== '0';
  } catch {
    return true;
  }
}
function toggleAutoSort(): boolean {
  const next = autoSortEnabled() ? '0' : '1';
  try {
    localStorage.setItem('mj_autosort', next);
  } catch {}
  return autoSortEnabled();
}
const _BASE_ANIM: Record<string, number> = {};
let _baseAnimCaptured = false;
function currentSpeed(): 1 | 2 {
  try {
    return (localStorage.getItem('mj_speed') === '2' ? 2 : 1) as 1 | 2;
  } catch {
    return 1;
  }
}
function applySpeed(mult: 1 | 2): void {
  if (!_baseAnimCaptured) {
    for (const k of ['dealFly', 'discard', 'meld', 'rearrange', 'dice', 'tipOver']) {
      _BASE_ANIM[k] = (CFG.anim as any)[k];
    }
    _baseAnimCaptured = true;
  }
  for (const k in _BASE_ANIM) {
    (CFG.anim as any)[k] = Math.max(40, Math.round(_BASE_ANIM[k] / mult));
  }
}

// ============ 面板折叠 / Tab / 上拉 sheet / 键盘 ============
type Side = 'left' | 'right';
let statsTimer: ReturnType<typeof setInterval> | null = null;
/** 展开动画的一次性计时器 (body.ui-expanding 只存活一次动画时长) */
let _expandTimer: ReturnType<typeof setTimeout> | null = null;

function loadCollapsed(side: Side): boolean {
  const key = `mj_ui_${side}`;
  try {
    const v = localStorage.getItem(key);
    if (v === '0' || v === '1') return v === '0';
  } catch {}
  if (window.innerWidth < 768) return true;
  if (window.innerWidth < 1024) return side === 'right';
  return false;
}

function applyCollapse(side: Side, collapsed: boolean, persist = true) {
  document.body.classList.toggle(`${side}-collapsed`, collapsed);
  // 展开时让面板从表头(按钮所在的横条)向下"展开" (game.css::panelUnroll)。
  // 左边面板的按钮在表头右上角, 展开理应像抽屉从表头往下拉出来; 之前 body 一
  // display:block, 面板高度瞬间从 44px 跳到 332px, 看起来像"从下面长出来"。
  if (!collapsed) {
    document.body.classList.add(`ui-expanding-${side}`);
    if (_expandTimer) clearTimeout(_expandTimer);
    _expandTimer = setTimeout(() => {
      document.body.classList.remove('ui-expanding-left', 'ui-expanding-right');
    }, 420);
  }
  const btn = $(side === 'left' ? 'leftToggle' : 'rightToggle');
  // 折叠态下整个表头都应该是按钮: CSS 已经把 .panel-toggle 铺满表头, 但表头的
  // 圆角/边框可能留下 1~4px 的"死区" (实测右下角仍有 4px 落在 header 上)。
  // 这里在表头上再兜一层事件: 点到的不是按钮本身、且当前是折叠态 → 直接展开。
  const panel = document.querySelector(side === 'left' ? '.panel-left' : '.panel-right');
  const head = panel?.querySelector('.panel-head') as HTMLElement | null;
  if (head && !head.dataset.toggleBound) {
    head.dataset.toggleBound = '1';
    head.addEventListener('click', (e) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('.panel-toggle')) return; // 按钮自己的 click 会处理
      if (document.body.classList.contains(`${side}-collapsed`)) toggleCollapse(side);
    });
  }
  if (btn) {
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.setAttribute('title', collapsed ? T.tipExpand : T.tipCollapse);
    const txt = btn.querySelector('.tg-txt');
    if (txt) txt.textContent = collapsed ? T.btnExpand : T.btnCollapse;
  }
  if (persist) {
    try {
      localStorage.setItem(`mj_ui_${side}`, collapsed ? '0' : '1');
    } catch {}
  }
}

function isShortDesktop(): boolean {
  return !isMobile() && window.innerHeight <= 520;
}

function toggleCollapse(side: Side) {
  if (isMobile()) {
    closeSheet();
    return;
  }
  // 短屏横屏: 对局面板是单行条, 点击展开为上限 200px 的浮层 (不压手牌)
  if (side === 'left' && isShortDesktop()) {
    const open = !document.body.classList.contains('left-strip-open');
    document.body.classList.toggle('left-strip-open', open);
    const btn = $('leftToggle');
    if (btn) {
      btn.setAttribute('aria-expanded', String(open));
      btn.setAttribute('title', open ? T.tipCollapse : T.tipExpand);
      const txt = btn.querySelector('.tg-txt');
      if (txt) txt.textContent = open ? T.btnCollapse : T.btnExpand;
    }
    return;
  }
  const collapsed = !document.body.classList.contains(`${side}-collapsed`);
  applyCollapse(side, collapsed);
  if (side === 'right' && collapsed) stopStatsTimer();
  if (side === 'right' && !collapsed) startStatsTimer();
}

function isStatsVisible(): boolean {
  const pane = $('statsPane');
  if (!pane || pane.hidden) return false;
  if (document.body.classList.contains('right-collapsed')) return false;
  if (isMobile() && !document.body.classList.contains('sheet-open-right')) return false;
  return true;
}

function refreshStats() {
  if (!isStatsVisible()) return;
  renderVisibleStats($('statsBody'));
}

function startStatsTimer() {
  if (statsTimer) return;
  refreshStats();
  statsTimer = setInterval(refreshStats, 1000);
}

function stopStatsTimer() {
  if (statsTimer) {
    clearInterval(statsTimer);
    statsTimer = null;
  }
}

function setRightTab(tab: 'status' | 'stats') {
  const isStats = tab === 'stats';
  document.body.classList.toggle('stats-open', isStats);
  const tp = $('tabStatus');
  const ts = $('tabStats');
  const sp = $('statusPane');
  const st = $('statsPane');
  if (tp) {
    tp.classList.toggle('active', !isStats);
    tp.setAttribute('aria-selected', String(!isStats));
  }
  if (ts) {
    ts.classList.toggle('active', isStats);
    ts.setAttribute('aria-selected', String(isStats));
  }
  if (sp) sp.hidden = isStats;
  if (st) st.hidden = !isStats;
  if (isStats) startStatsTimer();
  else stopStatsTimer();
}

function closeSheet() {
  document.body.classList.remove('ui-sheet-open', 'sheet-open-left', 'sheet-open-right', 'sheet-open-log');
  const bd = $('sheetBackdrop');
  if (bd) {
    bd.classList.remove('show');
    bd.hidden = true;
  }
  for (const b of document.querySelectorAll<HTMLElement>('#sheetTabs button')) {
    b.classList.remove('active');
    b.setAttribute('aria-selected', 'false');
  }
}

function openSheet(side: 'left' | 'right' | 'log') {
  const was = document.body.classList.contains(`sheet-open-${side}`);
  closeSheet();
  if (was) return;
  document.body.classList.add('ui-sheet-open', `sheet-open-${side}`);
  const bd = $('sheetBackdrop');
  if (bd) {
    bd.hidden = false;
    // 下一帧再上透明度, 保证 transition 生效
    requestAnimationFrame(() => bd.classList.add('show'));
  }
  const btn = document.querySelector<HTMLElement>(`#sheetTabs button[data-sheet="${side}"]`);
  if (btn) {
    btn.classList.add('active');
    btn.setAttribute('aria-selected', 'true');
  }
}

function isTypingTarget(t: EventTarget | null): boolean {
  const e = t as HTMLElement | null;
  if (!e) return false;
  return e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT' || e.isContentEditable;
}

/**
 * 初始化 HUD 交互 (main.ts 在 initScene 后调用一次):
 * 折叠状态持久化 / 右侧 Tab / 移动上拉面板 / 帮助与设置弹卡 / H、M 快捷键。
 */
export function initHud(): void {
  // 折叠状态 (localStorage mj_ui_left / mj_ui_right)
  applyCollapse('left', loadCollapsed('left'), false);
  applyCollapse('right', loadCollapsed('right'), false);
  // 短屏横屏: 左侧强制为单行条 (不用持久化的折叠态)
  if (isShortDesktop()) {
    applyCollapse('left', false, false);
    document.body.classList.remove('left-strip-open');
  }

  $('leftToggle')?.addEventListener('click', () => toggleCollapse('left'));
  $('rightToggle')?.addEventListener('click', () => toggleCollapse('right'));

  $('tabStatus')?.addEventListener('click', () => setRightTab('status'));
  $('tabStats')?.addEventListener('click', () => setRightTab('stats'));
  setRightTab('status');

  for (const b of document.querySelectorAll<HTMLElement>('#sheetTabs button')) {
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', 'false');
    b.addEventListener('click', () => openSheet(b.dataset.sheet as 'left' | 'right' | 'log'));
  }
  const bd = $('sheetBackdrop');
  bd?.addEventListener('click', closeSheet);

  // 帮助 / 设置弹卡
  $('btnHelp')?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePop('help');
  });
  $('btnSettings')?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePop('settings');
  });
  $('helpClose')?.addEventListener('click', () => setPopOpen('help', false));
  $('settingsClose')?.addEventListener('click', () => setPopOpen('settings', false));
  for (const id of ['helpPop', 'settingsPop']) {
    $(id)?.addEventListener('click', (e) => e.stopPropagation());
  }
  document.addEventListener('click', () => closeAllPops());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllPops();
  });

  // 键盘快捷键: H 帮助, M 静音 (不抢输入框/弹窗)
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.repeat || isTypingTarget(e.target)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    const k = e.key.toLowerCase();
    if (k === 'h') {
      togglePop('help');
    } else if (k === 'm') {
      $<HTMLButtonElement>('soundBtn')?.click();
    }
  });

  // 行动坞直接 class 切换 (handlers 里做的), 用 MutationObserver 保持占位同步
  const dock = $('dock');
  if (dock && typeof MutationObserver !== 'undefined') {
    new MutationObserver(() => syncDock()).observe(dock, {
      attributes: true,
      attributeFilter: ['class'],
      subtree: true,
    });
  }

  window.addEventListener('resize', () => {
    if (!isMobile()) closeSheet();
    if (isShortDesktop()) {
      applyCollapse('left', false, false);
    } else {
      document.body.classList.remove('left-strip-open');
    }
    // 用户没有手动改过折叠状态时, 跟随断点: <1024 右侧折叠为图标抽屉
    let stored: string | null = null;
    try {
      stored = localStorage.getItem('mj_ui_right');
    } catch {}
    if (stored !== '0' && stored !== '1') {
      applyCollapse('right', window.innerWidth < 1024, false);
    }
  });

  renderPlayers();
  updateSituationFacts();
  syncDock();
}

// ============ 导出给 handlers ============
export {
  toast,
  pushLog,
  pushDiscard,
  clearDiscardFeed,
  setTenpaiHint,
  setPopOpen,
  closeAllPops,
  updateWallMeter,
  updateRoundIndicator,
  showError,
  handleServerError,
  renderPlayers,
  setPhaseUI,
  updateDiscardBtn,
  hideClaimBar,
  showClaimBar,
  CLAIM_LABEL,
  hideLoader,
  startTurnCountdown,
  stopTurnCountdown,
  showWinOverlay,
  hideWinOverlay,
  hideErrorOverlay,
  armWinOverlayAutoDismiss,
  autoSortEnabled,
  toggleAutoSort,
  currentSpeed,
  applySpeed,
};

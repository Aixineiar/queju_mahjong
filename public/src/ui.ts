// ============================================================
// ui.ts — DOM UI 「雅座」(顶栏 / 对局面板 / 场况面板 / 战况 / 行动坞 / 弹卡)
// ------------------------------------------------------------
// 信息架构 (fix-hud 第二轮调整):
//   · 顶栏常驻: 雀印 / 房间码 / 圈局 / 余牌+进度 / 方位 / 阶段 / 当前
//   · 左侧「对局」面板常驻: 4 行玩家 (分数、副露/弃牌/手牌、当前倒计时、听牌提示);
//     对局结束 → 赢家横幅 (名字+方位+自摸/点炮/流局) + 玩家行「赢家」文字徽标, 新局清除
//   · 右侧「场况」面板常驻: 余牌大进度、庄家/当前/阶段/房间、
//     整理/自动理牌/速度/音效/帮助/设置 (全部平铺) + 余牌统计 Tab
//     (原「最近弃牌」流与战况重复, 已并入战况日志, 花色点保留)
//   · 底部左下「战况记录」常驻: 贴屏幕底边; 桌面收起态 = 标题+最新一条, 「展开」看完整历史 (最多 40 条)
//   · 底部行动坞常驻: 有行动显示行动, 无行动显示"等待其他玩家"
//   · <768px: 上拉 sheet (对局/场况/战况) + 固定行动坞; 结果胶囊在顶部明示赢家
//
// 对 handlers 暴露的函数签名保持兼容, 消息处理层无需感知视觉重构。
// 所有动态 DOM 走 DOM API (玩家名防注入), 不拼 innerHTML。
// ------------------------------------------------------------
import { PHASE, CFG, TURN_TIMEOUT_MS, MY_SEAT, ROOM_CODE, SINGLE_MODE } from './constants.ts';
import { T, phaseName, roundMetaText, fmtFill, dirLabel } from './i18n/index.ts';
import { playSound } from './core/audio.ts';
import { gameState } from './state/game-state.ts';
import { handState, myTotalTiles } from './state/hand-state.ts';
import { interactionState } from './state/interaction-state.ts';
import { emit, EV } from './core/events.ts';
import { renderVisibleStats } from './core/visible-stats.ts';
import {
  anchorDeadline,
  countdownPercent,
  displaySeconds,
  legacyRemainingMs,
  readRemainingMs,
  remainingUntil,
} from './core/timing.ts';
import { claimActionKey, isLongClaimLabel } from './core/claim-text.ts';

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
  // 结算卡已由 win.ts 填好: 快照本局赢家 (含 data-fb-* 的自摸/点炮), 让左栏明示常驻
  captureEndSummary();
  syncWinnerUI();
  d.showModal();
  // 打开时聚焦卡内“查看牌桌”按钮, aria-describedby=winInfo 关联番型明细。
  const closeBtn = $<HTMLButtonElement>('winCloseBtn');
  if (closeBtn) {
    try {
      closeBtn.focus({ preventScroll: true });
    } catch {
      /* ignore */
    }
  }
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
  tagWin: HTMLElement;
  time: HTMLElement;
  tenpai: HTMLElement;
}
let _playerRows: PlayerRowRefs[] = [];

function buildPlayerRow(seat: number): PlayerRowRefs {
  const root = el('div', 'prow');
  root.dataset.seat = String(seat);
  root.setAttribute('role', 'listitem');

  const seatEl = el('div', 'p-seat', dirLabel(seat));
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
  // 赢家文字徽标 (不只靠颜色/高亮): 追加在 time 之后, 保持既有 nameRow.children 序号
  const tagWin = el('span', 'tag tag-win', T.winnerTag);
  tagWin.hidden = true;
  nameRow.appendChild(tagWin);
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
    tagWin,
    time,
    tenpai,
  };
}

let _tenpaiHint: string | null = null;
let _lastTurnSeat = -1;
let _turnEndAtMono = 0;
let _turnTimer: ReturnType<typeof setInterval> | null = null;

function stopTurnTimer() {
  if (_turnTimer) {
    clearInterval(_turnTimer);
    _turnTimer = null;
  }
  _lastTurnSeat = -1;
  _turnEndAtMono = 0;
  for (const r of _playerRows) {
    r.time.hidden = true;
    r.tagTurn.hidden = true;
  }
}

/**
 * 用服务端 remainingMs 重置玩家行的回合倒计时锚点 (单调时钟)。
 * undefined = 旧协议/调用方未带字段 → 退回满回合时长;
 * null = 当前没有在跑的 action timer (如认领窗) → 隐藏计时，不编造 60s。
 */
function syncTurnClock(remainingMs?: number | null): void {
  const active = gameState.phase === PHASE.PLAY && gameState.currentTurn >= 0;
  if (!active || remainingMs === null) {
    stopTurnTimer();
    return;
  }
  const rem = readRemainingMs(remainingMs) ?? TURN_TIMEOUT_MS;
  _lastTurnSeat = gameState.currentTurn;
  _turnEndAtMono = performance.now() + rem;
  if (!_turnTimer) _turnTimer = setInterval(updateTurnTime, 500);
  updateTurnTime();
}

function syncTurnTimer() {
  const active = gameState.phase === PHASE.PLAY && gameState.currentTurn >= 0;
  if (!active) {
    stopTurnTimer();
    return;
  }
  // U-07: 回合计时锚点唯一由 syncTurnClock 按服务端 remainingMs 建立; 本函数只按当前座位重绘,
  // 不再在座位变化时重置满回合时长覆盖锚点 (避免把对手剩余回合漂移成满 60s)。
  // 尚无锚点 (旧协议未发剩余 / 已停表) 时不编造 60s, 保持隐藏。
  if (_turnEndAtMono === 0) {
    stopTurnTimer();
    return;
  }
  if (gameState.currentTurn !== _lastTurnSeat) {
    _lastTurnSeat = gameState.currentTurn;
  }
  if (!_turnTimer) _turnTimer = setInterval(updateTurnTime, 500);
  updateTurnTime();
}

function updateTurnTime() {
  const active = gameState.phase === PHASE.PLAY && gameState.currentTurn >= 0;
  const left = active ? (displaySeconds(remainingUntil(_turnEndAtMono, performance.now())) ?? 0) : 0;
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
      fmtFill(T.seatAriaFmt, { dir: dirLabel(s), name }) + (isTurn ? ` · ${T.turnNowTag}` : '')
    );
    refs.seat.textContent = dirLabel(s);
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
  syncDock();
  syncWinnerUI();
}

// ============ 右侧场况 ============
function setText(id: string, text: string) {
  const n = $(id);
  if (n) n.textContent = text;
}

function updateSituationFacts() {
  setText('rightDealer', gameState.dealerSeat >= 0 ? dirLabel(gameState.dealerSeat) : '—');
  setText(
    'rightTurn',
    gameState.currentTurn >= 0
      ? dirLabel(gameState.currentTurn) + (gameState.currentTurn === MY_SEAT ? T.turnTagMe : '')
      : '—'
  );
  setText('rightPhase', phaseName(gameState.phase));
  setText('rightRoom', ROOM_CODE || '—');
}

// ============ 出牌流并入「战况记录」 ============
// 旧「最近弃牌」卡与战况日志重复 (同一张出牌两处都写)。现在只保留战况一条流:
// play.ts 先 pushLog(logDiscardFmt), 随即调 pushDiscard → 这里给刚落下的那条日志
// 补一个花色圆点 (仅装饰 aria-hidden; 文字仍是唯一语义来源)。
function pushDiscard(seat: number, tile: { type: string; value: number | string } | null | undefined) {
  if (!tile) return;
  const feed = $('logFeed');
  const last = feed?.lastElementChild as HTMLElement | null;
  if (!last || !last.classList.contains('log-item')) return;
  const suit = tile.type === 'wan' || tile.type === 'tong' || tile.type === 'tiao' ? tile.type : 'feng';
  const dot = el('span', 'log-dot ' + suit);
  dot.setAttribute('aria-hidden', 'true');
  const msg = last.querySelector('.log-msg');
  if (msg) last.insertBefore(dot, msg);
  last.classList.add('log-discard');
  last.dataset.seat = String(seat);
}

/** 兼容 dice-deal 的旧调用: 出牌流已并入战况日志, 无需另清。 */
function clearDiscardFeed() {}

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

// ============ 本局赢家明示 (结算弹窗关闭后仍常驻, 新局清除) ============
// 数据源: gameState.gameEnded + gameState.winnerSeat (win.ts 在 WIN_BC 时写入);
// 自摸/点炮/点炮来源读 fix-feedback 在 #winCard 上写的 data-fb-* (可选, 缺失就只写名字+方位)。
// 新局开始时 dice-deal 把 gameEnded 置 false 后调用 renderPlayers() → 这里清空。
type EndMethod = '' | 'selfdraw' | 'point';
interface EndSummary {
  draw: boolean;
  seat: number;
  method: EndMethod;
  fromSeat: number;
}
let _endSummary: EndSummary | null = null;

function captureEndSummary(): void {
  if (!gameState.gameEnded) return;
  const seat = gameState.winnerSeat;
  if (seat < 0) {
    _endSummary = { draw: true, seat: -1, method: '', fromSeat: -1 };
    return;
  }
  const card = $('winCard');
  const info = $('winInfo');
  const pick = (name: string): string => card?.getAttribute(name) ?? info?.getAttribute(name) ?? '';
  const m = pick('data-fb-method');
  const method: EndMethod = m === 'selfdraw' || m === 'point' ? m : '';
  const fromStr = pick('data-fb-from-seat');
  const fromRaw = Number(fromStr);
  const fromSeat = fromStr !== '' && Number.isInteger(fromRaw) && fromRaw >= 0 ? fromRaw : -1;
  _endSummary = { draw: false, seat, method, fromSeat };
}

/** 把本局结果同步到左栏: 赢家横幅 (role=status) + 玩家行「赢家」文字徽标 + aria-label。 */
function syncWinnerUI(): void {
  if (!gameState.gameEnded) _endSummary = null;
  const s = _endSummary;
  document.body.classList.toggle('game-ended', !!s);
  const winnerSeat = s && !s.draw ? s.seat : -1;
  for (let seat = 0; seat < 4; seat++) {
    const r = _playerRows[seat];
    if (!r) continue;
    const isWinner = seat === winnerSeat;
    r.root.classList.toggle('winner', isWinner);
    r.tagWin.hidden = !isWinner;
    const name = gameState.playerInfo[seat].name || T.emptySeat;
    const isTurn = gameState.phase === PHASE.PLAY && seat === gameState.currentTurn;
    r.root.setAttribute(
      'aria-label',
      fmtFill(T.seatAriaFmt, { dir: dirLabel(seat), name }) +
        (isTurn ? ` · ${T.turnNowTag}` : '') +
        (isWinner ? ` · ${T.winnerTag}` : '')
    );
  }
  const banner = $('winnerBanner');
  if (banner) fillWinnerNode(banner, s);
  // 手机端左栏是收起的 sheet: 顶部浮出的同文结果胶囊保证赢家持续可见
  const pill = $('winnerPill');
  if (pill) fillWinnerNode(pill, s);
}

/** 把本局结果写进一个容器 (赢家横幅 / 手机结果胶囊共用同一套 DOM, 纯 textContent 防注入)。 */
function fillWinnerNode(node: HTMLElement, s: EndSummary | null): void {
  node.textContent = '';
  if (!s) {
    node.hidden = true;
    return;
  }
  node.hidden = false;
  if (s.draw) {
    node.appendChild(el('span', 'wb-kicker', T.winnerDrawKicker));
    node.appendChild(el('span', 'wb-name', T.winnerDrawSub));
    return;
  }
  const name = gameState.playerInfo[s.seat]?.name || T.defaultPlayerName;
  node.appendChild(el('span', 'wb-kicker', T.winnerKicker));
  node.appendChild(el('b', 'wb-name', name));
  node.appendChild(el('span', 'wb-seat', fmtFill(T.winnerSeatFmt, { dir: dirLabel(s.seat) })));
  if (s.method === 'selfdraw') node.appendChild(el('span', 'wb-method', T.winnerSelfDrawTag));
  else if (s.method === 'point' && s.fromSeat >= 0)
    node.appendChild(el('span', 'wb-method', fmtFill(T.winnerPointFmt, { dir: dirLabel(s.fromSeat) })));
}

// ============ 战况记录: 贴底日志条 + 展开 ============
function setLogExpanded(expanded: boolean): void {
  const panel = $('logPanel');
  if (!panel) return;
  panel.classList.toggle('expanded', expanded);
  const btn = $('logToggle');
  if (btn) {
    btn.setAttribute('aria-expanded', String(expanded));
    btn.setAttribute('title', expanded ? T.tipLogCollapse : T.tipLogExpand);
    const txt = btn.querySelector('.tg-txt');
    if (txt) txt.textContent = expanded ? T.btnCollapse : T.btnExpand;
  }
  if (expanded) {
    const feed = $('logFeed');
    if (feed) feed.scrollTop = feed.scrollHeight;
  }
}

function toggleLogExpanded(): void {
  setLogExpanded(!$('logPanel')?.classList.contains('expanded'));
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
      return fmtFill(T.dockWaitingDirFmt, { dir: dirLabel(gameState.currentTurn) });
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
  // 认领/自摸/听牌提示条 (claimBar.show) 出现时, 出牌行让位: 两者同显会上下堆叠,
  // 把整个行动坞顶进手牌区 (1440x900 实测量到认领条盖手牌上缘)。收起后 class 移除, 出牌行自动回来。
  document.body.classList.toggle('claim-open', !!$('claimBar')?.classList.contains('show'));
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
  syncWinnerUI();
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

interface ClaimBarTiming {
  remainingMs?: unknown;
  deadline?: unknown;
}
type ClaimBarTimingInput = number | ClaimBarTiming | null | undefined;

interface ClaimShortcutRef {
  node: HTMLButtonElement;
  key: string;
  pass: boolean;
}

let claimShortcutRefs: ClaimShortcutRef[] = [];
let claimReturnFocus: HTMLElement | null = null;
// NEW-003: 只有限时/可操作条启用 alertdialog、自动聚焦、live 播报与数字快捷键；
// 非限时的听牌提示“继续”条 (hintOnly) 不抢焦点、不占快捷键、不打断读屏。
let claimBarUrgent = false;

function isClaimBarOpen(): boolean {
  return !!$('claimBar')?.classList.contains('show');
}

/** 限时认领条存活中 (非 hintOnly 提示条): 供选牌/弹卡监听器让键。 */
function claimBarActive(): boolean {
  return claimBarUrgent && isClaimBarOpen();
}

/** 限时操作条的 live 播报 (独立 assertive region; 只在出现/到点时更新, 不逐秒打断读屏) */
function announceClaim(text: string): void {
  const live = $('claimLive');
  if (!live) return;
  live.textContent = text;
}

function hideClaimBar() {
  const bar = $('claimBar');
  const btns = $('claimBtns');
  const wasShown = !!bar?.classList.contains('show');
  const autoFocused = claimBarUrgent;
  claimBarUrgent = false;
  const active = document.activeElement as HTMLElement | null;
  const focusInside = wasShown && !!bar && !!active && bar.contains(active);
  if (bar) {
    bar.classList.remove('show', 'urgent', 'expired');
    // 第三轮: 清掉令台状态, 隐藏态不留可点残影 (display:none + 舞台 pointer-events:none)
    bar.dataset.kicker = '';
    bar.dataset.hintonly = '';
  }
  if (btns) {
    btns.textContent = '';
    btns.dataset.count = '';
    btns.dataset.long = '';
    btns.dataset.many = '';
  }
  claimShortcutRefs = [];
  if (claimTimer) {
    clearInterval(claimTimer);
    claimTimer = null;
  }
  announceClaim('');
  if (wasShown) {
    const now = document.activeElement as HTMLElement | null;
    const canRestore = autoFocused && (focusInside || !now || now === document.body);
    const prev = claimReturnFocus;
    if (canRestore && prev && prev.isConnected && !prev.hidden) {
      try {
        prev.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
  }
  claimReturnFocus = null;
  syncDock();
}

/**
 * 显示操作条 (认领 / 自摸选项 / 听牌继续)。
 * timing: 服务端 remainingMs (number 简写) 或 {remainingMs, deadline} (旧协议回退);
 * null/undefined = 无倒计时 (如听牌提示的“继续”条)。
 * UI-01: 以收到消息时的 performance.now() 锚定, 不再用本机 Date.now() 减绝对 deadline。
 * UI-02: 出现即聚焦首选按钮 + assertive live 播报 + 1..n/Esc 快捷键; 到 0 只禁用, 等权威消息收起。
 * NEW-003: opts.hintOnly=true 时是非限时听牌提示: 不自动聚焦、不设 alertdialog/快捷键/live 播报。
 */
function showClaimBar(buttons: any, subText: any, timing?: ClaimBarTimingInput, opts?: { hintOnly?: boolean }) {
  const bar = $('claimBar');
  const btnsEl = $('claimBtns');
  const sub = $('claimSub');
  if (!bar || !btnsEl || !sub) return;
  const hintOnly = !!opts?.hintOnly;
  claimBarUrgent = !hintOnly;
  const wasShown = bar.classList.contains('show');
  const active = document.activeElement as HTMLElement | null;
  if (hintOnly) {
    claimReturnFocus = null;
  } else if (!wasShown) {
    // 记住操作条出现前的焦点, 关闭时归还 (避免把焦点吞进 body)
    claimReturnFocus = active && active !== document.body && !bar.contains(active) ? active : null;
  }
  if (claimTimer) clearInterval(claimTimer);
  claimTimer = null;
  btnsEl.textContent = '';
  claimShortcutRefs = [];
  const baseText = subText == null ? '' : String(subText);
  const labels: string[] = [];
  let hasWin = false;
  let idx = 0;
  for (const b of buttons) {
    idx++;
    const labelText = String(b?.label ?? '');
    const node = el('button', b?.cls ? `cb-${b.cls}` : 'cb');
    node.textContent = labelText;
    const action = claimActionKey(b?.cls, labelText);
    node.dataset.action = action;
    node.setAttribute('aria-label', labelText);
    const key = String(idx);
    const isPass = b?.cls === 'pass';
    node.dataset.claimKey = key;
    if (!hintOnly) {
      node.dataset.key = key;
      node.setAttribute('aria-keyshortcuts', isPass ? `${key} Escape` : key);
    }
    if (b?.cls === 'win') hasWin = true;
    // 第三轮装饰层: 无文本 + aria-hidden; 不改变 textContent (旧测试按字面断言 label) / 可访问名
    for (const dc of ['cb-gleam', 'cb-glyph', 'cb-mark']) {
      const deco = el('span', dc);
      deco.setAttribute('aria-hidden', 'true');
      node.appendChild(deco);
    }
    node.onclick = () => {
      if (node.disabled) return;
      hideClaimBar();
      b?.onClick?.();
    };
    btnsEl.appendChild(node);
    claimShortcutRefs.push({ node, key, pass: isPass });
    labels.push(labelText);
  }
  btnsEl.dataset.count = String(labels.length);
  btnsEl.dataset.long = labels.some((t) => isLongClaimLabel(t)) ? '1' : '0';
  btnsEl.dataset.many = labels.length > 6 ? '1' : '0';
  bar.dataset.kicker = hintOnly ? T.claimHintLabel : T.claimBarLabel;
  bar.dataset.hintonly = hintOnly ? '1' : '0';
  bar.classList.toggle('urgent', hasWin);
  bar.classList.remove('expired');
  bar.setAttribute('role', hintOnly ? 'group' : 'alertdialog');
  if (hintOnly) bar.removeAttribute('aria-modal');
  else bar.setAttribute('aria-modal', 'false');
  bar.setAttribute('aria-label', hintOnly ? T.claimHintLabel : T.claimBarLabel);
  bar.classList.add('show');

  const fields: ClaimBarTiming = typeof timing === 'number' ? { remainingMs: timing } : timing || {};
  const nowWall = Date.now();
  const nowMono = performance.now();
  const endAtMono = anchorDeadline(fields, nowMono, nowWall);
  // 初始 live 播报的秒数必须从原始 remainingMs 取整, 不能拿 (nowMono+remainingMs)-nowMono:
  // 浮点回程会产生 8000.000000000001 → ceil 成 9, 与显示区（略小于 8000 → 8）不一致。
  const rawRemaining = readRemainingMs(fields.remainingMs) ?? legacyRemainingMs(fields.deadline, nowWall);
  let lastTickSec = -1;
  const updateLeft = () => {
    if (endAtMono === null) {
      sub.textContent = baseText;
      return;
    }
    const leftMs = remainingUntil(endAtMono, performance.now()) ?? 0;
    const sec = displaySeconds(leftMs) ?? 0;
    sub.textContent = baseText + fmtFill(T.claimCountdownFmt, { sec });
    if (leftMs <= 0) {
      // 到点只做视觉禁用, 不隐藏操作条: 收起必须等权威 DISCARD_BC/TURN_CHANGE/WIN 等消息。
      bar.classList.add('expired');
      for (const r of claimShortcutRefs) r.node.disabled = true;
      if (claimTimer) {
        clearInterval(claimTimer);
        claimTimer = null;
      }
      if (sec !== lastTickSec) {
        lastTickSec = sec;
        announceClaim(T.claimTimeUp);
      }
    }
  };
  updateLeft();
  if (endAtMono !== null && !bar.classList.contains('expired')) {
    claimTimer = setInterval(updateLeft, 250);
  }

  // aria-live 播报一句话 (含操作名/快捷键/初始剩余秒数); 倒计时数字本身不逐秒播报。
  const initialSec = rawRemaining === null ? null : displaySeconds(rawRemaining);
  const common = { desc: baseText, actions: labels.join(' / '), count: labels.length };
  if (hintOnly) {
    announceClaim('');
  } else if (initialSec !== null) {
    announceClaim(fmtFill(T.claimLiveFmt, { ...common, sec: initialSec }));
  } else {
    announceClaim(fmtFill(T.claimLiveNoTimeFmt, common));
  }

  // 限时操作条出现即把焦点移到首选按钮 (胡/自摸胡优先, 按钮序列首位)。
  // 听牌提示“继续”条不抢焦点 (NEW-003: 不让键盘用户先过提示才能选牌)。
  if (!hintOnly) {
    const first = claimShortcutRefs[0]?.node;
    if (first) {
      try {
        first.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
  }
  syncDock();
}

/**
 * 限时操作条的键盘快捷键 (1..n 选择 / Esc 过)。
 * 注册在 initHud 的 document keydown (先于其它监听器, 命中后 preventDefault)。
 */
function handleClaimShortcut(e: KeyboardEvent): void {
  if (!claimBarUrgent || !isClaimBarOpen()) return;
  if (e.defaultPrevented || e.repeat) return;
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (isTypingTarget(e.target)) return;
  if (document.querySelector('dialog[open]')) return;
  let target: HTMLButtonElement | undefined;
  if (e.key === 'Escape') {
    target = claimShortcutRefs.find((r) => r.pass)?.node;
  } else if (/^[1-9]$/.test(e.key)) {
    target = claimShortcutRefs.find((r) => r.key === e.key)?.node;
  }
  if (!target || target.disabled) return;
  e.preventDefault();
  e.stopPropagation();
  target.click();
}

// ============ 回合倒计时 (仅本玩家回合) ============
let countdownTimer: ReturnType<typeof setInterval> | null = null;
const COUNTDOWN_LOW_MS = 10 * 1000;

/**
 * 启动本玩家回合倒计时。remainingMs 缺省 (旧协议) 用满回合时长;
 * 传入服务端 remainingMs 时锚定在单调时钟上, 重连/自摸恢复不再重置为 60s。
 */
function startTurnCountdown(remainingMs?: number | null) {
  const wrap = $('countdownWrap');
  const text = $('countdownText');
  const bar = $('countdownBar');
  if (!wrap || !text || !bar) return;
  stopTurnCountdown();
  const remaining = readRemainingMs(remainingMs);
  const duration = remaining ?? TURN_TIMEOUT_MS;
  if (duration <= 0) return;
  const endAtMono = performance.now() + duration;
  let lastTickSec = -1;
  wrap.classList.add('show');
  // U-13: 显示态才挂 role=timer; 隐藏态移出无障碍树 (见 stopTurnCountdown)
  wrap.setAttribute('role', 'timer');
  wrap.setAttribute('aria-hidden', 'false');
  syncPlayRow();
  const update = () => {
    const left = remainingUntil(endAtMono, performance.now()) ?? 0;
    const sec = displaySeconds(left) ?? 0;
    text.textContent = `${T.countdownLabel} ${sec}s`;
    bar.style.width = `${countdownPercent(left, TURN_TIMEOUT_MS)}%`;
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
    // U-13: 隐藏态移除 role, 避免与 aria-hidden=true 语义矛盾
    wrap.removeAttribute('role');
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

// ============ 结算弹窗 (UI-03) ============
// 取消 4 秒自动关闭与“点任意处即关”：只有关闭按钮 / 点击遮罩 / Esc 才关闭，
// 关闭后由 win.ts 的 onAfterDismiss 显示“再来一局/上局结算”浮卡；可随时重看。
let winOverlayAfterClose: (() => void) | null = null;

function hideWinOverlay(): void {
  winOverlayAfterClose = null;
  const d = $<HTMLDialogElement>('winOverlay');
  if (d && d.open) d.close();
}

function dismissWinOverlay(): void {
  const d = $<HTMLDialogElement>('winOverlay');
  if (!d || !d.open) return;
  const after = winOverlayAfterClose;
  hideWinOverlay();
  if (after) after();
}

/** 设定用户关闭结算后的回调 (显示再来一局浮卡); 不设任何自动关闭定时器 */
function armWinOverlayDismiss(onAfterDismiss: () => void): void {
  winOverlayAfterClose = onAfterDismiss;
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
  // 手机上 right-collapsed 只是 sheet 的初始标记 (loadCollapsed 在 <768 返回 collapsed), 不代表面板收着:
  // 是否可见由 sheet 是否打开决定 (否则默认态下点开 sheet 的「余牌统计」tab 永远不渲染 statsBody)。
  if (!isMobile() && document.body.classList.contains('right-collapsed')) return false;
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
    tp.tabIndex = !isStats ? 0 : -1; // U-12: roving tabindex, 仅当前 Tab 进 Tab 序
  }
  if (ts) {
    ts.classList.toggle('active', isStats);
    ts.setAttribute('aria-selected', String(isStats));
    ts.tabIndex = isStats ? 0 : -1;
  }
  if (sp) sp.hidden = isStats;
  if (st) st.hidden = !isStats;
  if (isStats) startStatsTimer();
  else stopStatsTimer();
}

/**
 * U-12: Tab 方向键 roving — 左右(上下)方向键在同级 Tab 间移动选择与焦点,
 * 非当前 Tab 移出 Tab 序。dir = 1 向右/下, -1 向左/上。
 */
function roveTabGroup(buttons: HTMLElement[], current: HTMLElement, dir: 1 | -1): void {
  if (buttons.length < 2) return;
  const idx = buttons.indexOf(current);
  const next = buttons[(idx + dir + buttons.length) % buttons.length];
  for (const b of buttons) b.tabIndex = b === next ? 0 : -1;
  try {
    next.focus({ preventScroll: true });
  } catch {
    /* ignore */
  }
}

type SheetSide = 'left' | 'right' | 'log';
const SHEET_PANEL: Record<SheetSide, string> = { left: 'leftPanel', right: 'rightPanel', log: 'logPanel' };
let sheetReturnFocus: HTMLElement | null = null;

/** 打开 sheet 时把非当前面板移出无障碍树/焦点序; 关闭时全部恢复 (UI-06)。 */
function syncSheetPanelState(openSide: SheetSide | null): void {
  for (const side of ['left', 'right', 'log'] as const) {
    const panel = $(SHEET_PANEL[side]);
    if (!panel) continue;
    if (openSide === null || openSide === side) {
      panel.removeAttribute('aria-hidden');
      panel.removeAttribute('inert');
    } else {
      panel.setAttribute('aria-hidden', 'true');
      panel.setAttribute('inert', '');
    }
  }
}

function closeSheet(restoreFocus = true) {
  const wasOpen = document.body.classList.contains('ui-sheet-open');
  document.body.classList.remove('ui-sheet-open', 'sheet-open-left', 'sheet-open-right', 'sheet-open-log');
  const bd = $('sheetBackdrop');
  if (bd) {
    bd.classList.remove('show');
    bd.hidden = true;
  }
  for (const b of document.querySelectorAll<HTMLElement>('#sheetTabs button')) {
    b.classList.remove('active');
    b.setAttribute('aria-selected', 'false');
    b.tabIndex = -1;
  }
  syncSheetPanelState(null);
  if (wasOpen && restoreFocus) {
    const target = sheetReturnFocus;
    if (target && target.isConnected && !target.hidden) {
      try {
        target.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
  }
  sheetReturnFocus = null;
}

function openSheet(side: SheetSide, trigger?: HTMLElement | null) {
  const was = document.body.classList.contains(`sheet-open-${side}`);
  const returnTo =
    trigger ||
    (document.activeElement && (document.activeElement as HTMLElement).closest('#sheetTabs')
      ? (document.activeElement as HTMLElement)
      : null) ||
    document.querySelector<HTMLElement>(`#sheetTabs button[data-sheet="${side}"]`);
  closeSheet(false);
  if (was) return;
  sheetReturnFocus = returnTo;
  document.body.classList.add('ui-sheet-open', `sheet-open-${side}`);
  const bd = $('sheetBackdrop');
  if (bd) {
    bd.hidden = false;
    // 下一帧再上透明度, 保证 transition 生效
    requestAnimationFrame(() => bd.classList.add('show'));
  }
  syncSheetPanelState(side);
  const btn = document.querySelector<HTMLElement>(`#sheetTabs button[data-sheet="${side}"]`);
  if (btn) {
    btn.classList.add('active');
    btn.setAttribute('aria-selected', 'true');
    btn.tabIndex = 0; // U-12: roving tabindex
  }
  // 打开时把焦点送进面板 (首个可聚焦控件; 无则聚焦面板容器本身)。
  const panel = $(SHEET_PANEL[side]);
  if (panel) {
    const first = panel.querySelector<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    if (first) {
      try {
        first.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    } else {
      if (!panel.hasAttribute('tabindex')) panel.setAttribute('tabindex', '-1');
      try {
        panel.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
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
  // 限时操作条快捷键最早注册: 命中 1..n / Esc 后 preventDefault, 后续 H/M、
  // 选牌 Enter/Esc 监听器各自检查 defaultPrevented 让路。
  document.addEventListener('keydown', handleClaimShortcut);
  // UI-06: 移动 sheet 打开时 Esc 关闭并把焦点还给触发它的 tab 按钮 (先于选牌/弹卡 Esc)。
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.key !== 'Escape') return;
    if (!document.body.classList.contains('ui-sheet-open')) return;
    e.preventDefault();
    closeSheet(true);
  });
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
  $('logToggle')?.addEventListener('click', toggleLogExpanded);
  setLogExpanded(false);

  $('tabStatus')?.addEventListener('click', () => setRightTab('status'));
  $('tabStats')?.addEventListener('click', () => setRightTab('stats'));
  setRightTab('status');

  // U-12: 场况/统计 Tab 方向键 roving (ArrowLeft/Right/Up/Down 移动选择与焦点)
  const rightTabs = [$('tabStatus'), $('tabStats')].filter((b): b is HTMLElement => !!b);
  for (const b of rightTabs) {
    b.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const dir =
        e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!dir) return;
      e.preventDefault();
      roveTabGroup(rightTabs, b, dir);
      const next = rightTabs[(rightTabs.indexOf(b) + dir + rightTabs.length) % rightTabs.length];
      next.click();
    });
  }

  const sheetButtons = Array.from(document.querySelectorAll<HTMLElement>('#sheetTabs button'));
  for (const b of sheetButtons) {
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', 'false');
    b.tabIndex = -1;
    b.addEventListener('click', () => openSheet(b.dataset.sheet as SheetSide, b));
  }
  // U-12: 移动 sheet 三个 Tab 方向键 roving
  for (const b of sheetButtons) {
    b.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const dir =
        e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!dir) return;
      e.preventDefault();
      roveTabGroup(sheetButtons, b, dir);
      const next = sheetButtons[(sheetButtons.indexOf(b) + dir + sheetButtons.length) % sheetButtons.length];
      next.click();
    });
  }
  const bd = $('sheetBackdrop');
  bd?.addEventListener('click', () => closeSheet(true));

  // 结算弹窗 (UI-03): 只有关闭按钮 / 遮罩 / Esc 可关; 不监听任意点击, 不设自动关闭定时器。
  const winDlg = $<HTMLDialogElement>('winOverlay');
  if (winDlg) {
    winDlg.addEventListener('click', (e) => {
      if (e.target === winDlg) dismissWinOverlay();
    });
    winDlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      dismissWinOverlay();
    });
  }
  $('winCloseBtn')?.addEventListener('click', () => dismissWinOverlay());
  $('winReopenBtn')?.addEventListener('click', () => showWinOverlay());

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
    // U-08: 已被认领条/选牌等更内层监听器 preventDefault 的 Esc 不重复响应;
    // 限时认领条存活期间 Esc 归认领条处理, 不连带收起帮助/设置弹卡。
    if (e.defaultPrevented || e.key !== 'Escape') return;
    if (claimBarActive()) return;
    closeAllPops();
  });

  // 键盘快捷键: H 帮助, M 静音 (不抢输入框/弹窗)
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.repeat || isTypingTarget(e.target)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    if (claimBarActive()) return;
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
    if (!isMobile()) closeSheet(false);
    const logFeed = $('logFeed');
    if (logFeed) logFeed.scrollTop = logFeed.scrollHeight;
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
  syncTurnClock,
  handleClaimShortcut,
  isClaimBarOpen,
  claimBarActive,
  hideLoader,
  startTurnCountdown,
  stopTurnCountdown,
  showWinOverlay,
  hideWinOverlay,
  hideErrorOverlay,
  armWinOverlayDismiss,
  autoSortEnabled,
  toggleAutoSort,
  currentSpeed,
  applySpeed,
};

// ============================================================
// ui.ts — DOM UI (toast / showError / renderPlayers / claimBar / loader)
// ============================================================
import { DIR_NAME, PHASE, CFG, TURN_TIMEOUT_MS } from './constants.ts';
import { ZH, phaseName, roundMetaText } from './i18n/zh.ts';
import { gameState } from './state/game-state.ts';
import { handState, myTotalTiles } from './state/hand-state.ts';
import { interactionState } from './state/interaction-state.ts';
import { networkRefs } from './state/network-refs.ts';

let toastTimer: any = null;

function toast(msg: any, dur = 1600) {
  const { toastEl } = networkRefs.ui;
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), dur);
}

// ---- 原生 <dialog> 弹窗的统一开关 ----
// 两个弹窗都改成了 <dialog> + showModal(): 焦点陷阱、Esc 关闭、背景 inert 全部由
// 浏览器提供。aria-modal 是对辅助技术许下的承诺: 用 div 模拟却不做焦点陷阱、
// Esc 与背景 inert, 兑不了现反而比不加这个属性更糟。
// showModal() 重复调用会抛 InvalidStateError, 故先判断 open。
export function showWinOverlay(): void {
  const d = networkRefs.ui.winOverlay;
  if (!d || d.open) return;
  d.showModal();
}

export function hideErrorOverlay(): void {
  const d = networkRefs.ui.errorOverlay;
  if (!d || !d.open) return;
  d.close();
}

function showError(title: any, msg: any) {
  const { errorOverlay, errorTitle, errorMsg } = networkRefs.ui;
  if (!errorOverlay) return;
  if (errorTitle) errorTitle.textContent = title || ZH.errorTitle;
  if (errorMsg) errorMsg.textContent = msg || '';
  if (!errorOverlay.open) errorOverlay.showModal();
}

// 错误分级: 根据消息内容判断严重程度
function handleServerError(msg: any) {
  const severe = /没有这张牌|内部错误|即将关闭|非法 JSON|缺少 type/;
  const fatal = /游戏已开始|座位已被占用/;
  if (fatal.test(msg)) {
    showError(ZH.errCannotJoin, msg);
    setTimeout(() => (location.href = 'index.html'), 2000);
    return;
  }
  if (severe.test(msg)) {
    showError(ZH.errorTitle, msg);
    return;
  }
  toast(msg, 2000);
}

function renderPlayers() {
  const { playersEl } = networkRefs.ui;
  if (!playersEl) return;
  playersEl.textContent = '';
  const { currentTurn, phase, MY_SEAT } = gameState;
  for (let s = 0; s < 4; s++) {
    const p = gameState.playerInfo[s];
    const isTurn = s === currentTurn && phase === PHASE.PLAY;
    const isMe = s === MY_SEAT;
    const diceTxt = p.dice == null ? '—' : p.dice[0] + '+' + p.dice[1] + '=' + (p.dice[0] + p.dice[1]);

    const row = document.createElement('div');
    row.className = 'pl' + (isTurn ? ' turn' : '') + (p.disconnected ? ' disconnected' : '');

    const nm = document.createElement('div');
    nm.className = 'nm';
    const dirSpan = document.createElement('span');
    dirSpan.className = 'dir';
    dirSpan.textContent = DIR_NAME[s];
    nm.appendChild(dirSpan);
    if (s === gameState.dealerSeat) {
      const dealer = document.createElement('span');
      dealer.className = 'dealer';
      dealer.textContent = ZH.dealerTag;
      nm.appendChild(dealer);
    }
    nm.appendChild(document.createTextNode(p.name || ZH.emptySeat));
    if (p.disconnected) {
      const disc = document.createElement('span');
      disc.className = 'me';
      disc.style.color = 'var(--danger-text)';
      disc.textContent = ZH.disconnectedTag;
      nm.appendChild(disc);
    } else if (isMe) {
      const me = document.createElement('span');
      me.className = 'me';
      me.textContent = ZH.meTag;
      nm.appendChild(me);
    }
    row.appendChild(nm);

    const dice = document.createElement('div');
    dice.className = 'dice';
    dice.textContent = diceTxt;
    row.appendChild(dice);

    // 累计计分 (胡牌番数累计 + 流局听牌罚分, 服务器 ROOM_STATE/WIN_BC 同步)
    const score = document.createElement('div');
    score.className = 'score';
    score.textContent = (p.score > 0 ? '+' : '') + p.score;
    row.appendChild(score);

    playersEl.appendChild(row);
  }
}

// ============ 圈风/局数/本场 指示器 ============
// 数据源: 服务端 PHASE 消息与 RECONNECT_STATE 附带的 roundWind/handNumber/honba
// (lib/game-core.ts roundMeta())。骰子阶段即知局数, DEAL 后知本场归属。
function updateRoundIndicator(m: { roundWind?: string; handNumber?: number; honba?: number }) {
  const el = networkRefs.ui.roundText;
  if (!el) return;
  if (typeof m.roundWind !== 'string' || typeof m.handNumber !== 'number') return;
  el.textContent = roundMetaText(m.roundWind, m.handNumber, m.honba ?? 0);
}

function setPhaseUI(p: any) {
  gameState.phase = p;
  const { statusText, diceCenter, dealCenter, discardBtn } = networkRefs.ui;
  statusText!.textContent = phaseName(p);
  if (diceCenter) diceCenter.classList.remove('show');
  if (p !== PHASE.DEAL && dealCenter) dealCenter.classList.remove('show');
  if (p !== PHASE.PLAY && discardBtn) discardBtn.disabled = true;
  if (p !== PHASE.PLAY) stopTurnCountdown();
}

// 更新"打出"按钮状态
// 直接使用 state.mjs 导出的 myTotalTiles, 删除 require_totalTiles/setMyTotalTilesFn 注入反模式
function updateDiscardBtn() {
  const { discardBtn } = networkRefs.ui;
  if (!discardBtn) return;
  discardBtn.disabled = !(
    gameState.phase === PHASE.PLAY &&
    gameState.currentTurn === gameState.MY_SEAT &&
    myTotalTiles() >= 14 &&
    interactionState.selected &&
    handState.myHand.includes(interactionState.selected)
  );
}

// ============ Claim Bar ============
let claimTimer: any = null;
const CLAIM_LABEL = {
  pong: ZH.claimPong,
  kong: ZH.claimKong,
  ckong: ZH.claimCkong,
  addKong: ZH.claimAddKong,
  win: ZH.claimWin,
};

function hideClaimBar() {
  const { claimBar, claimBtns } = networkRefs.ui;
  if (claimBar) claimBar.classList.remove('show');
  if (claimBtns) claimBtns.innerHTML = '';
  if (claimTimer) {
    clearInterval(claimTimer);
    claimTimer = null;
  }
}

// ============ 胡牌弹窗: 自动关闭定时器 (必须可取消) ============
// 定时器与重入保护必须是模块级的:
//   1. 若 4 秒内新一局开始 (4 家都点了"再来一局"), 发牌流程会关闭弹窗, 但待
//      触发的定时器照样执行 —— "再来一局"浮层会在新一局发牌途中重新弹出;
//   2. onWinBc 重入时 (例如重连补发胡牌消息) 会叠加多个彼此独立的 click 监听,
//      每个都会调用一次 showRestartFloat。
// 因此对外暴露 hideWinOverlay 作为唯一关闭入口: 只移除 open 状态不够,
// 必须连定时器一起取消。
//
// 放在 ui.ts 而不是 handlers/win.ts: board.ts 与 dice-deal.ts 也要取消这个定时器,
// 而 win.ts 依赖 board.ts (createStandTile/setEmissive), 反向依赖会形成循环。
let winOverlayTimer: ReturnType<typeof setTimeout> | null = null;
let winOverlayDismissed = false;
let winOverlayDismiss: (() => void) | null = null;

function resetWinOverlayState() {
  if (winOverlayTimer !== null) {
    clearTimeout(winOverlayTimer);
    winOverlayTimer = null;
  }
  if (winOverlayDismiss && networkRefs.ui.winOverlay) {
    try {
      networkRefs.ui.winOverlay.removeEventListener('click', winOverlayDismiss);
    } catch {
      /* 元素已被移除, 忽略 */
    }
  }
  winOverlayDismiss = null;
  winOverlayDismissed = false;
}

// 统一的关闭入口。发牌 / 牌桌重置 / 重开新局都必须走这里 —— 只移除 show 类是不够的,
// 残留的定时器仍会稍后触发, 把"再来一局"浮层弹到新一局中间。
export function hideWinOverlay(): void {
  resetWinOverlayState();
  const d = networkRefs.ui.winOverlay;
  if (d && d.open) d.close();
}

// 装上"4 秒后自动关闭 + 点击遮罩立即关闭"。onAfterDismiss 在关闭后调用
// (用于显示浮动"再来一局"按钮)。重复调用会先取消上一次的, 不会叠加。
export function armWinOverlayAutoDismiss(onAfterDismiss: () => void): void {
  // 重入保护: 清掉上一次的定时器与监听, 避免叠加多个独立的 dismiss
  resetWinOverlayState();
  winOverlayDismiss = () => {
    if (winOverlayDismissed) return;
    winOverlayDismissed = true;
    hideWinOverlay();
    onAfterDismiss();
  };
  if (networkRefs.ui.winOverlay) {
    networkRefs.ui.winOverlay.addEventListener('click', winOverlayDismiss);
  }
  winOverlayTimer = setTimeout(winOverlayDismiss, 4000);
}

function showClaimBar(buttons: any, subText: any, deadline: any) {
  const { claimBtns, claimBar, claimSub } = networkRefs.ui;
  if (!claimBtns || !claimBar || !claimSub) return;
  claimBtns.innerHTML = '';
  for (const b of buttons) {
    const el = document.createElement('button');
    el.textContent = b!.label;
    if (b!.cls) el.className = b!.cls;
    el.onclick = () => {
      hideClaimBar();
      b!.onClick();
    };
    claimBtns.appendChild(el);
  }
  claimBar.classList.add('show');
  // 0 是合法输入, 表示"服务器没有设超时" —— 自摸胡/暗杠/续杠就该常驻等玩家决定
  // (见 handlers/play.ts 的自摸分支注释)。`deadline || ...` 会把 0 当假值,
  // 凭空多出 8 秒倒计时, 玩家一犹豫选项就永久消失且无法找回。
  const hasDeadline = typeof deadline === 'number' && deadline > 0;
  const deadlineMs = hasDeadline ? deadline : 0;
  const updateLeft = () => {
    if (!hasDeadline) {
      claimSub!.textContent = subText;
      return;
    }
    const leftMs = deadlineMs - Date.now();
    const left = Math.max(0, Math.ceil(leftMs / 1000));
    claimSub!.textContent = subText + `（${left}s）`;
    if (left <= 0) hideClaimBar();
  };
  updateLeft();
  if (claimTimer) clearInterval(claimTimer);
  // 无超时时不起 interval: 否则 250ms 一次的空转既无意义又阻止不了任何事
  claimTimer = hasDeadline ? setInterval(updateLeft, 250) : null;
}

// ============ 回合倒计时 (仅本玩家回合) ============
// 从收到 TURN_CHANGE / PHASE.PLAY 起本地倒数 TURN_TIMEOUT_MS (与服务端超时同源),
// 误差即网络延迟; 重连恢复不启动 — 服务端已流逝时间未知, 宁缺勿错
let countdownTimer: any = null;
const COUNTDOWN_LOW_MS = 10 * 1000; // 最后 10s 转警示色脉动

function startTurnCountdown() {
  const wrap = networkRefs.ui.countdownWrap;
  const text = networkRefs.ui.countdownText;
  const bar = networkRefs.ui.countdownBar;
  if (!wrap || !text || !bar) return;
  stopTurnCountdown();
  const deadline = Date.now() + TURN_TIMEOUT_MS;
  wrap.classList.add('show');
  wrap.setAttribute('aria-hidden', 'false');
  const update = () => {
    const left = Math.max(0, deadline - Date.now());
    text.textContent = `${ZH.countdownLabel} ${Math.ceil(left / 1000)}s`;
    bar.style.width = `${(left / TURN_TIMEOUT_MS) * 100}%`;
    const low = left <= COUNTDOWN_LOW_MS;
    bar.classList.toggle('low', low);
    wrap.classList.toggle('low', low);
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
  const wrap = networkRefs.ui.countdownWrap;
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
  const { loader } = networkRefs.ui;
  if (loader) loader.classList.add('hide');
}

// ============ 设置: 自动理牌 / 速度 ============
// 自动理牌: 默认开, localStorage 'mj_autosort' !== '0' 时启用
export function autoSortEnabled(): boolean {
  try {
    return localStorage.getItem('mj_autosort') !== '0';
  } catch {
    return true;
  }
}
export function toggleAutoSort(): boolean {
  const next = autoSortEnabled() ? '0' : '1';
  try {
    localStorage.setItem('mj_autosort', next);
  } catch {}
  return autoSortEnabled();
}
// 动画速度: 1x 或 2x (倍率), localStorage 'mj_speed' 默认 '1'
// 应用到 CFG.anim 的可缩放字段 (dealFly/discard/meld/rearrange/dice);
// claimTimeout/turnDelay 是与服务器同步的计时显示, 不缩放以免文本与服务器时序错位
const _BASE_ANIM: Record<string, number> = {} as any;
let _baseAnimCaptured = false;
export function currentSpeed(): 1 | 2 {
  try {
    return (localStorage.getItem('mj_speed') === '2' ? 2 : 1) as 1 | 2;
  } catch {
    return 1;
  }
}
export function applySpeed(mult: 1 | 2): void {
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

export {
  toast,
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
};

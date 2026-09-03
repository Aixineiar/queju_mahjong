// ============================================================
// lobby.ts — 房间预览页面 (选座 / 单人对战入口)
// ============================================================
import { ZH, applyI18n, fmtFill } from './i18n/zh.ts';

// i18n: 应用 index.html 中 [data-i18n] 文案
applyI18n();

// 座位方位名 (lobby 布局顺序, 与 game 页 DIR_NAME 索引一致)
const EL_SEAT_NAME = [ZH.windSouth, ZH.windWest, ZH.windNorth, ZH.windEast];
let mySeat = -1;
interface SeatInfo {
  name?: string | null;
}
let roomSeats: (SeatInfo | null)[] = [null, null, null, null];

// 单人模式不需要 WebSocket 服务端, 直接进入 game.html?mode=single
const urlParams = new URLSearchParams(location.search);
const isSingleLobby = urlParams.get('mode') === 'single';

// ============ UI 元素引用 (一次性收集) ============
// 此前各回调里散落 11 处 getElementById, 每次事件都重新查询;
// 统一在模块加载时收集一次 (lobby 与 game 是不同页面, 不共用 networkRefs)。
const ui = {
  seats: document.getElementById('seats') as HTMLElement,
  name: document.getElementById('name') as HTMLInputElement,
  go: document.getElementById('go') as HTMLButtonElement,
  goAi: document.getElementById('goAi') as HTMLButtonElement,
  tip: document.getElementById('tip') as HTMLElement,
  ipnote: document.getElementById('ipnote') as HTMLElement,
};

// 只读预览连接: 订阅房间状态 (不占座)
// 单人模式跳过 WebSocket 连接, 不依赖服务端
const proto = location.protocol === 'https:' ? 'wss' : 'ws';
// Vite dev 模式 (5173) 下直接连 8080 端口的 WebSocket 服务
// 生产/test:manual 模式下用同源 (location.host)
const isViteDev =
  typeof import.meta !== 'undefined' &&
  (import.meta as { env?: { DEV?: boolean } }).env !== undefined &&
  !!(import.meta as { env?: { DEV?: boolean } }).env?.DEV;
const wsHost = isViteDev ? `${location.hostname}:8080` : location.host;
const ws = isSingleLobby ? null : new WebSocket(`${proto}://${wsHost}`);

// focusSeat: 重绘后把焦点还给刚操作过的座位。
// renderSeats 会整体重建 DOM, 不还原焦点的话键盘用户点一次选座后焦点就丢了
// (回到 body), 得重新 Tab 一遍才能继续操作。
function renderSeats(focusSeat?: number): void {
  const box = ui.seats;
  box.innerHTML = '';
  for (let i = 0; i < 4; i++) {
    const s = roomSeats[i];
    const taken = !!(s && s.name);
    // 必须是真正的 <button>: 用 div + onclick 无法聚焦也无法用键盘激活,
    // 键盘用户将完全无法选座, 进不了联机对局。
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'seat' + (taken ? ' taken' : '') + (i === mySeat ? ' me' : '');
    el.disabled = taken;
    el.setAttribute('aria-pressed', String(i === mySeat));
    el.setAttribute(
      'aria-label',
      fmtFill(ZH.seatAriaFmt, { dir: EL_SEAT_NAME[i], name: taken ? s!.name! : ZH.emptySeat })
    );
    // 安全: 用 DOM API 而非 innerHTML 拼接, 避免玩家名包含 HTML 注入
    const dirDiv = document.createElement('div');
    dirDiv.className = 'dir';
    dirDiv.textContent = EL_SEAT_NAME[i];
    const whoDiv = document.createElement('div');
    whoDiv.className = 'who';
    whoDiv.textContent = taken ? s!.name! : ZH.emptySeat;
    el.appendChild(dirDiv);
    el.appendChild(whoDiv);
    el.onclick = () => {
      if (taken) return;
      mySeat = i === mySeat ? -1 : i;
      updateGo();
      renderSeats(i);
    };
    box.appendChild(el);
  }
  if (focusSeat != null) {
    const btns = box.querySelectorAll('button.seat');
    const target = btns[focusSeat] as HTMLButtonElement | undefined;
    // 座位被占用时按钮是 disabled, 焦点会自动落到 body, 这里无需额外处理
    if (target && !target.disabled) target.focus();
  }
}

function updateGo(): void {
  const name = ui.name.value.trim();
  const okMulti = !!name && mySeat >= 0 && !roomSeats[mySeat]?.name;
  const okSingle = !!name;
  ui.go.disabled = !okMulti;
  ui.goAi.disabled = !okSingle;
  const tipEl = ui.tip;
  if (!name) {
    tipEl.textContent = ZH.lobbyTip;
  } else if (mySeat >= 0 && !roomSeats[mySeat]?.name) {
    tipEl.textContent = fmtFill(ZH.lobbyTipMultiFmt, { name, dir: EL_SEAT_NAME[mySeat] });
  } else {
    tipEl.textContent = fmtFill(ZH.lobbyTipSingleFmt, { dir: EL_SEAT_NAME[0] });
  }
}

if (ws) {
  ws.onmessage = (ev: MessageEvent) => {
    const m = JSON.parse(ev.data as string) as { type: string; seats: (SeatInfo | null)[] };
    if (m.type === 'roomState') {
      roomSeats = m.seats;
      // 若我选的座已被别人抢走
      if (mySeat >= 0 && roomSeats[mySeat] && roomSeats[mySeat]!.name) mySeat = -1;
      renderSeats();
      updateGo();
    }
  };
  ws.onopen = () => {
    /* 服务器在连接时自动发 roomState */
  };
} else {
  // 单人模式: 房间预览为空, 直接显示选座 UI
  renderSeats();
}

ui.name.addEventListener('input', updateGo);

ui.go.addEventListener('click', () => {
  const name = ui.name.value.trim() || ZH.defaultPlayerName;
  if (mySeat < 0) return;
  // 不在此连接占座 —— 直接跳转到游戏页, 真正占座在 game.html 完成
  location.href = `game.html?seat=${mySeat}&name=${encodeURIComponent(name)}`;
});

ui.goAi.addEventListener('click', () => {
  const name = ui.name.value.trim() || ZH.defaultPlayerName;
  // 单人模式: 玩家固定 seat=0 (南, 默认视角), 三个 AI 占 1/2/3 (西/北/东)
  location.href = `game.html?mode=single&seat=0&name=${encodeURIComponent(name)}`;
});

ui.ipnote.textContent = isSingleLobby ? ZH.singleModeNote : ZH.serverNoteFmt.replace('{host}', location.host);
renderSeats();

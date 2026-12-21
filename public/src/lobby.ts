// ============================================================
// lobby.ts — 大厅 (选座 / 房间码 / 单人训练入口) 「NEURAL TABLE」
// ============================================================
// v3 重构:
//   - 房间码模块: 留空进默认大厅, 输入/创建房间码后预览并加入对应房间
//     (WS 连接带 ?room= 参数, 与服务端 connections.ts 的房间绑定一致)
//   - 座位预览连接随房间码输入实时重建
//   - 保持既有交互契约: 必须先选座位再进联机; 单人固定 seat 0
// ------------------------------------------------------------
import { T, activeDict, applyLocaleI18n, fmtFill, getLocale } from './i18n/index.ts';
import { normalizeRoom, WS_HOST } from './constants.ts';

// i18n: 应用 index.html 中 [data-i18n] 文案 (locale 感知, en 缺 key 回退 zh)
applyLocaleI18n();
// 记录语言到 <html lang>, 供 tokens.css 切换西文字体栈 (Georgia)
document.documentElement.lang = getLocale() === 'en' ? 'en' : 'zh-CN';

// 座位方位名 (lobby 布局顺序, 与 game 页 DIR_NAME 索引一致)。
// 每次渲染时从当前 locale 字典取: 方位名也必须随语言切换, 不能是加载期快照。
function elSeatName(i: number): string {
  const D = activeDict();
  return [D.windSouth, D.windWest, D.windNorth, D.windEast][i];
}
let mySeat = -1;
interface SeatInfo {
  name?: string | null;
}
let roomSeats: (SeatInfo | null)[] = [null, null, null, null];
// UI-12: 房间码变化不再静默清座; 只有新房间确实占了我的座才清座并给出可见提示。
let seatNotice: string | null = null;

// 单人模式不需要 WebSocket 服务端, 直接进入 game.html?mode=single
const urlParams = new URLSearchParams(location.search);
const isSingleLobby = urlParams.get('mode') === 'single';

// 房间码规范化 / WS 主机判定均复用 constants.ts 的共享实现 (与服务端同规则)

// ============ UI 元素引用 (一次性收集) ============
const ui = {
  seats: document.getElementById('seats') as HTMLElement,
  name: document.getElementById('name') as HTMLInputElement,
  go: document.getElementById('go') as HTMLButtonElement,
  goAi: document.getElementById('goAi') as HTMLButtonElement,
  tip: document.getElementById('tip') as HTMLElement,
  ipnote: document.getElementById('ipnote') as HTMLElement,
  roomInput: document.getElementById('roomInput') as HTMLInputElement,
  roomCreate: document.getElementById('roomCreate') as HTMLButtonElement,
  seatCount: document.getElementById('seatCount') as HTMLElement,
  srvHost: document.getElementById('srvHost') as HTMLElement,
  srvState: document.getElementById('srvState') as HTMLElement,
};

// ============ WebSocket 预览连接 (随房间码重建) ============
const proto = location.protocol === 'https:' ? 'wss' : 'ws';

let ws: WebSocket | null = null;

function setSrvState(state: 'on' | 'err' | 'idle') {
  if (!ui.srvState) return;
  ui.srvState.classList.remove('on', 'err');
  if (state !== 'idle') ui.srvState.classList.add(state);
}

function connectPreview() {
  // 单人模式 / 重复重建防护: 先关旧连接
  if (ws) {
    try {
      ws.onclose = null;
      ws.close();
    } catch {
      /* 已关闭 */
    }
    ws = null;
  }
  if (isSingleLobby) {
    renderSeats();
    return;
  }
  const room = normalizeRoom(ui.roomInput.value);
  const url = room ? `${proto}://${WS_HOST}/?room=${room}` : `${proto}://${WS_HOST}`;
  setSrvState('idle');
  ws = new WebSocket(url);
  ws.onopen = () => setSrvState('on');
  ws.onmessage = (ev) => {
    const m = JSON.parse((ev as MessageEvent).data as string) as { type: string; seats: (SeatInfo | null)[] };
    if (m.type === 'roomState') {
      roomSeats = m.seats;
      // 若我选的座已被别人抢走: 清座 + 明确文案 + 焦点移到可选座位 (不能静默)。
      if (mySeat >= 0 && roomSeats[mySeat] && roomSeats[mySeat]!.name) {
        const dir = elSeatName(mySeat);
        mySeat = -1;
        seatNotice = fmtFill(T.lobbySeatTakenFmt, { dir });
        renderSeats();
        focusAvailableSeat();
        updateGo();
        return;
      }
      const focusedSeat = focusedSeatIndex();
      renderSeats(focusedSeat >= 0 ? focusedSeat : undefined);
      if (focusedSeat >= 0 && !(document.activeElement as HTMLElement | null)?.closest('#seats')) {
        focusAvailableSeat();
      }
      updateGo();
    }
  };
  ws.onclose = () => {
    // 掉线时点变红; 房间码输入变化会重建连接
    setSrvState('err');
  };
}

// 房间码输入 (防抖 400ms 重建预览连接)
let roomDebounce: ReturnType<typeof setTimeout> | null = null;
ui.roomInput.addEventListener('input', () => {
  if (roomDebounce) clearTimeout(roomDebounce);
  roomDebounce = setTimeout(() => {
    // UI-12: 保留座位选择; 只清掉旧房间的座位预览, 新 roomState 到达后再判冲突。
    seatNotice = null;
    roomSeats = [null, null, null, null];
    renderSeats();
    connectPreview();
    updateGo();
  }, 400);
});

// 创建房间: 生成 4 位无歧义字符码 (去掉 0/O/1/I/L), 填入输入框并重建连接
ui.roomCreate.addEventListener('click', () => {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  const rnd = new Uint32Array(4);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(rnd);
    for (let i = 0; i < 4; i++) code += alphabet[rnd[i] % alphabet.length];
  } else {
    for (let i = 0; i < 4; i++) code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  ui.roomInput.value = code;
  ui.roomInput.dispatchEvent(new Event('input'));
});

// ============ 座位渲染 ============
// focusSeat: 重绘后把焦点还给刚操作过的座位。
// renderSeats 会整体重建 DOM, 不还原焦点的话键盘用户点一次选座后焦点就丢了
// (回到 body), 得重新 Tab 一遍才能继续操作。
function renderSeats(focusSeat?: number): void {
  const box = ui.seats;
  box.innerHTML = '';
  let occupied = 0;
  for (let i = 0; i < 4; i++) {
    const s = roomSeats[i];
    const taken = !!(s && s.name);
    if (taken) occupied++;
    // 必须是真正的 <button>: 用 div + onclick 无法聚焦也无法用键盘激活,
    // 键盘用户将完全无法选座, 进不了联机对局。
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'seat' + (taken ? ' taken' : '') + (i === mySeat ? ' me' : '');
    el.disabled = taken;
    el.setAttribute('aria-pressed', String(i === mySeat));
    el.setAttribute('aria-label', fmtFill(T.seatAriaFmt, { dir: elSeatName(i), name: taken ? s!.name! : T.emptySeat }));
    // 安全: 用 DOM API 而非 innerHTML 拼接, 避免玩家名包含 HTML 注入
    const dirDiv = document.createElement('div');
    dirDiv.className = 'dir';
    dirDiv.textContent = elSeatName(i);
    const whoDiv = document.createElement('div');
    whoDiv.className = 'who';
    whoDiv.textContent = taken ? s!.name! : T.emptySeat;
    const windMark = document.createElement('span');
    windMark.className = 'windMark';
    windMark.textContent = `S${i + 1}`;
    el.appendChild(windMark);
    el.appendChild(dirDiv);
    el.appendChild(whoDiv);
    el.onclick = () => {
      if (taken) return;
      seatNotice = null;
      mySeat = i === mySeat ? -1 : i;
      updateGo();
      renderSeats(i);
    };
    box.appendChild(el);
  }
  if (ui.seatCount) ui.seatCount.textContent = `${occupied}/4`;
  if (focusSeat != null) {
    const btns = box.querySelectorAll('button.seat');
    const target = btns[focusSeat] as HTMLButtonElement | undefined;
    // 座位被占用时按钮是 disabled, 焦点会自动落到 body, 这里无需额外处理
    if (target && !target.disabled) target.focus();
  }
}

/** 当前焦点是否在某个座位按钮上 (roomState 重绘要尽量保留座位焦点) */
function focusedSeatIndex(): number {
  const ae = document.activeElement as HTMLElement | null;
  if (!ae || !ui.seats.contains(ae)) return -1;
  return Array.from(ui.seats.querySelectorAll<HTMLButtonElement>('button.seat')).indexOf(ae as HTMLButtonElement);
}

function focusAvailableSeat(): void {
  const first = ui.seats.querySelector<HTMLButtonElement>('button.seat:not([disabled])');
  if (first) {
    try {
      first.focus({ preventScroll: true });
      return;
    } catch {
      /* ignore */
    }
  }
  try {
    ui.seats.focus({ preventScroll: true });
  } catch {
    /* ignore */
  }
}

function updateGo(): void {
  const name = ui.name.value.trim();
  const room = normalizeRoom(ui.roomInput.value);
  const okMulti = !!name && mySeat >= 0 && !roomSeats[mySeat]?.name;
  const okSingle = !!name;
  ui.go.disabled = !okMulti;
  ui.goAi.disabled = !okSingle;
  const tipEl = ui.tip;
  if (!name) {
    tipEl.textContent = T.lobbyTip;
  } else if (seatNotice) {
    tipEl.textContent = seatNotice;
  } else if (mySeat >= 0 && !roomSeats[mySeat]?.name) {
    tipEl.textContent =
      fmtFill(T.lobbyModeHintFmt, { name, dir: elSeatName(mySeat) }) + (room ? ` · ${T.lobbyRoomTitle} ${room}` : '');
  } else if (room) {
    // UI-12: 房间码已填但没选座/刚被清座, 不再误显示“与 3 位 AI 牌友对局”。
    tipEl.textContent = T.lobbySeatRequired;
  } else {
    tipEl.textContent = T.lobbyModeHintSingle;
  }
}

// ============ 启动 ============
ui.name.addEventListener('input', updateGo);

// URL ?room= 预填房间码 (从分享链接进入)
const initialRoom = normalizeRoom(urlParams.get('room') || '');
if (initialRoom) ui.roomInput.value = initialRoom;

ui.go.addEventListener('click', () => {
  const name = ui.name.value.trim() || T.defaultPlayerName;
  if (mySeat < 0) return;
  // 不在此连接占座 —— 直接跳转到游戏页, 真正占座在 game.html 完成
  const room = normalizeRoom(ui.roomInput.value);
  const roomQ = room ? `&room=${room}` : '';
  location.href = `game.html?seat=${mySeat}&name=${encodeURIComponent(name)}${roomQ}`;
});

ui.goAi.addEventListener('click', () => {
  const name = ui.name.value.trim() || T.defaultPlayerName;
  // 单人模式: 玩家固定 seat=0 (南, 默认视角), 三个 AI 占 1/2/3 (西/北/东)
  location.href = `game.html?mode=single&seat=0&name=${encodeURIComponent(name)}`;
});

// UI-13: 在线模式的服务器 host 已在页脚 info-row 显示, 不再固定重复一遍; 单机才显示提示。
ui.ipnote.textContent = isSingleLobby ? T.singleModeNote : '';
if (ui.srvHost) ui.srvHost.textContent = isSingleLobby ? '—' : location.host;
connectPreview();
renderSeats();

// ============================================================
// handlers/lobby.ts — 大厅/玩家状态消息处理
// ============================================================
// 处理与大厅、座位、玩家进出相关的消息:
// WELCOME, ROOM_STATE, SEAT_FULL, ERROR,
// PLAYER_LEFT, PLAYER_DISCONNECTED, PLAYER_RECONNECTED
import { gameState } from '../state/game-state.ts';
import { networkRefs } from '../state/network-refs.ts';
import { DIR_NAME } from '../constants.ts';
import { ZH, fmtFill } from '../i18n/zh.ts';
import type { ServerMsg } from './index.ts';
import { toast, showError, handleServerError, renderPlayers, hideLoader } from '../ui.ts';

interface RoomSeat {
  name?: string | null;
  disconnected?: boolean;
  score?: number;
}

// 同步一家座位信息到 playerInfo (name/断线/累计计分)
function syncSeat(i: number, s: RoomSeat | undefined | null) {
  gameState.playerInfo[i].name = s && s.name ? s.name : '';
  gameState.playerInfo[i].disconnected = !!(s && s.disconnected);
  gameState.playerInfo[i].score = s && typeof s.score === 'number' ? s.score : 0;
}

function onWelcome(m: ServerMsg): void {
  if (networkRefs.ui.seatText) networkRefs.ui.seatText.textContent = DIR_NAME[m.yourSeat];
  for (let i = 0; i < 4; i++) {
    syncSeat(i, m.roomSeats[i]);
  }
  if (networkRefs.ui.playersBox) networkRefs.ui.playersBox.style.display = 'block';
  renderPlayers();
  hideLoader();
  toast(`你坐在 ${DIR_NAME[m.yourSeat]} 位`, 2000);
}

function onRoomState(m: ServerMsg): void {
  for (let i = 0; i < 4; i++) {
    syncSeat(i, m.seats[i]);
  }
  renderPlayers();
  if (m.seats.every((s: RoomSeat) => s && s.name && !s.disconnected)) {
    if (networkRefs.ui.loaderText) networkRefs.ui.loaderText.textContent = ZH.loaderReady;
  }
}

function onSeatFull(): void {
  showError(ZH.errSeatTakenTitle, ZH.errSeatTakenMsg);
  setTimeout(() => (location.href = 'index.html'), 2000);
}

function onError(m: ServerMsg): void {
  handleServerError(m.msg);
}

function onPlayerLeft(m: ServerMsg): void {
  gameState.playerInfo[m.seat].name = '';
  renderPlayers();
  toast(fmtFill(ZH.toastPlayerLeftFmt, { name: m.name || ZH.defaultPlayerName }), 2000);
}

function onPlayerDisconnected(m: ServerMsg): void {
  gameState.playerInfo[m.seat].disconnected = true;
  renderPlayers();
  toast(fmtFill(ZH.toastPlayerDisconnectedFmt, { name: m.name || ZH.defaultPlayerName }), 3000);
}

function onPlayerReconnected(m: ServerMsg): void {
  gameState.playerInfo[m.seat].disconnected = false;
  renderPlayers();
  toast(fmtFill(ZH.toastPlayerReconnectedFmt, { name: m.name || ZH.defaultPlayerName }), 2000);
}

export { onWelcome, onRoomState, onSeatFull, onError, onPlayerLeft, onPlayerDisconnected, onPlayerReconnected };

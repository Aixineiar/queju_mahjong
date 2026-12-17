// ============================================================
// handlers/lobby.ts — 大厅/玩家状态消息处理
// ============================================================
// 处理与大厅、座位、玩家进出相关的消息:
// WELCOME, ROOM_STATE, SEAT_FULL, ERROR,
// PLAYER_LEFT, PLAYER_DISCONNECTED, PLAYER_RECONNECTED
import { gameState } from '../state/game-state.ts';
import { networkRefs } from '../state/network-refs.ts';
import { DIR_NAME } from '../constants.ts';
import { T, fmtFill } from '../i18n/index.ts';
import type { ServerMsg } from './index.ts';
import { toast, showError, handleServerError, renderPlayers, hideLoader, pushLog } from '../ui.ts';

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
  if (networkRefs.ui.playersBox) networkRefs.ui.playersBox.classList.add('on');
  renderPlayers();
  hideLoader();
  toast(fmtFill(T.toastSeatAtFmt, { dir: DIR_NAME[m.yourSeat] }), 2000);
  pushLog(fmtFill(T.toastSeatAtFmt, { dir: DIR_NAME[m.yourSeat] }), 'acc');
}

function onRoomState(m: ServerMsg): void {
  for (let i = 0; i < 4; i++) {
    syncSeat(i, m.seats[i]);
  }
  renderPlayers();
  if (m.seats.every((s: RoomSeat) => s && s.name && !s.disconnected)) {
    if (networkRefs.ui.loaderText) networkRefs.ui.loaderText.textContent = T.loaderReady;
  }
}

function onSeatFull(): void {
  showError(T.errSeatTakenTitle, T.errSeatTakenMsg);
  setTimeout(() => (location.href = 'index.html'), 2000);
}

function onError(m: ServerMsg): void {
  // code: 机器可读错误码 (可选), 客户端按它分级; msg 仅作展示文本
  handleServerError(m.msg, m.code);
}

function onPlayerLeft(m: ServerMsg): void {
  gameState.playerInfo[m.seat].name = '';
  renderPlayers();
  toast(fmtFill(T.toastPlayerLeftFmt, { name: m.name || T.defaultPlayerName }), 2000);
  pushLog(fmtFill(T.toastPlayerLeftFmt, { name: m.name || T.defaultPlayerName }), 'sys');
}

function onPlayerDisconnected(m: ServerMsg): void {
  gameState.playerInfo[m.seat].disconnected = true;
  renderPlayers();
  toast(fmtFill(T.toastPlayerDisconnectedFmt, { name: m.name || T.defaultPlayerName }), 3000);
  pushLog(fmtFill(T.toastPlayerDisconnectedFmt, { name: m.name || T.defaultPlayerName }), 'neg');
}

function onPlayerReconnected(m: ServerMsg): void {
  gameState.playerInfo[m.seat].disconnected = false;
  renderPlayers();
  toast(fmtFill(T.toastPlayerReconnectedFmt, { name: m.name || T.defaultPlayerName }), 2000);
  pushLog(fmtFill(T.toastPlayerReconnectedFmt, { name: m.name || T.defaultPlayerName }), 'pos');
}

export { onWelcome, onRoomState, onSeatFull, onError, onPlayerLeft, onPlayerDisconnected, onPlayerReconnected };

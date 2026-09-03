// ============================================================
// handlers/win.ts — 胡牌弹窗与重启进度
// ============================================================
// 处理 WIN_BC 弹窗展示与 RESTART_PROGRESS:
// - onWinBc: 展示所有人手牌正面、赢家高亮、弹窗与"再来一局"按钮
// - showRestartFloat: 显示浮动"再来一局"按钮
// - onRestartProgress: 更新准备进度
// - hideWinOverlay: 统一的关闭入口 (同时取消自动关闭定时器), 供发牌/重置流程调用
import * as CANNON from '../physics.ts';
import { gameState } from '../state/game-state.ts';
import { handState } from '../state/hand-state.ts';
import type { ServerMsg } from './index.ts';
import { sceneRefs } from '../state/scene-refs.ts';
import { interactionState } from '../state/interaction-state.ts';
import { networkRefs } from '../state/network-refs.ts';
import { DIR_NAME, MSG, MY_SEAT, STAND_TILE_Y, CFG, EMISSIVE, handTrack, alongToWorld } from '../constants.ts';
import { ZH, fmtFill } from '../i18n/zh.ts';
import { createStandTile, setEmissive } from '../board.ts';
import { hideClaimBar, renderPlayers, stopTurnCountdown, armWinOverlayAutoDismiss, showWinOverlay } from '../ui.ts';
import { tipOverTile } from '../animation/tile-anims.ts';
import { world } from '../physics.ts';
import { send } from '../network.ts';
import { yawQuat, restBody } from '../geo.ts';

interface ProtocolTile {
  type: string;
  value: number | string;
  id: number;
}
interface ScoreBreakdown {
  name: string;
  fan: number;
}
interface ScoreInfo {
  fan?: number;
  breakdown?: ScoreBreakdown[];
}
interface _WinBcMsg {
  seat: number;
  hands?: Record<number, ProtocolTile[]> | ProtocolTile[][];
  draw?: boolean;
  selfDraw?: boolean;
  fromSeat?: number;
  score?: ScoreInfo;
}
interface _RestartProgressMsg {
  ready: number[];
  total: number;
}

function onWinBc(m: ServerMsg): void {
  hideClaimBar();
  stopTurnCountdown(); // 本局结束, 停止回合倒计时
  gameState.gameEnded = true;
  gameState.winnerSeat = m.seat;

  // 同步累计计分快照 (服务器附带各家总分)
  if (Array.isArray(m.scores)) {
    for (let s = 0; s < 4 && s < m.scores.length; s++) {
      gameState.playerInfo[s].score = m.scores[s];
    }
    renderPlayers();
  }

  // 1. 展示所有人手牌正面朝上 (替换别人的牌背为真实牌面)
  if (m.hands) {
    for (let s = 0; s < 4; s++) {
      if (s === MY_SEAT) continue; // 自己的手牌已经是正面
      const realHand: ProtocolTile[] = (m.hands as unknown as Record<number, ProtocolTile[]>)[s] || [];
      // 移除旧的牌背占位
      for (const o of handState.oppHands[s]) {
        if (sceneRefs.seatPivot) sceneRefs.seatPivot.remove(o.mesh);
        if (o.body) world.removeBody(o.body);
      }
      handState.oppHands[s] = [];
      // 用真实牌面重建
      const tr = handTrack(s);
      const q = yawQuat(tr.rotY);
      realHand.forEach((tile: ProtocolTile, idx: number) => {
        const obj = createStandTile(tile.type, tile.value, tile.id);
        if (sceneRefs.seatPivot) sceneRefs.seatPivot.add(obj.mesh);
        const along = (idx - (realHand.length - 1) / 2) * (CFG.tile.w + CFG.spacing.handGap);
        const pos = alongToWorld(s, along);
        obj.body.position.set(pos.x, STAND_TILE_Y, pos.z);
        obj.body.quaternion.set(q.x, q.y, q.z, q.w);
        obj.body.type = CANNON.Body.KINEMATIC;
        restBody(obj.body);
        interactionState.dirtyBodies.set(obj.body, obj.mesh);
        handState.oppHands[s].push(obj);
      });
    }
  }

  // 自己的手牌
  for (const o of handState.myHand) tipOverTile(o, MY_SEAT);
  // 别人的手牌
  for (let s = 0; s < 4; s++) {
    if (s === MY_SEAT) continue;
    for (const o of handState.oppHands[s]) tipOverTile(o, s);
  }

  // 2. 赢家手牌高亮 (金色发光)
  // 流局 (m.seat === -1) 时跳过赢家高亮
  if (m.seat >= 0) {
    const winnerSeat = m.seat;
    const winnerTiles = winnerSeat === MY_SEAT ? handState.myHand : handState.oppHands[winnerSeat];
    for (const o of winnerTiles) {
      setEmissive(o.mesh, EMISSIVE.HIGHLIGHT);
    }
    // 赢家副露也高亮
    for (const g of handState.meldGroups[winnerSeat]) {
      for (const o of g.objs) setEmissive(o.mesh, EMISSIVE.HIGHLIGHT);
    }
  }

  // 3. 显示胡牌弹窗 (2 秒后自动关闭, 不挡视线)
  // 流局处理 (seat=-1 + draw=true) — 显示"流局"提示, 不高亮赢家; 同时展示番数明细
  if (networkRefs.ui.winTitle)
    networkRefs.ui.winTitle.textContent = m.draw ? ZH.winDraw : m.selfDraw ? ZH.winSelfDraw : ZH.winTitle;
  if (networkRefs.ui.winInfo) {
    if (m.draw) {
      networkRefs.ui.winInfo.textContent = ZH.winInfoDraw;
    } else {
      const who = m.seat === MY_SEAT ? ZH.winYou : DIR_NAME[m.seat];
      let info =
        fmtFill(ZH.winWhoFmt, { who }) +
        (m.fromSeat !== undefined && m.fromSeat >= 0 && !m.selfDraw
          ? fmtFill(ZH.winPointFmt, { dir: DIR_NAME[m.fromSeat] })
          : '');
      // 算番异常时服务端带 scoreError=true, 客户端显式提示「按基准 1 番计」
      if ((m as any).scoreError) {
        info += '\n' + ZH.winScoreError;
      } else if (m.score && m.score.breakdown && m.score.breakdown.length > 0) {
        const fanText = `${m.score.fan ?? 0} 番: ${m.score.breakdown.map((b: ScoreBreakdown) => `${b.name}(${b.fan})`).join('、')}`;
        info += '\n' + fanText;
      }
      // 累计总分
      if (Array.isArray(m.scores)) {
        info +=
          '\n总分 ' + m.scores.map((sc: number, s: number) => `${DIR_NAME[s]} ${sc > 0 ? '+' : ''}${sc}`).join(' · ');
      }
      networkRefs.ui.winInfo.textContent = info;
    }
  }
  showWinOverlay();

  // 4 秒后自动关闭 (原 2 秒阅读时间不足), 同时支持点击遮罩立即关闭。
  // 定时器的生命周期管理放在 ui.ts —— 发牌、牌桌重置、重开新局都要取消它, 而
  // win.ts 不能反向被 board.ts 依赖 (board.ts 是 win.ts 的上游, 会形成循环)。
  armWinOverlayAutoDismiss(showRestartFloat);
}

const RESTART_CONFIRM_WINDOW_MS = 3000;

function showRestartFloat(): void {
  const restartFloat = networkRefs.ui.restartFloat;
  if (restartFloat) {
    restartFloat.classList.add('show');
    const btn = networkRefs.ui.restartFloatBtn ?? null;
    const info = networkRefs.ui.restartFloatInfo;
    if (btn) {
      btn.disabled = false;
      btn.textContent = ZH.btnRestart;
      // 二次确认: 首次点击只进入确认态 (3s 内再点才真正准备),
      // 防结算弹窗关闭瞬间误触。出牌是高频操作不加确认, 此处是低频入口。
      let armed = false;
      let armTimer: ReturnType<typeof setTimeout> | null = null;
      btn.onclick = () => {
        if (armed) {
          if (armTimer) clearTimeout(armTimer);
          armed = false;
          send({ type: MSG.RESTART });
          btn.disabled = true;
          btn.textContent = ZH.btnReady;
          return;
        }
        armed = true;
        btn.textContent = ZH.btnRestartConfirm;
        armTimer = setTimeout(() => {
          armed = false;
          if (!btn.disabled) btn.textContent = ZH.btnRestart;
        }, RESTART_CONFIRM_WINDOW_MS);
      };
    }
    if (info) info.textContent = ZH.restartInfo;
  }
}

function onRestartProgress(m: ServerMsg): void {
  const readyCount = m.ready.length;
  const total = m.total;
  const info = networkRefs.ui.restartFloatInfo;
  if (info) {
    info.textContent = `${ZH.restartProgressPrefix} ${readyCount}/${total}`;
  }
  // 如果自己也准备了, 禁用按钮
  if (m.ready.includes(MY_SEAT)) {
    const btn = networkRefs.ui.restartFloatBtn ?? null;
    if (btn) {
      btn.disabled = true;
      btn.textContent = ZH.btnReady;
    }
  }
  // 全员准备后隐藏浮动按钮
  if (readyCount >= total) {
    const restartFloat = networkRefs.ui.restartFloat;
    if (restartFloat) restartFloat.classList.remove('show');
  }
}

export { onWinBc, onRestartProgress };

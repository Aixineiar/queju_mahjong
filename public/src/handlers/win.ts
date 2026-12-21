// ============================================================
// handlers/win.ts — 胡牌弹窗与重启进度
// ============================================================
// 处理 WIN_BC 弹窗展示与 RESTART_PROGRESS:
// - onWinBc: 展示所有人手牌正面、赢家高亮、弹窗与"再来一局"按钮
// - showRestartFloat: 显示浮动"再来一局"按钮
// - onRestartProgress: 更新准备进度
// - hideWinOverlay: 统一的关闭入口 (同时取消自动关闭定时器), 供发牌/重置流程调用
import * as CANNON from '../core/physics.ts';
import { gameState } from '../state/game-state.ts';
import { handState } from '../state/hand-state.ts';
import type { ServerMsg } from './index.ts';
import { sceneRefs } from '../state/scene-refs.ts';
import { interactionState } from '../state/interaction-state.ts';
import { networkRefs } from '../state/network-refs.ts';
import { MSG, MY_SEAT, STAND_TILE_Y, CFG, EMISSIVE, handTrack, alongToWorld, tileLabel } from '../constants.ts';
import { T, fmtFill, dirLabel, fanName } from '../i18n/index.ts';
import { resolveRestartProgress } from '../core/net-guard.ts';
import { renderWinReport } from '../ui/feedback-ui.ts';
import { createStandTile, setEmissive } from '../board.ts';
import {
  hideClaimBar,
  renderPlayers,
  stopTurnCountdown,
  armWinOverlayDismiss,
  showWinOverlay,
  pushLog,
} from '../ui.ts';
import { tipOverTile } from '../animation/tile-anims.ts';
import { world } from '../core/physics.ts';
import { send } from '../network.ts';
import { yawQuat, restBody } from '../core/geo.ts';
import { playSound } from '../core/audio.ts';

interface ProtocolTile {
  type: string;
  value: number | string;
  id: number;
}
function onWinBc(m: ServerMsg): void {
  playSound('win');
  hideClaimBar();
  stopTurnCountdown(); // 本局结束, 停止回合倒计时
  gameState.gameEnded = true;
  gameState.winnerSeat = m.seat;
  // 结算前的累计分快照: 用于在结算里显示「本局分差」(零和校验通过才显示)
  const prevScores = gameState.playerInfo.map((p) => p.score);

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

  // 2. 赢家手牌高亮 (电青发光)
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

  // 3. 结算报告弹窗 (结构化: 番型明细逐行 + 各家总分网格)
  const card = document.getElementById('winCard');
  if (card) card.classList.toggle('draw', !!m.draw);
  if (networkRefs.ui.winTitle)
    networkRefs.ui.winTitle.textContent = m.draw ? T.winDraw : m.selfDraw ? T.winSelfDraw : T.winTitle;
  renderSettlement(m, prevScores);

  // 战况日志
  if (m.draw) {
    pushLog(T.winInfoDraw, 'vio');
  } else {
    const who = m.seat === MY_SEAT ? T.winYou : dirLabel(m.seat);
    pushLog(fmtFill(T.logWinFmt, { who, fan: m.score?.fan ?? '?' }), 'acc');
  }

  showWinOverlay();

  // UI-03: 不再 4 秒自动关、不点任意处关; 关闭按钮/遮罩/Esc 关闭后显示
  // “再来一局 + 上局结算”浮卡, 可再次打开结算。生命周期管理在 ui.ts。
  armWinOverlayDismiss(showRestartFloat);
}

/**
 * 渲染结构化结算报告:
 *   印章赢家揭示 (座位+名+胡牌方式) → 点炮关系 (点炮者 → 胡牌者) → 赢家手牌
 *   → 番型明细表 (逐行点线引导) → 合计番数 → 各家总分 (+ 本局分差) → 连庄提示
 * 具体 DOM 构建在 feedback-ui.ts (独立表现层); 这里只把 WIN_BC 载荷规范化。
 * 玩家名/番型名不经过 innerHTML, 无注入面。
 */
function renderSettlement(m: ServerMsg, prevScores: number[] = []): void {
  const winnerSeat = typeof m.seat === 'number' ? m.seat : -1;
  const fromSeat = typeof m.fromSeat === 'number' ? m.fromSeat : -1;
  const bd: { name?: string; fan?: number }[] = Array.isArray(m.score?.breakdown) ? m.score.breakdown : [];

  // 赢家手牌 (WIN_BC 已公开全家手牌): 用 tileLabel 本地化, 标出和牌张
  let handTiles: { label: string; win?: boolean }[] | null = null;
  const hands = m.hands as Record<number, { type: string; value: number | string; id: number }[]> | undefined;
  const winnerHand = !m.draw && winnerSeat >= 0 && hands ? hands[winnerSeat] : null;
  if (Array.isArray(winnerHand) && winnerHand.length > 0) {
    handTiles = winnerHand.map((t) => ({ label: tileLabel(t), win: false }));
    const winId = m.tile && typeof m.tile.id === 'number' ? m.tile.id : null;
    let idx = winId !== null ? winnerHand.findIndex((t) => t.id === winId) : -1;
    if (idx < 0 && m.tile) {
      const label = tileLabel(m.tile);
      if (!m.selfDraw) {
        // 点炮/抢杠: WIN_BC.hands[赢家] 只有 13 张暗手 (弃牌不入暗手), 把和牌张补在末尾
        handTiles.push({ label, win: true });
        idx = -2;
      } else {
        for (let i = handTiles.length - 1; i >= 0; i--) {
          if (handTiles[i].label === label) {
            idx = i;
            break;
          }
        }
      }
    }
    if (idx >= 0) handTiles[idx].win = true;
  }

  renderWinReport(networkRefs.ui.winInfo, {
    draw: !!m.draw,
    selfDraw: !!m.selfDraw,
    winnerSeat,
    fromSeat,
    mySeat: MY_SEAT,
    scores: Array.isArray(m.scores) ? m.scores : null,
    prevScores,
    fan: typeof m.score?.fan === 'number' ? m.score.fan : 0,
    breakdown: bd.map((b) => ({ name: fanName(b.name || ''), fan: b.fan })),
    winningTile: m.tile ? tileLabel(m.tile) : '',
    scoreError: !!m.scoreError,
    tenpai: Array.isArray(m.tenpai) ? m.tenpai : null,
    nextDealer: typeof m.newDealer === 'number' ? m.newDealer : null,
    repeatDealer: !!m.isRepeatDealer,
    names: gameState.playerInfo.map((p) => p.name || ''),
    handTiles,
  });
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
      btn.textContent = T.btnRestart;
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
          btn.textContent = T.btnReady;
          return;
        }
        armed = true;
        btn.textContent = T.btnRestartConfirm;
        armTimer = setTimeout(() => {
          armed = false;
          if (!btn.disabled) btn.textContent = T.btnRestart;
        }, RESTART_CONFIRM_WINDOW_MS);
      };
    }
    if (info) info.textContent = T.restartInfo;
  }
}

function onRestartProgress(m: ServerMsg): void {
  // U-04: ready 缺失/非数组按空席兜底, total 非有限数按 0; 不出现 undefined / NaN 比较
  const progress = resolveRestartProgress(m, MY_SEAT);
  const info = networkRefs.ui.restartFloatInfo;
  if (info) {
    info.textContent = `${T.restartProgressPrefix} ${progress.ready.length}/${progress.total}`;
  }
  // 如果自己也准备了, 禁用按钮
  if (progress.includesMine) {
    const btn = networkRefs.ui.restartFloatBtn ?? null;
    if (btn) {
      btn.disabled = true;
      btn.textContent = T.btnReady;
    }
  }
  // 全员准备后隐藏浮动按钮 (total 为 0 时不编造进度, 不自动隐藏)
  if (progress.total > 0 && progress.ready.length >= progress.total) {
    const restartFloat = networkRefs.ui.restartFloat;
    if (restartFloat) restartFloat.classList.remove('show');
  }
}

export { onWinBc, onRestartProgress };

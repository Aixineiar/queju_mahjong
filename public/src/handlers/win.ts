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
import { T, fmtFill } from '../i18n/index.ts';
import { createStandTile, setEmissive } from '../board.ts';
import {
  hideClaimBar,
  renderPlayers,
  stopTurnCountdown,
  armWinOverlayAutoDismiss,
  showWinOverlay,
  pushLog,
} from '../ui.ts';
import { tipOverTile } from '../animation/tile-anims.ts';
import { world } from '../physics.ts';
import { send } from '../network.ts';
import { yawQuat, restBody } from '../geo.ts';
import { playSound } from '../audio.ts';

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
  renderSettlement(m);

  // 战况日志
  if (m.draw) {
    pushLog(T.winInfoDraw, 'vio');
  } else {
    const who = m.seat === MY_SEAT ? T.winYou : DIR_NAME[m.seat];
    pushLog(fmtFill(T.logWinFmt, { who, fan: m.score?.fan ?? '?' }), 'acc');
  }

  showWinOverlay();

  // 4 秒后自动关闭 (原 2 秒阅读时间不足), 同时支持点击遮罩立即关闭。
  // 定时器的生命周期管理放在 ui.ts —— 发牌、牌桌重置、重开新局都要取消它, 而
  // win.ts 不能反向被 board.ts 依赖 (board.ts 是 win.ts 的上游, 会形成循环)。
  armWinOverlayAutoDismiss(showRestartFloat);
}

/**
 * 渲染结构化结算报告:
 *   副标题 (谁胡/点炮) → 番型明细表 (逐行点线引导) → 合计番数
 *   → 各家总分网格 (方位/总分) → 连庄提示
 * 全部用 DOM API 构建, 玩家名/番型名不经过 innerHTML, 无注入面。
 */
function renderSettlement(m: ServerMsg): void {
  const info = networkRefs.ui.winInfo;
  if (!info) return;
  info.textContent = '';

  if (m.draw) {
    // 流局: 副标题 + 各家总分 + 听牌状态
    const sub = document.createElement('div');
    sub.className = 'winSub';
    sub.textContent = T.winInfoDraw;
    info.appendChild(sub);

    if (Array.isArray(m.tenpai)) {
      const ten = document.createElement('div');
      ten.className = 'winNote';
      const parts: string[] = [];
      for (let s = 0; s < 4 && s < m.tenpai.length; s++) {
        parts.push(`${DIR_NAME[s]} ${m.tenpai[s] ? T.tenpaiYes : T.tenpaiNo}`);
      }
      ten.textContent = `${T.tenpaiLabel} ${parts.join(' · ')}`;
      info.appendChild(ten);
    }
  } else {
    // 副标题: 谁胡 + 点炮者
    const sub = document.createElement('div');
    sub.className = 'winSub';
    const who = m.seat === MY_SEAT ? T.winYou : DIR_NAME[m.seat];
    let subText = fmtFill(T.winWhoFmt, { who });
    if (m.fromSeat !== undefined && m.fromSeat >= 0 && !m.selfDraw) {
      subText += ' ' + fmtFill(T.winPointFmt, { dir: DIR_NAME[m.fromSeat] });
    }
    sub.textContent = subText;
    info.appendChild(sub);

    // 算番异常提示
    if ((m as any).scoreError) {
      const err = document.createElement('div');
      err.className = 'winErr';
      err.textContent = T.winScoreError;
      info.appendChild(err);
    }

    // 番型明细表
    const bd = m.score?.breakdown;
    if (Array.isArray(bd) && bd.length > 0) {
      const table = document.createElement('div');
      table.className = 'winFan';
      for (const b of bd) {
        const row = document.createElement('div');
        row.className = 'winFanRow';
        const name = document.createElement('span');
        name.className = 'fname';
        name.textContent = b.name;
        const leader = document.createElement('span');
        leader.className = 'leader';
        const fan = document.createElement('span');
        fan.className = 'ffan';
        fan.textContent = `${b.fan} ${T.fanUnit}`;
        row.appendChild(name);
        row.appendChild(leader);
        row.appendChild(fan);
        table.appendChild(row);
      }
      const total = document.createElement('div');
      total.className = 'winFanTotal';
      const label = document.createElement('span');
      label.textContent = T.winTotalLabel;
      const val = document.createElement('b');
      val.textContent = `${m.score?.fan ?? 0} ${T.fanUnit}`;
      total.appendChild(label);
      total.appendChild(val);
      table.appendChild(total);
      info.appendChild(table);
    }
  }

  // 各家总分网格 (带正负配色; 点炮场景 delta 即 -fan, 无逐家明细数据, 只展示总分)
  if (Array.isArray(m.scores)) {
    const grid = document.createElement('div');
    grid.className = 'winScores';
    for (let s = 0; s < 4 && s < m.scores.length; s++) {
      const cell = document.createElement('div');
      cell.className = 'wsCell' + (s === MY_SEAT ? ' me' : '');
      const d = document.createElement('span');
      d.className = 'd';
      d.textContent = DIR_NAME[s];
      const total = document.createElement('span');
      total.className = 'delta' + (m.scores[s] > 0 ? ' pos' : m.scores[s] < 0 ? ' neg' : '');
      total.textContent = (m.scores[s] > 0 ? '+' : '') + m.scores[s];
      cell.appendChild(d);
      cell.appendChild(total);
      grid.appendChild(cell);
    }
    info.appendChild(grid);
  }

  // 下局庄家提示 (newDealer / isRepeatDealer 由 WIN_BC 附带)
  const nd = (m as any).newDealer;
  if (typeof nd === 'number' && nd >= 0 && !m.draw) {
    const note = document.createElement('div');
    note.className = 'winNote';
    note.textContent = fmtFill(T.winNextDealerFmt, {
      dir: DIR_NAME[nd],
      repeat: (m as any).isRepeatDealer ? T.winRepeatDealer : T.winMoveDealer,
    });
    info.appendChild(note);
  }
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
  const readyCount = m.ready.length;
  const total = m.total;
  const info = networkRefs.ui.restartFloatInfo;
  if (info) {
    info.textContent = `${T.restartProgressPrefix} ${readyCount}/${total}`;
  }
  // 如果自己也准备了, 禁用按钮
  if (m.ready.includes(MY_SEAT)) {
    const btn = networkRefs.ui.restartFloatBtn ?? null;
    if (btn) {
      btn.disabled = true;
      btn.textContent = T.btnReady;
    }
  }
  // 全员准备后隐藏浮动按钮
  if (readyCount >= total) {
    const restartFloat = networkRefs.ui.restartFloat;
    if (restartFloat) restartFloat.classList.remove('show');
  }
}

export { onWinBc, onRestartProgress };

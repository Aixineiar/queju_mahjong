// ============================================================
// server/protocol.ts — 协议分发 (C→S 消息 → handler)
// ============================================================
// 只做"按消息类型找 handler 并调用", 不持有状态:
// 权威状态经 Room 读写 (座位表 / 广播 / GameCore), 防挂机定时器经
// AutoTimers 读写。占座三分支 (reconnect/refresh/new) 在 room.ts,
// 这里只把 JOIN 转发过去。
// ------------------------------------------------------------
import type { WebSocket } from 'ws';
import { DICE_ORDER, PHASE, MSG } from '../public/proto/protocol.mjs';
import { canWin, type Tile } from '../lib/mahjong.ts';
import { validateDiscard } from '../lib/game-flow.ts';
import { TEST_DEAL_ENABLED, tick } from './scheduler.ts';
import { logger } from './logger.ts';
import type { AutoTimers } from './timers.ts';
import type { Room } from './room.ts';
import { handleJoin } from './room.ts';

export type WsHandler = (ws: WebSocket, m: Record<string, unknown>) => void;

export interface Protocol {
  handleMessage(ws: WebSocket, m: Record<string, unknown>): void;
}

export function createProtocol(room: Room, autoTimers: AutoTimers): Protocol {
  const core = () => room.core;

  const HANDLERS: Record<string, WsHandler> = {
    [MSG.JOIN](ws, m) {
      handleJoin(room, ws, m);
    },

    [MSG.ROLL_DICE](ws) {
      const c = core();
      if (c.phase !== PHASE.DICE) return;
      const curSeat = DICE_ORDER[c.diceCursor];
      if (ws.mySeat !== curSeat) {
        room.send(ws, { type: MSG.ERROR, msg: '还没轮到你投骰子' });
        return;
      }
      autoTimers.clearDiceTimer();
      c.rollDiceFor(curSeat);
    },

    [MSG.START_DEAL](ws) {
      const c = core();
      if (c.phase !== PHASE.DEAL || c.dealing) {
        if (c.dealing) room.send(ws, { type: MSG.ERROR, msg: '发牌进行中' });
        return;
      }
      if (ws.mySeat !== c.dealer) {
        room.send(ws, { type: MSG.ERROR, msg: '只有庄家可以开始发牌' });
        return;
      }
      logger.info('game', '庄家发牌', { dealer: c.dealer });
      c.runDealSequence(c.dealer, false);
    },

    [MSG.TEST_DEAL](ws, m) {
      // 安全守护: 测试发牌仅在 TEST_MODE 或 MANUAL_TEST 时可用
      const c = core();
      if (c.dealing) {
        room.send(ws, { type: MSG.ERROR, msg: '发牌进行中' });
        return;
      }
      if (!TEST_DEAL_ENABLED) {
        room.send(ws, { type: MSG.ERROR, msg: '测试发牌仅在测试模式可用 (NODE_ENV=test 或 MANUAL_TEST=1)' });
        logger.warn('security', '生产环境拒绝 TEST_DEAL 请求', { seat: ws.mySeat });
        return;
      }
      if (c.phase !== PHASE.DEAL) return;
      if (ws.mySeat !== c.dealer) {
        room.send(ws, { type: MSG.ERROR, msg: '只有庄家可以发牌' });
        return;
      }
      // 客户端按钮不发 scenario (默认 'default'), e2e 测试发 {type:'testDeal', scenario:'pong'} 等
      const scenario = (m && (m.scenario as string)) || 'default';
      logger.info('game', '庄家测试发牌', { dealer: c.dealer, scenario });
      c.runDealSequence(c.dealer, true, scenario);
    },

    [MSG.RESTART](ws) {
      const c = core();
      if (!c.gameOver && c.phase !== PHASE.WAITING) return;
      const seat = ws.mySeat ?? -1;
      if (seat < 0) {
        room.send(ws, { type: MSG.ERROR, msg: '未入座' });
        return;
      }
      if (!room.seats.every((s) => s)) {
        room.send(ws, { type: MSG.ERROR, msg: '需4人在座' });
        return;
      }
      room.restartReady.add(seat);
      // 广播当前准备进度
      room.broadcast({
        type: MSG.RESTART_PROGRESS,
        ready: [...room.restartReady],
        total: 4,
      });
      if (room.restartReady.size >= 4) {
        room.resetRoundState(); // 再来一局: 同一会话, 圈/局计数延续
        logger.info('game', '全员准备, 再来一局', { initiator: seat });
        tick(() => room.core.startDicePhase(), 300);
      }
    },

    [MSG.DISCARD](ws, m) {
      const c = core();
      if (c.phase !== PHASE.PLAY || c.gameOver) return;
      const bySeat = ws.mySeat;
      if (bySeat == null || bySeat < 0) return;
      // 校验出牌合法性 (回合归属 / 认领窗口 / 手牌持有)
      const validation = validateDiscard(c.hands[bySeat], m.tileId as number, c.currentTurn, bySeat, !!c.claim);
      if (!validation.ok) {
        room.send(ws, { type: MSG.ERROR, msg: validation.reason! });
        return;
      }
      // 从该家暗手牌移除这张牌(权威)
      const idx = c.hands[bySeat].findIndex((t) => t.id === m.tileId);
      if (idx < 0) {
        room.send(ws, { type: MSG.ERROR, msg: '你没有这张牌' });
        return;
      }
      const tile = c.hands[bySeat].splice(idx, 1)[0];
      // 弃牌坐标不再由客户端发送 (单一布局源在 constants.ts/discardCell),
      // 服务端只验证合法性, 落点 idx 由 performDiscard 内部基于 discards[bySeat].length 计算
      c.performDiscard(bySeat, tile, false);
    },

    [MSG.CLAIM](ws, m) {
      const c = core();
      if (c.phase !== PHASE.PLAY || c.gameOver) return;
      const seat = ws.mySeat ?? -1;
      const action = m.action as 'win' | 'kong' | 'pong' | 'ckong' | 'addKong' | 'pass';
      // A) 弃牌认领窗口
      if (c.claim && c.claim.offers[seat]) {
        if (action === 'pass' || c.claim.offers[seat].includes(action)) {
          // 仅 win/kong/pong/pass 进入 responses (ckong/addKong 走 B 分支)
          const claimAction: 'win' | 'kong' | 'pong' | 'pass' =
            action === 'win' || action === 'kong' || action === 'pong' || action === 'pass' ? action : 'pass';
          c.claim.responses[seat] = { action: claimAction, value: m.value as Tile | undefined };
          // 所有可认领者都已响应 → 立即裁决
          const allAnswered = Object.keys(c.claim.offers).every((s) => c.claim!.responses[+s]);
          if (allAnswered) c.resolveClaims();
        }
        return;
      }
      // B) 自己回合的自摸操作(自摸胡 / 暗杠 / 续杠)
      // 碰后必须先出牌 (mustDiscardOnly), 不允许再声明自摸胡/暗杠/续杠
      if (seat === c.currentTurn && !c.claim && !c.mustDiscardOnly) {
        if (action === 'win') {
          if (canWin(c.hands[seat], c.melds[seat].length)) {
            c.doWin(seat, null, -1, true, {
              // 杠后补牌自摸 → 杠上开花; 牌墙已空的自摸 → 海底捞月
              isAfterKong: seat === c.kongDrawSeat,
              isLastTile: c.isLastTileDrawn(),
            });
          }
          return;
        }
        if (action === 'ckong' || action === 'addKong') {
          c.doKong(seat, action, m.value as Tile);
          return;
        }
      }
    },
  };

  return {
    handleMessage(ws: WebSocket, m: Record<string, unknown>) {
      const handler = HANDLERS[m.type as string];
      if (!handler) {
        logger.warn('ws', '未知消息类型', { type: m.type, seat: ws.mySeat });
        return;
      }
      handler(ws, m);
    },
  };
}

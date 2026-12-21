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
import { classifyClaimMsg, takeDiscardTile } from '../lib/claim-flow.ts';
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

  // handler 表本身用类型化字面量写, 便于保持参数类型推导; 分发时再拷进
  // 无原型对象 (见下方 HANDLERS)。
  const HANDLER_LIST: Record<string, WsHandler> = {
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

    [MSG.SYNC](ws) {
      // 客户端失步恢复入口 (弃牌被拒 / 收到内部错误后请求权威状态重发)。
      // 只读操作, 幂等可重入; 未入座连接无事可同步。
      const seat = ws.mySeat ?? -1;
      if (seat < 0) return;
      room.send(ws, { type: MSG.RECONNECT_STATE, ...room.buildReconnectState(seat) });
      if (room.core.gameOver && room.winBc.snapshot) {
        room.send(ws, room.winBc.snapshot);
      }
    },

    [MSG.DISCARD](ws, m) {
      const c = core();
      if (c.phase !== PHASE.PLAY || c.gameOver) return;
      const bySeat = ws.mySeat;
      if (bySeat == null || bySeat < 0) return;
      // 校验 + 取牌 (lib/claim-flow 统一实现, 与单机引擎同一份守卫)
      // turnReady: advanceTurn 的延时摸牌窗口内 currentTurn 已指向下一家但尚未摸牌,
      // 必须拒绝提前 DISCARD (RULE-03)。
      const outcome = takeDiscardTile(c.hands[bySeat], m.tileId, c.currentTurn, bySeat, !!c.claim, c.turnReady);
      if (!outcome.ok || !outcome.tile) {
        // code: 机器可读错误码, 客户端按它做失步恢复/弹窗分级 (reason 仅展示)
        room.send(ws, { type: MSG.ERROR, msg: outcome.reason ?? '出牌被拒绝', code: outcome.code });
        return;
      }
      // 弃牌坐标不再由客户端发送 (单一布局源在 constants.ts/discardCell),
      // 服务端只验证合法性, 落点 idx 由 performDiscard 内部基于 discards[bySeat].length 计算
      c.performDiscard(bySeat, outcome.tile, false);
    },

    [MSG.CLAIM](ws, m) {
      const c = core();
      const seat = ws.mySeat ?? -1;
      // 统一守卫与分支选择 (lib/claim-flow): 与单机引擎共用同一份实现,
      // 消息级校验加固只需改 lib 一处即可同时生效于联机与单机。
      const d = classifyClaimMsg(
        {
          phase: c.phase,
          playPhase: PHASE.PLAY,
          gameOver: c.gameOver,
          claimActiveForSeat: !!(c.claim && c.claim.offers[seat]),
          claimOfferActions: (c.claim && c.claim.offers[seat]) || [],
          isMyTurn: seat === c.currentTurn,
          mustDiscardOnly: !!c.mustDiscardOnly,
          turnReady: c.turnReady,
          claimWindowOpen: !!c.claim,
        },
        m as { action?: unknown; value?: unknown }
      );
      if (d.kind === 'error') {
        room.send(ws, { type: MSG.ERROR, msg: d.reason, code: d.code });
        return;
      }
      if (d.kind === 'respond') {
        if (!c.claim) return; // classify 与执行之间状态不变 (单线程同步), 仅为类型收窄
        c.claim.responses[seat] = d.response;
        // 所有可认领者都已响应 → 立即裁决
        const allAnswered = Object.keys(c.claim.offers).every((s) => c.claim!.responses[+s]);
        if (allAnswered) c.resolveClaims();
        return;
      }
      if (d.kind === 'self-win') {
        if (canWin(c.hands[seat], c.melds[seat].length)) {
          c.doWin(seat, null, -1, true, {
            // 杠后补牌自摸 → 杠上开花; 牌墙已空的自摸 → 海底捞月
            isAfterKong: seat === c.kongDrawSeat,
            isLastTile: c.isLastTileDrawn(),
          });
        }
        return;
      }
      if (d.kind === 'self-kong') {
        c.doKong(seat, d.kongKind, d.value as Tile);
        return;
      }
      // ignore: 与历史行为一致, 静默丢弃
    },
  };

  // 无原型分发表: 普通对象字面量会让 type:"__proto__" / "constructor" / "toString"
  // 命中原型链上的值 (对象或函数), 轻则抛 TypeError, 重则执行 Object 构造器 ——
  // 未认证连接即可稳定触发异常路径, 并掩盖真实的"未知消息类型"统计。
  const HANDLERS: Record<string, WsHandler> = Object.assign(Object.create(null), HANDLER_LIST);

  return {
    handleMessage(ws: WebSocket, m: Record<string, unknown>) {
      const type = m?.type;
      // Object.hasOwn 双重保险: 即便 HANDLERS 表将来被改回普通对象, 原型链上的
      // __proto__/constructor 也不会被当成合法 handler。
      if (typeof type !== 'string' || !Object.hasOwn(HANDLERS, type)) {
        logger.warn('ws', '未知消息类型', { type, seat: ws.mySeat });
        return;
      }
      HANDLERS[type](ws, m);
    },
  };
}

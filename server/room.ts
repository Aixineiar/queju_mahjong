// ============================================================
// server/room.ts — 房间状态机 (座位 / 广播 / 占座与重连)
// ============================================================
// 职责:
//   - 座位表 seats[0..3] (唯一权威, 连接层/协议层经 Room 读写)
//   - S→C 消息出口: broadcast / send (含 per-connection seq 注入)
//   - 房间状态广播 (roomSeatList / broadcastRoom)
//   - 占座三分支: joinReconnect (断线重连) / joinRefresh (刷新) / joinNew (新占座)
//   - 一局重置入口 resetRoundState 与测试导出 (buildReconnectState / getState / drawForSeat)
//
// core 在 server.ts 装配阶段经 room.core 晚绑定 (GameCore 构造需要
// room.broadcast, 而 broadcast 不依赖 core, 无循环)。
// ------------------------------------------------------------
import type { WebSocket } from 'ws';
import { DICE_ORDER, PHASE, MSG } from '../public/proto/protocol.mjs';
import { GameCore } from '../lib/game-core.ts';
import { tick } from './scheduler.ts';
import { logger } from './logger.ts';
import { saveStats, loadStats } from './stats.ts';
import { sanitizeText, generateSeatToken } from './security.ts';
import { seatTokenMatches } from './seat-auth.ts';
import type { Seat, Tile } from './types.ts';

export interface RoomSeatInfo {
  seat: number;
  name: string | null;
  ready: boolean;
  disconnected: boolean;
  score: number;
}

export interface Room {
  /** 一局状态机 (晚绑定: createRoom() 之后由装配方赋值) */
  core: GameCore;
  /** 座位表: seats[seat] = { ws, name, score, ... } */
  seats: (Seat | null)[];
  /** 已点"再来一局"的 seat 集合 */
  restartReady: Set<number>;
  /** 胡牌后缓存 winBc 快照 (重连补发用) */
  winBc: { snapshot: object | null };
  /** 玩家重连成功后回调 (装配时注入: 取消全员断线兑底定时器) */
  onSeatResumed?(seat: number): void;

  broadcast(msg: object): void;
  send(ws: WebSocket | null, msg: object): void;
  roomSeatList(): RoomSeatInfo[];
  broadcastRoom(): void;
  saveAllSeatStats(): void;
  resetRoundState(newSession?: boolean): void;
  buildReconnectState(seat: number): Record<string, unknown>;
  getState(): Record<string, unknown>;
  drawForSeat(seat: number, fromBack?: boolean): Tile | null;
  /** C→S 消息入口 (装配方注入 protocol 层实现, 连接层只认识 Room) */
  handleMessage(ws: WebSocket, m: Record<string, unknown>): void;
}

export function createRoom(): Room {
  const seats: (Seat | null)[] = [null, null, null, null];
  const restartReady = new Set<number>();
  const winBc: { snapshot: object | null } = { snapshot: null };

  const room: Room = {
    core: null as unknown as GameCore, // 装配方赋值 (见 server.ts)
    seats,
    restartReady,
    winBc,

    broadcast(msg: object) {
      // 每条连接独立注入 seq (见 send()): 广播与点对点消息共用同一把连接级序号,
      // 客户端的跳号检测才能覆盖"仅发给自己的消息丢失"这一场景。
      const m = msg as Record<string, unknown>;
      for (const s of seats) if (s && s.ws && s.ws.readyState === s.ws.OPEN) room.send(s.ws, msg);
      // 缓存 winBc 快照, 用于胡牌后重连补发 (用未注入 seq 的原始 msg, 重发时重新注入新 seq)
      if (m.type === MSG.WIN_BC) {
        winBc.snapshot = msg;
      }
      // 胡牌或重置时清空快照
      if (m.type === MSG.PHASE && (m.phase === PHASE.DICE || m.phase === PHASE.DEAL)) {
        winBc.snapshot = null;
      }
    },

    send(ws: WebSocket | null, msg: object) {
      if (!ws || ws.readyState !== ws.OPEN) return;
      // 序号按连接维护: 每个连接看到的 S→C 消息序号严格连续递增,
      // 中间跳号即说明该连接丢了一条消息 (广播或点对点), 客户端据此主动重连。
      // 不能用全局序号: 广播发给 A 的 seq 与仅发给 B 的 seq 会互相插空,
      // A 会把 B 的专属序号当成自己的跳号, 触发无意义重连。
      const outSeq = (ws._outSeq ?? 0) + 1;
      ws._outSeq = outSeq;
      ws.send(JSON.stringify({ ...(msg as Record<string, unknown>), seq: outSeq }));
    },

    roomSeatList() {
      return seats.map((s, i) => ({
        seat: i,
        name: s ? s.name : null,
        ready: !!(s && s.ws),
        disconnected: !!(s && !s.ws && s.disconnectedAt),
        score: s ? s.score : 0, // 累计计分
      }));
    },

    broadcastRoom() {
      room.broadcast({ type: MSG.ROOM_STATE, seats: room.roomSeatList() });
    },

    saveAllSeatStats() {
      for (let i = 0; i < 4; i++) {
        if (seats[i]) saveStats(seats[i]!.playerId, seats[i]!.name, seats[i]!.score, seats[i]!.consecutiveDealerWins);
      }
    },

    // 重置一局数据 (4 人到齐 / 再来一局 共用)
    // newSession=true 时圈/局计数一并归零 (4 人到齐 / 全员断线重置);
    // 再来一局传 false, 局数延续
    resetRoundState(newSession = false) {
      // 一局状态全在 GameCore 里; 房间级的 restartReady 与 winBc 快照由
      // host.onRoundReset 钩子清理, 保证两处不会各自漏清一半。
      room.core.resetRoundState(newSession);
    },

    // 包含: 当前阶段、庄家、当前回合、各家骰子、各家手牌张数、自己手牌、各家副露、弃牌堆
    buildReconnectState(seat: number) {
      const core = room.core;
      // 完整重连状态包 — 含 lastDiscardId/wallCursor/claim/selfOptions,
      // 让玩家在任何时候重连都能恢复正常对局
      // 用权威的 lastDiscard 记录, 不再用 discards.flat().at(-1) —— 后者取到的是
      // "座位号最大的那家最后弃的牌", 而非时间上最近的一张。
      const lastDisc = core.lastDiscard;
      const dealerDice = core.dealer >= 0 ? core.diceResults[core.dealer] : undefined;
      const isMyTurn = core.currentTurn === seat && core.phase === PHASE.PLAY && !core.gameOver;
      return {
        phase: core.phase,
        dealer: core.dealer,
        currentTurn: core.currentTurn,
        gameOver: core.gameOver,
        // 圈风/局数/本场 (顶栏指示器恢复)
        ...core.roundMeta(),
        diceResults: { ...core.diceResults },
        diceCursor: core.diceCursor,
        diceOrder: DICE_ORDER,
        // 各家手牌张数 (不暴露具体牌值, 仅用于布局)
        handCounts: core.hands.map((h) => h.length),
        // 自己的暗手牌 (重连后必须看到自己的牌)
        yourHand: core.hands[seat].map((t) => ({ id: t.id, type: t.type, value: t.value })),
        // 各家副露 (公开信息, 全部可见)
        melds: core.melds.map((ms) =>
          ms.map((md) => ({
            kind: md.kind,
            tiles: md.tiles.map((t) => ({ id: t.id, type: t.type, value: t.value })),
            fromSeat: md.fromSeat,
          }))
        ),
        discards: core.discards.map((arr) => arr.map((t) => ({ id: t.id, type: t.type, value: t.value }))),
        // 最后弃牌信息 (客户端高亮箭头用)
        lastDiscardId: lastDisc ? lastDisc.tile.id : null,
        lastDiscardBy: lastDisc ? lastDisc.seat : -1,
        // 牌墙游标 (让客户端知道牌墙消耗到哪了)
        wallCursor: core.dealCursor,
        wallBackCursor: core.backCursor,
        wallTotal: core.deck.length,
        // 骰子信息(让客户端重连时重排 wallTiles, 与服务端 dealCursor 对齐)
        dealerDiceSum: dealerDice ? dealerDice[0] + dealerDice[1] : null,
        dealerDiceMin: dealerDice ? Math.min(dealerDice[0], dealerDice[1]) : null,
        // 认领窗口详情 (让客户端恢复 CLAIM_OFFER 按钮)
        claimOffer:
          core.claim && core.claim.offers[seat]
            ? {
                tile: core.claim.tile,
                fromSeat: core.claim.fromSeat,
                options: core.claim.offers[seat],
                deadline: core.claim.deadline, // 使用 claim 对象存储的原始 deadline, 避免重连时重置
              }
            : null,
        // 自摸选项 (如果当前轮到自己且未在认领窗口, 重新计算)
        selfOptions: isMyTurn && !core.claim ? core.computeSelfOptions(seat) : null,
        // 是否当前轮到自己
        isMyTurn,
        // 碰后必须先出牌 (服务器已在 CLAIM 校验, 此字段用于客户端提示)
        mustDiscardOnly: isMyTurn && core.mustDiscardOnly,
      };
    },

    // 供测试驱动一局: 直接把牌从牌墙发到某家手里 (与 GameCore.drawForSeat 同一实现)
    drawForSeat(seat: number, fromBack = false) {
      return room.core.drawForSeat(seat, fromBack);
    },

    // 导出内部函数供单元测试
    // 一局状态读自 GameCore; 座位信息仍是本模块持有的房间级状态。
    getState() {
      const core = room.core;
      return {
        phase: core.phase,
        seats: seats.map((s) => (s ? { name: s.name, ready: !!s.ws, disconnectedAt: s.disconnectedAt } : null)),
        dealer: core.dealer,
        currentTurn: core.currentTurn,
        handCounts: [...core.handCounts],
        hands: core.hands.map((h) => h.slice()),
        melds: core.melds.map((ms) => ms.slice()),
        gameOver: core.gameOver,
      };
    },

    // C→S 消息入口 (装配方注入 protocol 层实现, Room 只是转发;
    // 这样 connections 层只认识 Room, 不用同时拿 protocol 句柄)
    handleMessage(_ws: WebSocket, _m: Record<string, unknown>) {
      throw new Error('room.handleMessage 未装配 (server.ts 应在启动前绑定)');
    },
  };

  return room;
}

// 重连/刷新共用的座位恢复流程 (校验通过后调用)
export function resumeSeat(
  room: Room,
  ws: WebSocket,
  want: number,
  opts: { clearReconnectTimer: boolean; alwaysSendState: boolean; playerId?: string }
) {
  const seat = room.seats[want]!;
  // 重连携带 playerId 时刷新座位身份: 计分聚合跨改名/换浏览器仍然连续
  if (opts.playerId) seat.playerId = opts.playerId;
  if (opts.clearReconnectTimer && seat.reconnectTimer) {
    clearTimeout(seat.reconnectTimer);
    seat.reconnectTimer = null;
  }
  seat.ws = ws;
  seat.disconnectedAt = null;
  seat.lastPongAt = Date.now();
  ws.mySeat = want;
  ws.myName = seat.name;
  logger.info('game', '玩家重连成功', { seat: want, name: seat.name, phase: room.core.phase });
  room.send(ws, { type: MSG.WELCOME, yourSeat: want, roomSeats: room.roomSeatList(), seatToken: seat.seatToken });
  room.broadcast({ type: MSG.PLAYER_RECONNECTED, seat: want, name: seat.name });
  room.broadcastRoom();
  // 发送当前游戏状态, 客户端可恢复场景无需刷新
  // (gameOver 时也要发, 让客户端恢复推倒的牌 + 再来一局按钮)
  if (opts.alwaysSendState || room.core.phase !== PHASE.WAITING || room.core.gameOver) {
    const reconnectState = room.buildReconnectState(want);
    room.send(ws, { type: MSG.RECONNECT_STATE, ...reconnectState });
    logger.debug('game', '发送重连状态包', {
      seat: want,
      handCount: (reconnectState.yourHand as unknown[]).length,
      gameOver: room.core.gameOver,
    });
    // 胡牌后重连, 补发 winBc 快照让客户端恢复"再来一局"按钮
    if (room.core.gameOver && room.winBc.snapshot) {
      room.send(ws, room.winBc.snapshot);
      logger.info('game', '补发 winBc 快照 (胡牌后重连)', { seat: want });
    }
  }
  // 骰子阶段重连, 如果当前轮到该玩家, 重新发 DICE_TURN
  if (room.core.phase === PHASE.DICE && room.core.diceCursor < DICE_ORDER.length) {
    const curSeat = DICE_ORDER[room.core.diceCursor];
    if (curSeat === want) {
      room.send(ws, { type: MSG.DICE_TURN, seat: want });
    }
  }
}

// 重连窗口期内同名重连 (座位有 disconnectedAt 标记, ws 已断)
export function joinReconnect(
  room: Room,
  ws: WebSocket,
  want: number,
  incomingName: string,
  incomingToken?: string,
  playerId?: string
) {
  const seat = room.seats[want];
  if (!seat) return;
  if (seat.name !== incomingName) {
    // 名字不匹配, 拒绝 (避免抢座)
    room.send(ws, { type: MSG.ERROR, msg: '该座位等待原玩家重连中, 请选其他座位' });
    return;
  }
  if (!seatTokenMatches(seat, incomingToken)) {
    room.send(ws, { type: MSG.ERROR, msg: 'seatToken 缺失或不匹配, 无法重连' });
    logger.warn('security', 'seatToken 校验失败, 拒绝重连', {
      seat: want,
      name: incomingName,
      hasToken: !!incomingToken,
    });
    return;
  }
  // 重连成功, 检查是否需要取消全员断线兜底定时器 (由 timers 层装配的钩子完成)
  resumeSeat(room, ws, want, { clearReconnectTimer: true, alwaysSendState: false, playerId });
  room.onSeatResumed?.(want);
}

// 浏览器刷新重连 (旧 ws 还在, 名字相同)
// 浏览器刷新时旧 ws 断开和新 ws 连接有竞态, 旧 close 可能晚到,
// 否则推倒牌后没点下一局就刷新, 会进"座位已被占用"分支连不上
export function joinRefresh(room: Room, ws: WebSocket, want: number, incomingToken?: string, playerId?: string) {
  const seat = room.seats[want];
  if (!seat) return;
  if (!seatTokenMatches(seat, incomingToken)) {
    room.send(ws, { type: MSG.ERROR, msg: 'seatToken 缺失或不匹配, 无法重连' });
    logger.warn('security', 'seatToken 校验失败 (refresh), 拒绝重连', { seat: want, hasToken: !!incomingToken });
    return;
  }
  const oldWs = seat.ws;
  // 先移除旧 ws 的 message 监听器, 阻止后续消息处理 (避免竞态)
  // 保留 close 监听器, 让 oldWs.close() 触发 close 处理器清理计数器
  // (close 处理器内的 seats[seat].ws === ws 检查会跳过 seat 清理, 因 seat.ws 已被新 ws 替换)
  if (oldWs) {
    try {
      oldWs.removeAllListeners('message');
      oldWs.close();
    } catch {
      /* 已关闭 */
    }
  }
  resumeSeat(room, ws, want, { clearReconnectTimer: false, alwaysSendState: true, playerId });
  room.onSeatResumed?.(want);
}

// 正常占座 (座位空闲)
export function joinNew(room: Room, ws: WebSocket, want: number, incomingName: string, playerId?: string) {
  const core = room.core;
  if (room.seats[want] && room.seats[want].ws && room.seats[want].ws !== ws) {
    room.send(ws, { type: MSG.SEAT_FULL, seat: want });
    return;
  }
  // 生成 seatToken (仅首次入座时生成, 重连沿用原 token)
  const newSeatToken = generateSeatToken();
  // 游戏进行中, 座位不应为空 (清座只在 WAITING 阶段或全员断线兜底后发生,
  // 超时后 phase 会被重置为 WAITING). 若此处真的进入该分支, 视为状态异常, 拒绝入座.
  if (core.phase !== PHASE.WAITING && !room.seats[want]) {
    room.send(ws, { type: MSG.ERROR, msg: '游戏已开始, 不可加入' });
    logger.warn('game', '游戏进行中检测到空座, 拒绝入座 (状态异常)', {
      seat: want,
      name: incomingName,
      phase: core.phase,
    });
    return;
  }
  ws.mySeat = want;
  ws.myName = incomingName;
  // 新占座时若该玩家 (稳定 playerId 优先, 旧客户端退回按名) 有上一次会话的
  // 累计计分/连庄计数, 恢复之
  const prevStats = loadStats(playerId, incomingName);
  room.seats[want] = {
    ws,
    name: incomingName,
    playerId: playerId ?? '',
    lastPongAt: Date.now(),
    disconnectedAt: null,
    reconnectTimer: null,
    seatToken: newSeatToken,
    tokenIssuedAt: Date.now(),
    score: prevStats ? prevStats.score : 0,
    consecutiveDealerWins: prevStats ? prevStats.consecutiveDealerWins : 0,
  };
  logger.info('game', '玩家入座', { seat: want, name: incomingName });
  room.send(ws, { type: MSG.WELCOME, yourSeat: want, roomSeats: room.roomSeatList(), seatToken: newSeatToken });
  room.broadcastRoom();
  // 4人满 -> 进入骰子阶段
  if (room.seats.every((s) => s && s.ws) && core.phase === PHASE.WAITING) {
    room.resetRoundState(true); // 新会话: 圈/局计数归零
    logger.info('game', '4 人到齐, 进入骰子阶段');
    tick(() => core.startDicePhase(), 500);
  }
}

/** JOIN 消息的总入口: 按座位状态分发到三个分支 */
export function handleJoin(room: Room, ws: WebSocket, m: Record<string, unknown>) {
  // 必须指定座位 (由游戏页传入), 不再自动分配
  if ((ws.mySeat ?? -1) >= 0) return;
  const want = m.seat as number;
  if (want == null || want < 0 || want > 3) {
    room.send(ws, { type: MSG.ERROR, msg: '请选择座位' });
    return;
  }
  const incomingName = sanitizeText(m.name, 12) || '玩家' + want;
  const incomingToken = m.seatToken as string | undefined;
  // 稳定玩家身份 (客户端 localStorage 持久 UUID): 计分聚合 key。
  // 旧客户端/脚本不带此字段, undefined 时服务端退回按名聚合。
  const incomingPlayerId = typeof m.playerId === 'string' && m.playerId ? sanitizeText(m.playerId, 64) : undefined;

  // 分支1: 重连窗口期内同名重连 (座位有 disconnectedAt 标记)
  if (room.seats[want] && !room.seats[want].ws && room.seats[want].disconnectedAt) {
    return joinReconnect(room, ws, want, incomingName, incomingToken, incomingPlayerId);
  }
  // 分支2: 浏览器刷新重连 (旧 ws 还在, 名字相同)
  if (room.seats[want] && room.seats[want].ws && room.seats[want].name === incomingName) {
    return joinRefresh(room, ws, want, incomingToken, incomingPlayerId);
  }
  // 分支3: 正常占座
  return joinNew(room, ws, want, incomingName, incomingPlayerId);
}

// 运行时扩展钩子 (server.ts 装配): 玩家重连成功后取消全员断线兜底定时器
declare module './room.ts' {
  interface Room {
    onSeatResumed?(seat: number): void;
  }
}

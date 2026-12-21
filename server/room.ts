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
import { tick, TIMING } from './scheduler.ts';
import { logger } from './logger.ts';
import { saveStats, loadStats } from './stats.ts';
import { sanitizeText, generateSeatToken, safeEqual } from './security.ts';
import { seatTokenMatches } from './seat-auth.ts';
import type { Seat, Tile } from './types.ts';

export interface RoomSeatInfo {
  seat: number;
  name: string | null;
  /** 该座位是否有存活 WebSocket 连接 (区别于"已点再来一局") */
  connected: boolean;
  disconnected: boolean;
  score: number;
}

export interface Room {
  /** 房间码 ('' = 默认房间; 多房间模式下非空, 见 server/room-registry.ts) */
  code: string;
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

export function createRoom(code = ''): Room {
  const seats: (Seat | null)[] = [null, null, null, null];
  const restartReady = new Set<number>();
  const winBc: { snapshot: object | null } = { snapshot: null };

  const room: Room = {
    code,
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
        // 字段语义 = "该座位是否有存活连接" (与 RESTART_PROGRESS.ready 的
        // "已点再来一局"是两回事, 故更名以免同词异义)
        connected: !!(s && s.ws),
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

    // 完整重连状态包 (重连/顶替/SYNC 共用)。
    // 状态全在 GameCore: 委托核心层实现, 与单机引擎 (MSG.SYNC) 共用同一份,
    // 不再在 room 层维护第二份字段拼装。
    buildReconnectState(seat: number) {
      return room.core.buildReconnectState(seat);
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
  // S-05: 座位已绑定 playerId 时, 重连携带的身份必须一致; 身份不符拒绝,
  // 防止用他人 playerId 接回座位冒名累计计分。
  if (seat.playerId && playerId && !safeEqual(seat.playerId, playerId)) {
    room.send(ws, { type: MSG.ERROR, msg: '身份不匹配, 无法重连' });
    logger.warn('security', 'playerId 与座位绑定不一致, 拒绝重连', { seat: want });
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
  // S-05: 同 joinReconnect —— 座位绑定的 playerId 与刷新连接携带身份必须一致。
  if (seat.playerId && playerId && !safeEqual(seat.playerId, playerId)) {
    room.send(ws, { type: MSG.ERROR, msg: '身份不匹配, 无法重连' });
    logger.warn('security', 'playerId 与座位绑定不一致, 拒绝刷新重连', { seat: want });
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

// 查找已绑定该 playerId 的在位座位 (S-05: 同一稳定身份不得在本房间占两个座位)
function findSeatByPlayerId(room: Room, playerId: string): number {
  for (let i = 0; i < 4; i++) {
    const s = room.seats[i];
    if (s && s.playerId && s.playerId === playerId) return i;
  }
  return -1;
}

// 正常占座 (座位空闲)
export function joinNew(room: Room, ws: WebSocket, want: number, incomingName: string, playerId?: string) {
  const core = room.core;
  if (room.seats[want] && room.seats[want].ws && room.seats[want].ws !== ws) {
    room.send(ws, { type: MSG.SEAT_FULL, seat: want });
    return;
  }
  // S-05: playerId 服务端绑定 —— 同一稳定身份已在本房间另一在位座位入座时拒绝,
  // 防止冒名复用他人累计计分/连庄台账。旧客户端不带 playerId 时退回按名聚合, 行为不变。
  if (playerId) {
    const bound = findSeatByPlayerId(room, playerId);
    if (bound >= 0 && bound !== want) {
      room.send(ws, { type: MSG.ERROR, msg: '该玩家已在本房间其他座位入座' });
      logger.warn('security', 'playerId 重复占座被拒绝', { seat: want, bound });
      return;
    }
  }
  // 生成 seatToken (仅首次入座时生成, 重连沿用原 token)
  const newSeatToken = generateSeatToken();
  // 游戏进行中补位: 断线超过 disconnectSeatTimeout 后座位被清空, 但该家手牌仍在
  // core.hands[want] 里。此时允许新玩家直接入座接手这手牌 —— 否则清座后的空位
  // 在本局剩余时间内永远不可补, 另外三家只能 3 人打完, 那手牌成为死牌。
  // 接手者拿到完整 RECONNECT_STATE, 与断线重连走同一套恢复路径。
  const midGameTakeover = core.phase !== PHASE.WAITING && !room.seats[want];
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
  logger.info('game', midGameTakeover ? '玩家补位入座 (对局进行中)' : '玩家入座', {
    seat: want,
    name: incomingName,
    phase: core.phase,
  });
  room.send(ws, { type: MSG.WELCOME, yourSeat: want, roomSeats: room.roomSeatList(), seatToken: newSeatToken });
  if (midGameTakeover) {
    // 广播该座位重新有主 (客户端据此清掉"断线"标记), 并下发完整状态包
    room.broadcast({ type: MSG.PLAYER_RECONNECTED, seat: want, name: incomingName });
    room.send(ws, { type: MSG.RECONNECT_STATE, ...room.buildReconnectState(want) });
  }
  room.broadcastRoom();
  // 4人满 -> 进入骰子阶段
  if (room.seats.every((s) => s && s.ws) && core.phase === PHASE.WAITING) {
    room.resetRoundState(true); // 新会话: 圈/局计数归零
    logger.info('game', '4 人到齐, 进入骰子阶段');
    tick(() => core.startDicePhase(), 500);
  }
}

/** JOIN 消息的总入口: 按座位状态分发到四个分支 */
export function handleJoin(room: Room, ws: WebSocket, m: Record<string, unknown>) {
  // 必须指定座位 (由游戏页传入), 不再自动分配
  if ((ws.mySeat ?? -1) >= 0) return;
  const want = m.seat as number;
  // NaN/字符串形式的 seat 会穿透范围校验 (NaN 与任何数比较均为 false),
  // 落进 seats[NaN] 数组幻影属性。Number.isInteger 一次性堵死所有非整型。
  if (!Number.isInteger(want) || (want as number) < 0 || (want as number) > 3) {
    room.send(ws, { type: MSG.ERROR, msg: '请选择座位' });
    return;
  }
  const incomingName = sanitizeText(m.name, 12) || '玩家' + want;
  const incomingToken = m.seatToken as string | undefined;
  // 稳定玩家身份 (客户端 localStorage 持久 UUID): 计分聚合 key。
  // 旧客户端/脚本不带此字段, undefined 时服务端退回按名聚合。
  const incomingPlayerId = typeof m.playerId === 'string' && m.playerId ? sanitizeText(m.playerId, 64) : undefined;

  // 分支1: 重连窗口期内同名重连 (座位有 disconnectedAt 标记)
  if (room.seats[want] && !room.seats[want]!.ws && room.seats[want]!.disconnectedAt) {
    // 分支1b: 异名顶替 —— 原玩家断线超过重连窗口后, 允许其他玩家接管座位。
    // 防幽灵座位锁死: 不设清座/顶替路径时, 断线且丢失 seatToken 的玩家会永久
    // 占座, 3 名在线玩家永远凑不齐 4 人重开, 房间废到进程重启。
    if (room.seats[want]!.name !== incomingName) {
      const absentMs = Date.now() - room.seats[want]!.disconnectedAt!;
      if (absentMs >= TIMING.reconnect) {
        return takeOverSeat(room, ws, want, incomingName, incomingPlayerId);
      }
      room.send(ws, {
        type: MSG.ERROR,
        msg: `该座位原玩家断线, ${Math.ceil((TIMING.reconnect - absentMs) / 1000)} 秒后可顶替, 请稍候或选其他座位`,
      });
      return;
    }
    return joinReconnect(room, ws, want, incomingName, incomingToken, incomingPlayerId);
  }
  // 分支2: 浏览器刷新重连 (旧 ws 还在, 名字相同)
  if (room.seats[want] && room.seats[want]!.ws && room.seats[want]!.name === incomingName) {
    return joinRefresh(room, ws, want, incomingToken, incomingPlayerId);
  }
  // 分支3: 正常占座
  return joinNew(room, ws, want, incomingName, incomingPlayerId);
}

/**
 * 顶替断线座位: 新玩家接管原玩家的座位并下发完整
 * RECONNECT_STATE, 原座位累计计分与连庄计数保留 (对局连续性优先)。
 * 前置条件: 座位已断线 (无 ws) 且原玩家缺席 >= TIMING.reconnect。
 * seatToken 轮换后, 原玩家无法用旧 token 重回 —— 若要回来, 走同一顶替路径。
 */
export function takeOverSeat(room: Room, ws: WebSocket, want: number, incomingName: string, playerId?: string) {
  const seat = room.seats[want]!;
  const prevName = seat.name;
  // S-05: 顶替者身份不得与本房间另一在位座位重复 (同 joinNew 口径)。
  if (playerId) {
    const bound = findSeatByPlayerId(room, playerId);
    if (bound >= 0 && bound !== want) {
      room.send(ws, { type: MSG.ERROR, msg: '该玩家已在本房间其他座位入座' });
      logger.warn('security', 'playerId 重复占座被拒绝 (顶替)', { seat: want, bound });
      return;
    }
  }
  // 原玩家计分落盘 (按其 playerId 聚合), 之后座位交给顶替者
  saveStats(seat.playerId, prevName, seat.score, seat.consecutiveDealerWins);
  // 顶替者不是原玩家: 座位上的分数/连庄计数必须换回顶替者自己的历史台账。
  // 保留原玩家的分数会让顶替者白得一笔累计分, 原玩家下次回来反而从 0 开始;
  // 落盘时这份"混合分"还会记到新 playerId 名下, 计分台账从此失真。
  const prev = loadStats(playerId, incomingName);
  seat.score = prev ? prev.score : 0;
  seat.consecutiveDealerWins = prev ? prev.consecutiveDealerWins : 0;
  if (seat.reconnectTimer) {
    clearTimeout(seat.reconnectTimer);
    seat.reconnectTimer = null;
  }
  seat.ws = ws;
  seat.name = incomingName;
  seat.playerId = playerId ?? '';
  seat.seatToken = generateSeatToken();
  seat.tokenIssuedAt = Date.now();
  seat.disconnectedAt = null;
  seat.lastPongAt = Date.now();
  ws.mySeat = want;
  ws.myName = incomingName;
  logger.info('game', '断线座位被顶替', {
    seat: want,
    from: prevName,
    to: incomingName,
    phase: room.core.phase,
    score: seat.score,
  });
  room.send(ws, { type: MSG.WELCOME, yourSeat: want, roomSeats: room.roomSeatList(), seatToken: seat.seatToken });
  room.broadcast({ type: MSG.PLAYER_RECONNECTED, seat: want, name: incomingName });
  room.broadcastRoom();
  // 游戏进行中 (或已结算) 下发完整状态包, 新玩家即刻接管局面
  if (room.core.phase !== PHASE.WAITING || room.core.gameOver) {
    const st = room.buildReconnectState(want);
    room.send(ws, { type: MSG.RECONNECT_STATE, ...st });
    if (room.core.gameOver && room.winBc.snapshot) {
      room.send(ws, room.winBc.snapshot);
    }
  }
  // 与 joinReconnect/joinRefresh 对齐: 顶替成功也视作"有玩家恢复在线",
  // 取消可能挂着的全员断线兜底定时器
  room.onSeatResumed?.(want);
}

// 运行时扩展钩子 (server.ts 装配): 玩家重连成功后取消全员断线兜底定时器
declare module './room.ts' {
  interface Room {
    onSeatResumed?(seat: number): void;
  }
}

// ============================================================
// test/fix-platform-connections.test.ts — PERF-04 server/connections.ts 生命周期回归
// ------------------------------------------------------------
// 真实 ws 客户端 + 本机临时 HTTP/WebSocket 服务端 (隔离端口) + 轻量假 Room:
//   - 连接准入: 总连接上限 / per-IP 上限 / Origin 拒绝 / ?room= 规范化绑定
//   - 消息路径: 速率限制 (per-connection 与 per-IP 聚合) / 非法 JSON / 缺 type / 处理异常
//   - 关闭清理: 计数回落、座位置 ws=null、广播断线、restartReady 清理、重连窗口后清座
//   - 全员断线兜底: 超时重置/清座/广播；玩家重连取消定时器
//   - 心跳: 已入座 pong 刷新 / 超时 terminate；pre-JOIN 连接 ping/pong 与超时 terminate
//   - 空房间清扫: 只回收非默认、无座位且无绑定客户端的房间
// NODE_ENV=test 时 scheduler.tick 会把 30s/5min 兜底压缩为 500ms, 真实等待定时器回调。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket from 'ws';

process.env.LOG_LEVEL = 'error';
process.env.NODE_ENV = 'test';
const { setupConnections } = await import('../server/connections.ts');
const { TIMING } = await import('../server/scheduler.ts');
const { PHASE, MSG } = await import('../public/proto/protocol.mjs');

interface FakeSeat {
  name: string;
  ws: any;
  score: number;
  consecutiveDealerWins: number;
  lastPongAt: number;
  disconnectedAt: number;
  reconnectTimer: any;
  playerId: string;
  seatToken: string;
}

function makeSeat(name: string, ws: any = null): FakeSeat {
  return {
    name,
    ws,
    score: 0,
    consecutiveDealerWins: 0,
    lastPongAt: 0,
    disconnectedAt: 0,
    reconnectTimer: null,
    playerId: `uid-${name}`,
    seatToken: `tok-${name}`,
  };
}

function makeRoom(code: string) {
  const room: any = {
    code,
    seats: [null, null, null, null] as Array<FakeSeat | null>,
    restartReady: new Set<number>(),
    broadcasts: [] as any[],
    broadcastRooms: 0,
    messages: [] as Array<{ ws: any; m: any }>,
    resetCalls: 0,
    throwOnType: '',
    core: {
      phase: PHASE.WAITING,
      gameOver: false,
      resetRoundState: () => {
        room.resetCalls++;
        room.core.phase = PHASE.WAITING;
      },
    },
    send(ws: any, msg: any) {
      ws.sent = ws.sent || [];
      ws.sent.push(msg);
      // 模拟真实 Room.send: 同时经 WebSocket 发给客户端 (错误/首包/广播路径都会被测试观测)
      try {
        if (typeof ws.send === 'function') ws.send(JSON.stringify(msg));
      } catch {
        /* 已关闭连接 */
      }
    },
    broadcast(msg: any) {
      room.broadcasts.push(msg);
    },
    broadcastRoom() {
      room.broadcastRooms++;
    },
    roomSeatList() {
      return room.seats.map((s: FakeSeat | null) => (s ? { name: s.name } : null));
    },
    handleMessage(ws: any, m: any) {
      room.messages.push({ ws, m });
      if (room.throwOnType && m.type === room.throwOnType) throw new Error('handler boom');
    },
  };
  return room;
}

interface Harness {
  rooms: Map<string, ReturnType<typeof makeRoom>>;
  defaultRoom: ReturnType<typeof makeRoom>;
  created: string[];
  removed: string[];
  connections: ReturnType<typeof setupConnections>;
  httpServer: http.Server;
  port: number;
  close(): Promise<void>;
}

async function createHarness(opts: { maxConnections?: string } = {}): Promise<Harness> {
  const prevMax = process.env.MAX_CONNECTIONS;
  if (opts.maxConnections !== undefined) process.env.MAX_CONNECTIONS = opts.maxConnections;
  const rooms = new Map<string, ReturnType<typeof makeRoom>>();
  const defaultRoom = makeRoom('');
  rooms.set('', defaultRoom);
  const created: string[] = [];
  const removed: string[] = [];
  const deps = {
    getOrCreateRoom(code: string) {
      let r = rooms.get(code);
      if (!r) {
        r = makeRoom(code);
        rooms.set(code, r);
        created.push(code);
      }
      return r as never;
    },
    allRooms() {
      return [...rooms.values()] as never[];
    },
    removeRoom(code: string) {
      removed.push(code);
      rooms.delete(code);
    },
  };
  const httpServer = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  let connections: ReturnType<typeof setupConnections>;
  try {
    connections = setupConnections(httpServer, deps);
  } finally {
    if (prevMax === undefined) delete process.env.MAX_CONNECTIONS;
    else process.env.MAX_CONNECTIONS = prevMax;
  }
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = (httpServer.address() as { port: number }).port;
  const close = async () => {
    for (const ws of connections.wss.clients) {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    }
    connections.wss.close();
    httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  };
  return { rooms, defaultRoom, created, removed, connections, httpServer, port, close };
}

interface Client {
  ws: WebSocket;
  messages: any[];
  opened: Promise<void>;
  closed: Promise<{ code: number; reason: string }>;
  errors: Error[];
  close(): void;
}

function connectClient(port: number, path = '/', options: WebSocket.ClientOptions = {}): Client {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, options);
  const messages: any[] = [];
  const errors: Error[] = [];
  ws.on('message', (d) => {
    try {
      messages.push(JSON.parse(String(d)));
    } catch {
      messages.push(String(d));
    }
  });
  ws.on('error', (e) => errors.push(e as Error));
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.once('close', (code, reason) => resolve({ code, reason: String(reason) }));
  });
  const opened = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  opened.catch(() => {});
  return { ws, messages, opened, closed, errors, close: () => ws.close() };
}

function latestServerWs(h: Harness): any {
  const list = Array.from(h.connections.wss.clients);
  return list[list.length - 1];
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 轮询等待条件成立 (避免并行跑全量测试时固定 sleep 被调度抖动击穿) */
async function waitUntil(fn: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await sleep(10);
  }
  throw new Error(`waitUntil 超时: ${label}`);
}

async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<T>((_, reject) => {
        t = setTimeout(() => reject(new Error(`timeout: ${label}`)), ms);
      }),
    ]);
  } finally {
    if (t) clearTimeout(t);
  }
}

test('fix-platform/connections: 默认房间绑定、ROOM_STATE 首包、合法消息转发与关闭计数回落', async () => {
  const h = await createHarness();
  const c = connectClient(h.port);
  try {
    await withTimeout(c.opened, 5000, 'open');
    await waitUntil(() => c.messages.some((m) => m.type === MSG.ROOM_STATE), 'ROOM_STATE 首包');
    assert.equal(h.connections.totalConnections(), 1);
    c.ws.send(JSON.stringify({ type: 'UNIT_HELLO', v: 1 }));
    await waitUntil(() => h.defaultRoom.messages.length === 1, '合法消息转发');
    assert.equal(h.defaultRoom.messages[0].m.type, 'UNIT_HELLO');
    c.close();
    await withTimeout(c.closed, 5000, 'close');
    await waitUntil(() => h.connections.totalConnections() === 0, '关闭后连接计数回落');
  } finally {
    await h.close();
  }
});

test('fix-platform/connections: ?room= 房间码规范化绑定 + 非法/缺 type/处理异常消息路径', async () => {
  const h = await createHarness();
  const c = connectClient(h.port, '/?room=ab12');
  try {
    await withTimeout(c.opened, 5000, 'open');
    await waitUntil(() => h.created.includes('AB12'), '房间懒创建');
    assert.deepEqual(h.created, ['AB12'], '房间码应规范化后懒创建');
    const room = h.rooms.get('AB12')!;
    const sws = latestServerWs(h);
    assert.equal(sws.room, room, '连接应绑定到规范化的房间');
    // 非法 JSON
    c.ws.send('not-json{{{{');
    await waitUntil(() => (sws.sent || []).some((m: any) => m.msg === '非法 JSON 消息'), '非法 JSON ERROR');
    // 缺 type (null / 非字符串 type)
    c.ws.send(JSON.stringify(null));
    c.ws.send(JSON.stringify({ type: 123 }));
    await waitUntil(
      () => (sws.sent || []).filter((m: any) => m.msg === '消息缺少 type 字段').length === 2,
      '缺 type ERROR x2'
    );
    // 处理函数抛异常: 回 ERROR 且连接不中断
    room.throwOnType = 'THROW_ME';
    c.ws.send(JSON.stringify({ type: 'THROW_ME' }));
    await waitUntil(() => (sws.sent || []).some((m: any) => m.msg === '服务器内部错误'), '处理异常 ERROR');
    room.throwOnType = '';
    c.ws.send(JSON.stringify({ type: 'AFTER_THROW' }));
    await waitUntil(
      () => room.messages[room.messages.length - 1]?.m.type === 'AFTER_THROW',
      '异常后连接仍可继续处理消息'
    );
    assert.equal(c.ws.readyState, WebSocket.OPEN, '单条消息异常不得断开连接');
  } finally {
    await h.close();
  }
});

test('fix-platform/connections: 总连接上限 / Origin 拒绝 / per-IP 20 上限', async () => {
  // Origin 拒绝
  const h1 = await createHarness();
  try {
    const bad = connectClient(h1.port, '/', { headers: { Origin: 'http://evil.example' } });
    const info = await withTimeout(bad.closed, 5000, 'origin-reject-close');
    assert.equal(info.code, 1008);
    assert.equal(info.reason, 'origin not allowed');
    assert.equal(h1.connections.totalConnections(), 0, '被拒绝的连接不计入总数');
  } finally {
    await h1.close();
  }

  // 总连接上限: MAX_CONNECTIONS=1
  const h2 = await createHarness({ maxConnections: '1' });
  try {
    const first = connectClient(h2.port);
    await withTimeout(first.opened, 5000, 'first open');
    await sleep(30);
    const second = connectClient(h2.port);
    const info = await withTimeout(second.closed, 5000, 'max-conn-close');
    assert.equal(info.code, 1013);
    assert.equal(info.reason, 'server busy');
    assert.equal(h2.connections.totalConnections(), 1, '超限连接不得增加计数');
    first.close();
    await withTimeout(first.closed, 5000, 'first close');
  } finally {
    await h2.close();
  }

  // per-IP 上限 20 (默认 MAX_CONNECTIONS=100 足够)
  const h3 = await createHarness({ maxConnections: '100' });
  try {
    const clients: Client[] = [];
    for (let i = 0; i < 20; i++) {
      const c = connectClient(h3.port);
      await withTimeout(c.opened, 5000, `open#${i}`);
      clients.push(c);
    }
    await waitUntil(() => h3.connections.totalConnections() === 20, '20 条连接计数');
    const over = connectClient(h3.port);
    const info = await withTimeout(over.closed, 5000, 'per-ip-close');
    assert.equal(info.code, 1013);
    assert.equal(info.reason, 'too many connections from this IP');
    for (const c of clients) c.close();
    await Promise.all(clients.map((c) => withTimeout(c.closed, 8000, 'close-all')));
    await waitUntil(() => h3.connections.totalConnections() === 0, '全部关闭后连接计数归零');
  } finally {
    await h3.close();
  }
});

test('fix-platform/connections: 速率限制 (per-connection 与 per-IP 聚合) 发送 ERROR 并 1008 断开', async () => {
  const h = await createHarness();
  try {
    const c1 = connectClient(h.port);
    await withTimeout(c1.opened, 5000, 'open1');
    const c2 = connectClient(h.port);
    await withTimeout(c2.opened, 5000, 'open2');
    await waitUntil(() => h.connections.wss.clients.size === 2, '两个服务端 socket');
    const serverSockets = Array.from(h.connections.wss.clients) as any[];
    const sws1 = serverSockets[0];
    const sws2 = serverSockets[1];
    assert.ok(sws1 && sws2, '发送前应能定位两条服务端 socket');
    // 连接 1 打满 20 条消息额度 (同 IP 聚合限额也打满)
    for (let i = 0; i < 20; i++) c1.ws.send(JSON.stringify({ type: 'FLOOD', i }));
    await waitUntil(() => h.defaultRoom.messages.length === 20, '前 20 条全部转发', 8000);
    assert.equal(h.connections.totalConnections(), 2);
    // 同一 1s 窗口内: 连接 2 自身额度未用但 per-IP 聚合已满 → 限流；连接 1 第 21 条触发自身额度
    c2.ws.send(JSON.stringify({ type: 'ONE_MORE' }));
    c1.ws.send(JSON.stringify({ type: 'OVER_SELF' }));
    const [info2, info1] = await Promise.all([
      withTimeout(c2.closed, 5000, 'c2-rate-close'),
      withTimeout(c1.closed, 5000, 'c1-rate-close'),
    ]);
    assert.equal(info2.code, 1008);
    assert.equal(info2.reason, 'rate limit exceeded');
    assert.equal(info1.code, 1008);
    assert.equal(info1.reason, 'rate limit exceeded');
    assert.ok(
      (sws2.sent || []).some((m: any) => m.msg === '消息发送过快'),
      '连接 2 应收到 ERROR 消息发送过快'
    );
    assert.ok(
      (sws1.sent || []).some((m: any) => m.msg === '消息发送过快'),
      '连接 1 应收到 ERROR 消息发送过快'
    );
    await waitUntil(() => h.connections.totalConnections() === 0, '限流断开后清理计数');
  } finally {
    await h.close();
  }
});

test('fix-platform/connections: 关闭清理 — 座位置 ws=null、广播断线与重连期限、restartReady 清理、500ms 后清座', async () => {
  const h = await createHarness();
  const c = connectClient(h.port);
  try {
    await withTimeout(c.opened, 5000, 'open');
    await waitUntil(() => h.connections.wss.clients.size === 1, 'server socket registered');
    const sws = latestServerWs(h);
    sws.mySeat = 0;
    sws.myName = 'LobbyA';
    const seat = makeSeat('LobbyA', sws);
    h.defaultRoom.seats[0] = seat;
    h.defaultRoom.restartReady.add(0);
    c.close();
    await withTimeout(c.closed, 5000, 'close');
    await waitUntil(() => h.connections.totalConnections() === 0 && seat.ws === null, '断线清理计数与 ws');
    assert.equal(h.connections.totalConnections(), 0);
    assert.equal(seat.ws, null, '断线后座位 ws 应置空');
    assert.ok(seat.disconnectedAt > 0);
    assert.equal(h.defaultRoom.restartReady.has(0), false, '断线应清理 restartReady');
    let disc: any;
    await waitUntil(() => {
      disc = h.defaultRoom.broadcasts.find((m: any) => m.type === MSG.PLAYER_DISCONNECTED);
      return !!disc;
    }, '广播 PLAYER_DISCONNECTED');
    assert.ok(disc, '应广播 PLAYER_DISCONNECTED');
    assert.equal(disc.seat, 0);
    assert.equal(disc.name, 'LobbyA');
    assert.equal(disc.reconnectDeadline, seat.disconnectedAt + TIMING.reconnect);
    assert.ok(h.defaultRoom.broadcastRooms >= 1);
    // NODE_ENV=test 下 tick 将重连窗口(30s)压成 500ms: 等真实回调清座
    await waitUntil(() => h.defaultRoom.seats[0] === null, '重连窗口超时清座', 8000);
    assert.equal(h.defaultRoom.seats[0], null, '重连窗口超时应清座');
    const left: any = h.defaultRoom.broadcasts.find((m: any) => m.type === MSG.PLAYER_LEFT);
    assert.ok(left, '清座应广播 PLAYER_LEFT');
    assert.equal(left.seat, 0);
    assert.equal(left.name, 'LobbyA');
  } finally {
    await h.close();
  }
});

test('fix-platform/connections: 游戏中断线使用 5min 兜底窗口；清空后进入全员断线待重置', async () => {
  const h = await createHarness();
  const room = makeRoom('PLAYR');
  h.rooms.set('PLAYR', room);
  const c = connectClient(h.port, '/?room=PLAYR');
  try {
    await withTimeout(c.opened, 5000, 'open');
    await waitUntil(() => h.connections.wss.clients.size === 1, 'server socket registered');
    const sws = latestServerWs(h);
    sws.mySeat = 1;
    sws.myName = 'InGame';
    const seat = makeSeat('InGame', sws);
    room.seats[1] = seat;
    room.core.phase = PHASE.PLAY;
    c.close();
    await withTimeout(c.closed, 5000, 'close');
    await waitUntil(() => seat.ws === null, '游戏中断线座位 ws=null');
    assert.equal(seat.ws, null);
    let disc: any;
    await waitUntil(() => {
      disc = room.broadcasts.find((m: any) => m.type === MSG.PLAYER_DISCONNECTED);
      return !!disc;
    }, '广播 PLAYER_DISCONNECTED');
    assert.ok(disc);
    assert.equal(
      disc.reconnectDeadline,
      seat.disconnectedAt + TIMING.disconnectSeatTimeout,
      '游戏中断线兜底应为 disconnectSeatTimeout'
    );
    await waitUntil(() => room.seats[1] === null, '兜底超时清座', 8000);
    assert.equal(room.seats[1], null, '兜底超时应清座');
    // 清座时最后座位消失会把非 WAITING 阶段回落为 WAITING (connections.ts 清座后状态归一)
    assert.equal(room.core.phase, PHASE.WAITING, '清座后无座位房间应回落 WAITING');
    assert.equal(room.resetCalls, 0, '仅清座不应调用 resetRoundState (无剩余座位可重置)');
  } finally {
    await h.close();
  }
});

test('fix-platform/connections: 全员断线兜底 — 超时清座/重置状态/广播；玩家重连取消兜底定时器', async () => {
  const h = await createHarness();
  try {
    // 1) 触发兜底: GAME1 phase PLAY, 两个断线座位, 无任何连接
    const room1 = makeRoom('GAME1');
    h.rooms.set('GAME1', room1);
    room1.core.phase = PHASE.PLAY;
    const seatA = makeSeat('A', null);
    seatA.reconnectTimer = setTimeout(() => {}, 5000);
    const seatB = makeSeat('B', null);
    room1.seats[0] = seatA;
    room1.seats[1] = seatB;
    h.connections.checkAllDisconnected(room1 as never);
    // 再次调用不应重复建定时器
    h.connections.checkAllDisconnected(room1 as never);
    await waitUntil(
      () => room1.resetCalls === 1 && room1.seats[0] === null && room1.seats[1] === null,
      '全员断线兜底回调',
      8000
    );
    assert.equal(room1.seats[0], null);
    assert.equal(room1.seats[1], null);
    assert.equal(room1.resetCalls, 1, '超时应调用 resetRoundState(true) 一次');
    assert.ok(room1.broadcasts.some((m: any) => m.type === MSG.ROOM_STATE));
    assert.ok(room1.broadcasts.some((m: any) => m.type === MSG.PHASE && m.phase === PHASE.WAITING));
    assert.equal(room1.core.phase, PHASE.WAITING);

    // 2) 玩家重连(座位 ws 恢复) → 取消已有兜底定时器
    const room2 = makeRoom('GAME2');
    h.rooms.set('GAME2', room2);
    room2.core.phase = PHASE.DICE;
    const seatC = makeSeat('C', null);
    room2.seats[2] = seatC;
    h.connections.checkAllDisconnected(room2 as never); // 启动定时器
    seatC.ws = { readyState: 1 } as never; // 模拟玩家重连
    h.connections.checkAllDisconnected(room2 as never); // 应 clearTimeout 并删除
    await sleep(700);
    assert.ok(room2.seats[2], '重连后不得被兜底清座');
    assert.equal(room2.resetCalls, 0, '重连后不得重置状态');
    assert.equal(room2.broadcasts.length, 0);

    // 3) 非全员断线 / WAITING / 空房: 不注册兜底
    const room3 = makeRoom('GAME3');
    h.rooms.set('GAME3', room3);
    room3.seats[0] = makeSeat('D', { readyState: 1 } as never);
    h.connections.checkAllDisconnected(room3 as never);
    room3.seats[0]!.ws = null;
    room3.core.phase = PHASE.WAITING;
    h.connections.checkAllDisconnected(room3 as never);
    const room4 = makeRoom('GAME4');
    h.rooms.set('GAME4', room4);
    room4.core.phase = PHASE.DEAL;
    h.connections.checkAllDisconnected(room4 as never);
    await sleep(700);
    assert.ok(room3.seats[0]);
    assert.equal(room3.resetCalls, 0);
    assert.equal(room4.resetCalls, 0);
  } finally {
    await h.close();
  }
});

test('fix-platform/connections: 心跳 — 已入座 pong 刷新/超时 terminate；pre-JOIN ping/pong 与超时；空房间清扫', async () => {
  const h = await createHarness();
  const realSetInterval = globalThis.setInterval;
  try {
    const room = h.defaultRoom;
    // 已入座正常连接: 应收到 ping 并 pong 刷新 lastPongAt
    const c1 = connectClient(h.port);
    await withTimeout(c1.opened, 5000, 'open1');
    await waitUntil(() => h.connections.wss.clients.size >= 1, 'c1 accepted');
    const sws1 = latestServerWs(h);
    sws1.mySeat = 0;
    const seat1 = makeSeat('PingMe', sws1);
    room.seats[0] = seat1;
    assert.equal(seat1.lastPongAt, 0);

    // pre-JOIN 正常连接: _lastPongAt 刷新
    const c2 = connectClient(h.port);
    await withTimeout(c2.opened, 5000, 'open2');
    await waitUntil(() => h.connections.wss.clients.size >= 2, 'c2 accepted');
    const sws2 = Array.from(h.connections.wss.clients).find((ws) => ws !== sws1) as any;
    assert.ok(sws2);
    assert.equal(sws2.mySeat, -1);

    // 已入座超时连接 (lastPongAt 很旧): 应 terminate
    const c3 = connectClient(h.port);
    await withTimeout(c3.opened, 5000, 'open3');
    await waitUntil(() => h.connections.wss.clients.size >= 3, 'c3 accepted');
    const sws3 = Array.from(h.connections.wss.clients).find((ws) => ws !== sws1 && ws !== sws2) as any;
    sws3.mySeat = 1;
    const seatOld = makeSeat('StaleSeat', sws3);
    seatOld.lastPongAt = Date.now() - 60_000;
    room.seats[1] = seatOld;

    // pre-JOIN 超时连接: _lastPongAt 旧 → terminate
    const c4 = connectClient(h.port);
    await withTimeout(c4.opened, 5000, 'open4');
    await waitUntil(() => h.connections.wss.clients.size >= 4, 'c4 accepted');
    const sws4 = Array.from(h.connections.wss.clients).find((ws) => ws !== sws1 && ws !== sws2 && ws !== sws3) as any;
    sws4._lastPongAt = Date.now() - 60_000;

    // 空房间清扫准备: EMPTY 无座位无绑定 → 回收; OCC 有座位 → 保留; BOUND 无座位但有绑定连接 → 保留; 默认 '' 永不删
    const emptyRoom = makeRoom('EMPTY');
    const occRoom = makeRoom('OCC');
    h.rooms.set('EMPTY', emptyRoom);
    h.rooms.set('OCC', occRoom);
    occRoom.seats[2] = makeSeat('Occupant', null);
    const boundRoom = makeRoom('BOUND');
    h.rooms.set('BOUND', boundRoom);
    const c5 = connectClient(h.port, '/?room=BOUND');
    await withTimeout(c5.opened, 5000, 'open5');
    await waitUntil(() => h.connections.wss.clients.size >= 5, 'c5 accepted');
    assert.equal(
      boundRoom.seats.every((s: any) => s === null),
      true
    );

    // 截获 startHeartbeat 注册的两个 interval，手动触发 (不等待 15s/60s)
    const intervals: Array<{ fn: () => void; ms: number }> = [];
    (globalThis as unknown as { setInterval: unknown }).setInterval = (fn: () => void, ms?: number) => {
      const entry = { fn, ms: Number(ms) };
      intervals.push(entry);
      return { unref: () => entry } as unknown as NodeJS.Timeout;
    };
    try {
      h.connections.startHeartbeat();
    } finally {
      (globalThis as unknown as { setInterval: unknown }).setInterval = realSetInterval;
    }
    assert.equal(intervals.length, 2, 'startHeartbeat 应注册心跳与空房清扫两个 interval');
    assert.equal(intervals[0].ms, 15000);
    assert.equal(intervals[1].ms, TIMING.roomSweep);

    // 触发心跳 tick 1: 正常 ping/pong 刷新 + 超时 terminate
    intervals[0].fn();
    // 等 pong 往返刷新正常连接 (ws 客户端自动 pong)
    await waitUntil(() => seat1.lastPongAt > 0, '已入座 pong 刷新 lastPongAt');
    await waitUntil(() => !!sws2._lastPongAt && sws2._lastPongAt > Date.now() - 5000, 'pre-JOIN pong 刷新 _lastPongAt');
    const info3 = await withTimeout(c3.closed, 5000, 'stale seat terminate');
    assert.equal(info3.code, 1006, '服务端 terminate 已入座超时连接');
    const info4 = await withTimeout(c4.closed, 5000, 'stale prejoin terminate');
    assert.equal(info4.code, 1006, '服务端 terminate pre-JOIN 超时连接');

    // 触发清扫: 只删除 EMPTY
    intervals[1].fn();
    assert.deepEqual(h.removed, ['EMPTY'], '只回收非默认、无座位且无绑定客户端的空房间');
    assert.ok(h.rooms.has(''));
    assert.ok(h.rooms.has('OCC'));
    assert.ok(h.rooms.has('BOUND'));

    // 再次触发清扫覆盖已无 EMPTY 的路径 (无删除)
    intervals[1].fn();
    assert.deepEqual(h.removed, ['EMPTY']);

    c1.close();
    c2.close();
    c5.close();
    await Promise.all([
      withTimeout(c1.closed, 5000, 'close1'),
      withTimeout(c2.closed, 5000, 'close2'),
      withTimeout(c5.closed, 5000, 'close5'),
    ]);
  } finally {
    (globalThis as unknown as { setInterval: unknown }).setInterval = realSetInterval;
    await h.close();
  }
});

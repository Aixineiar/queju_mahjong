// ============================================================
// test/room-state.test.ts — 多房间架构测试 (H-03/M-07/L-01)
// ============================================================
// 测试 RoomState/RoomRegistry/MemoryRoomStore 的核心功能
// 运行: node --test test/room-state.test.ts
// ------------------------------------------------------------
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoomState, RoomRegistry, MemoryRoomStore } from '../server/room-state.ts';

// === RoomState 测试 ===

test('RoomState: 初始状态正确', () => {
  const room = new RoomState('test-room');
  assert.equal(room.roomId, 'test-room');
  assert.equal(room.phase, 'waiting');
  assert.equal(room.dealer, -1);
  assert.equal(room.currentTurn, -1);
  assert.equal(room.gameOver, false);
  assert.equal(room.occupiedSeats, 0);
  assert.equal(room.isFull, false);
  assert.equal(room.isEmpty, true);
});

test('RoomState: resetRoundState 重置所有局数据', () => {
  const room = new RoomState();
  // 模拟一些状态
  room.dealer = 2;
  room.currentTurn = 1;
  room.gameOver = true;
  room.hands[0] = [{ id: 0, type: 'wan', value: 1 }] as any;

  // 重置
  room.resetRoundState(() => {
    const d: any[] = [];
    for (let i = 0; i < 136; i++) d.push({ id: i, type: 'wan', value: 1 });
    return d;
  });

  assert.equal(room.dealer, -1);
  assert.equal(room.currentTurn, -1);
  assert.equal(room.gameOver, false);
  assert.equal(room.deck.length, 136);
  assert.equal(room.dealCursor, 0);
  assert.equal(room.backCursor, 135);
  assert.equal(room.hands[0].length, 0);
  assert.equal(room.diceCursor, 0);
});

test('RoomState: occupiedSeats/connectedSeats 正确计算', () => {
  const room = new RoomState();
  // 初始全空
  assert.equal(room.occupiedSeats, 0);
  assert.equal(room.connectedSeats, 0);

  // 1 个座位有人但断线
  room.seats[0] = {
    ws: null, name: 'Alice', ready: true, disconnectedAt: Date.now(),
    reconnectTimer: null, lastPongAt: 0, seatToken: 'tok1', tokenIssuedAt: 0,
    score: 0, consecutiveDealerWins: 0,
  } as any;
  assert.equal(room.occupiedSeats, 1);
  assert.equal(room.connectedSeats, 0);

  // 2 个座位有人且在线
  room.seats[1] = {
    ws: { readyState: 1 } as any, name: 'Bob', ready: true, disconnectedAt: null,
    reconnectTimer: null, lastPongAt: Date.now(), seatToken: 'tok2', tokenIssuedAt: 0,
    score: 0, consecutiveDealerWins: 0,
  } as any;
  assert.equal(room.occupiedSeats, 2);
  assert.equal(room.connectedSeats, 1);
});

test('RoomState: isFull/isEmpty 边界', () => {
  const room = new RoomState();
  assert.equal(room.isEmpty, true);
  assert.equal(room.isFull, false);

  // 填满 4 个座位
  for (let i = 0; i < 4; i++) {
    room.seats[i] = {
      ws: null, name: `P${i}`, ready: true, disconnectedAt: null,
      reconnectTimer: null, lastPongAt: 0, seatToken: `tok${i}`, tokenIssuedAt: 0,
      score: 0, consecutiveDealerWins: 0,
    } as any;
  }
  assert.equal(room.isEmpty, false);
  assert.equal(room.isFull, true);
});

test('RoomState: isAllDisconnected 检测', () => {
  const room = new RoomState();
  room.phase = 'play';

  // 1 个座位有人但断线 → 全员断线
  room.seats[0] = {
    ws: null, name: 'Alice', ready: true, disconnectedAt: Date.now(),
    reconnectTimer: null, lastPongAt: 0, seatToken: 'tok1', tokenIssuedAt: 0,
    score: 0, consecutiveDealerWins: 0,
  } as any;
  assert.equal(room.isAllDisconnected(), true);

  // 1 个座位重新连接 → 非全员断线
  room.seats[0]!.ws = { readyState: 1 } as any;
  assert.equal(room.isAllDisconnected(), false);
});

test('RoomState: forceClear 清空所有座位', () => {
  const room = new RoomState();
  room.phase = 'play';
  for (let i = 0; i < 4; i++) {
    room.seats[i] = {
      ws: null, name: `P${i}`, ready: true, disconnectedAt: null,
      reconnectTimer: null, lastPongAt: 0, seatToken: `tok${i}`, tokenIssuedAt: 0,
      score: 0, consecutiveDealerWins: 0,
    } as any;
  }

  room.forceClear();

  assert.equal(room.occupiedSeats, 0);
  assert.equal(room.phase, 'waiting');
  assert.equal(room.gameOver, false);
  for (let i = 0; i < 4; i++) {
    assert.equal(room.seats[i], null);
  }
});

// === RoomRegistry 测试 ===

test('RoomRegistry: createRoom + get', () => {
  const reg = new RoomRegistry();
  const room = reg.createRoom('room-1');
  assert.equal(room.roomId, 'room-1');
  assert.equal(reg.get('room-1'), room);
  assert.equal(reg.size, 1);
});

test('RoomRegistry: getOrCreateDefault 兼容单房间模式', () => {
  const reg = new RoomRegistry();
  const room1 = reg.getOrCreateDefault();
  const room2 = reg.getOrCreateDefault();
  assert.equal(room1, room2, '多次调用应返回同一默认房间');
  assert.equal(room1.roomId, 'default');
});

test('RoomRegistry: delete 仅清理空房间', () => {
  const reg = new RoomRegistry();
  const room = reg.createRoom('room-1');
  // 非空房间不能删
  room.seats[0] = { ws: null, name: 'A', ready: true, disconnectedAt: null, reconnectTimer: null, lastPongAt: 0, seatToken: 't', tokenIssuedAt: 0, score: 0, consecutiveDealerWins: 0 } as any;
  assert.equal(reg.delete('room-1'), false);
  assert.equal(reg.size, 1);

  // 清空后可删
  room.seats[0] = null;
  assert.equal(reg.delete('room-1'), true);
  assert.equal(reg.size, 0);
});

test('RoomRegistry: cleanupEmpty 批量清理空房间 (保留 default)', () => {
  const reg = new RoomRegistry();
  reg.createRoom('default');
  reg.createRoom('empty-1');
  reg.createRoom('empty-2');
  reg.createRoom('occupied-1');
  reg.get('occupied-1')!.seats[0] = { ws: null, name: 'A', ready: true, disconnectedAt: null, reconnectTimer: null, lastPongAt: 0, seatToken: 't', tokenIssuedAt: 0, score: 0, consecutiveDealerWins: 0 } as any;

  const cleaned = reg.cleanupEmpty();
  assert.equal(cleaned, 2);
  assert.ok(reg.get('default'), 'default 房间保留');
  assert.ok(reg.get('occupied-1'), '有人的房间保留');
  assert.equal(reg.get('empty-1'), undefined);
  assert.equal(reg.get('empty-2'), undefined);
});

test('RoomRegistry: list 返回所有房间', () => {
  const reg = new RoomRegistry();
  reg.createRoom('a');
  reg.createRoom('b');
  reg.createRoom('c');
  const list = reg.list();
  assert.equal(list.length, 3);
  assert.ok(list.some((r) => r.roomId === 'a'));
  assert.ok(list.some((r) => r.roomId === 'b'));
  assert.ok(list.some((r) => r.roomId === 'c'));
});

// === MemoryRoomStore 测试 (M-07 Redis 适配器接口) ===

test('MemoryRoomStore: CRUD 操作', async () => {
  const store = new MemoryRoomStore();
  const room = new RoomState('store-test');

  // Create
  await store.set('store-test', room);
  assert.equal(await store.size(), 1);

  // Read
  const got = await store.get('store-test');
  assert.equal(got?.roomId, 'store-test');

  // Delete
  const deleted = await store.delete('store-test');
  assert.equal(deleted, true);
  assert.equal(await store.size(), 0);
  assert.equal(await store.get('store-test'), undefined);
});

test('MemoryRoomStore: list 返回所有房间', async () => {
  const store = new MemoryRoomStore();
  await store.set('r1', new RoomState('r1'));
  await store.set('r2', new RoomState('r2'));
  const list = await store.list();
  assert.equal(list.length, 2);
});

// === 多房间并发模拟 ===

test('多房间并发: 2 个房间独立运行', () => {
  const reg = new RoomRegistry();
  const room1 = reg.createRoom('room-1');
  const room2 = reg.createRoom('room-2');

  // room1 进入 play 阶段
  room1.phase = 'play';
  room1.dealer = 0;

  // room2 保持 waiting 阶段
  room2.phase = 'waiting';

  assert.equal(room1.phase, 'play');
  assert.equal(room2.phase, 'waiting');
  assert.equal(room1.dealer, 0);
  assert.equal(room2.dealer, -1);

  // 互不影响
  assert.equal(reg.size, 2);
});

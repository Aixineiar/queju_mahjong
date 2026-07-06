// ============================================================
// server/room-state.ts — 房间状态封装 (H-03/M-07/L-01 修复)
// ============================================================
// 职责:
//   1. RoomState 类: 封装单房间所有权威状态 (seats/hands/deck/claim 等 20+ 字段)
//   2. RoomRegistry 类: rooms Map 管理多房间 (roomId → RoomState)
//   3. Redis 适配器接口 (M-07): 可选外置状态, 默认内存实现
//
// 设计目标:
//   - 替代 server.ts 的全局 let 变量 (L-01)
//   - 支持多房间同时进行 (H-03)
//   - 可选 Redis 外置状态, 支持多实例共享 (M-07)
//
// 迁移策略:
//   - server.ts 当前继续使用全局单房间 (兼容现有代码)
//   - 新增 /room/:roomId 路由可路由到对应 RoomState
//   - 长期: server.ts 改为 RoomRegistry 单例 + 路由分发
// ------------------------------------------------------------
import crypto from 'node:crypto';
import { PHASE } from '../public/proto/protocol.mjs';
import type { Tile, Meld, Claim, Seat } from './types.ts';

// === 房间状态类 ===
// 封装单房间所有权威状态, 替代 server.ts 的全局 let 变量
export class RoomState {
  readonly roomId: string;
  readonly createdAt: number;

  // === 座位 (4 个, 0=南, 1=西, 2=北, 3=东) ===
  seats: (Seat | null)[] = [null, null, null, null];

  // === 阶段 ===
  phase: string = PHASE.WAITING;

  // === 一局数据 ===
  deck: Tile[] = [];
  dealCursor = 0;        // 从前取(发牌/正常摸牌)
  backCursor = 0;        // 从尾取(杠后摸牌); 初始 deck.length-1
  diceResults: Record<number, number[]> = {};
  diceCursor = 0;
  dealer = -1;           // 庄家 seat
  currentTurn = -1;      // 当前出牌 seat
  handCounts = [0, 0, 0, 0];
  hands: Tile[][] = [[], [], [], []];
  melds: Meld[][] = [[], [], [], []];
  mustDiscardOnly = false;  // 碰之后当前家只打不摸
  claim: Claim | null = null;
  gameOver = false;
  pendingKong: { seat: number; kind: string; value: Tile; md: Meld; one: Tile } | null = null;
  restartReady = new Set<number>();
  discards: Tile[][] = [[], [], [], []];
  lastWinBcSnapshot: object | null = null;
  allDisconnectedTimer: NodeJS.Timeout | null = null;

  constructor(roomId?: string) {
    this.roomId = roomId ?? crypto.randomUUID();
    this.createdAt = Date.now();
  }

  // === 状态查询 ===
  get occupiedSeats(): number {
    return this.seats.filter(Boolean).length;
  }

  get connectedSeats(): number {
    return this.seats.filter((s) => s && s.ws).length;
  }

  get isFull(): boolean {
    return this.occupiedSeats === 4;
  }

  get isEmpty(): boolean {
    return this.occupiedSeats === 0;
  }

  // === 状态重置 (新一局开始) ===
  resetRoundState(buildDeckFn: () => Tile[]): void {
    this.deck = buildDeckFn();
    this.dealCursor = 0;
    this.backCursor = this.deck.length - 1;
    this.handCounts = [0, 0, 0, 0];
    this.hands = [[], [], [], []];
    this.melds = [[], [], [], []];
    this.discards = [[], [], [], []];
    this.claim = null;
    this.mustDiscardOnly = false;
    this.gameOver = false;
    this.pendingKong = null;
    this.dealer = -1;
    this.currentTurn = -1;
    this.diceResults = {};
    this.diceCursor = 0;
    this.restartReady.clear();
    this.lastWinBcSnapshot = null;
  }

  // === 全员断线检查 ===
  isAllDisconnected(): boolean {
    return this.phase !== PHASE.WAITING
      && this.seats.some((s) => s !== null)
      && !this.seats.some((s) => s && s.ws);
  }

  // === 强制清空 (全员断线兜底重置) ===
  forceClear(): void {
    for (let i = 0; i < 4; i++) {
      if (this.seats[i] && this.seats[i]!.reconnectTimer) {
        clearTimeout(this.seats[i]!.reconnectTimer!);
      }
      this.seats[i] = null;
    }
    this.restartReady.clear();
    this.phase = PHASE.WAITING;
    this.gameOver = false;
    this.lastWinBcSnapshot = null;
    this.claim = null;
    this.pendingKong = null;
  }
}

// === 房间注册表 (多房间管理) ===
export class RoomRegistry {
  private rooms = new Map<string, RoomState>();
  private seatToRoom = new Map<number, string>();  // ws.mySeat → roomId (单房间模式下)

  // === 创建房间 ===
  createRoom(roomId?: string): RoomState {
    const room = new RoomState(roomId);
    this.rooms.set(room.roomId, room);
    return room;
  }

  // === 获取/创建默认房间 (单房间兼容模式) ===
  getOrCreateDefault(): RoomState {
    const DEFAULT_ROOM_ID = 'default';
    let room = this.rooms.get(DEFAULT_ROOM_ID);
    if (!room) {
      room = this.createRoom(DEFAULT_ROOM_ID);
    }
    return room;
  }

  // === 获取房间 ===
  get(roomId: string): RoomState | undefined {
    return this.rooms.get(roomId);
  }

  // === 删除房间 (空房间清理) ===
  delete(roomId: string): boolean {
    const room = this.rooms.get(roomId);
    if (room && room.isEmpty) {
      this.rooms.delete(roomId);
      return true;
    }
    return false;
  }

  // === 列出所有房间 ===
  list(): RoomState[] {
    return Array.from(this.rooms.values());
  }

  // === 房间总数 ===
  get size(): number {
    return this.rooms.size;
  }

  // === 清理所有空房间 (定时任务调用) ===
  cleanupEmpty(): number {
    let cleaned = 0;
    for (const [id, room] of this.rooms) {
      if (room.isEmpty && id !== 'default') {
        this.rooms.delete(id);
        cleaned++;
      }
    }
    return cleaned;
  }
}

// === Redis 适配器接口 (M-07) ===
// 可选外置状态: 实现此接口即可让 RoomRegistry 用 Redis 替代内存 Map
// 默认不实现, 保持内存模式; 商业部署时实现 RedisRoomStore
export interface RoomStore {
  get(roomId: string): Promise<RoomState | undefined>;
  set(roomId: string, room: RoomState): Promise<void>;
  delete(roomId: string): Promise<boolean>;
  list(): Promise<RoomState[]>;
  size(): Promise<number>;
}

// === 内存实现 (默认) ===
export class MemoryRoomStore implements RoomStore {
  private rooms = new Map<string, RoomState>();

  async get(roomId: string): Promise<RoomState | undefined> {
    return this.rooms.get(roomId);
  }

  async set(roomId: string, room: RoomState): Promise<void> {
    this.rooms.set(roomId, room);
  }

  async delete(roomId: string): Promise<boolean> {
    return this.rooms.delete(roomId);
  }

  async list(): Promise<RoomState[]> {
    return Array.from(this.rooms.values());
  }

  async size(): Promise<number> {
    return this.rooms.size;
  }
}

// === Redis 实现骨架 (M-07, 需 ioredis 依赖, 默认未启用) ===
// 商业部署时安装 ioredis 并取消注释:
//
// import Redis from 'ioredis';
// export class RedisRoomStore implements RoomStore {
//   private redis: Redis;
//   private readonly PREFIX = 'queju:room:';
//
//   constructor(redisUrl: string = 'redis://localhost:6379') {
//     this.redis = new Redis(redisUrl);
//   }
//
//   async get(roomId: string): Promise<RoomState | undefined> {
//     const data = await this.redis.get(this.PREFIX + roomId);
//     if (!data) return undefined;
//     return JSON.parse(data) as RoomState;
//   }
//
//   async set(roomId: string, room: RoomState): Promise<void> {
//     // 序列化时排除 timer 等 non-serializable 字段
//     const { allDisconnectedTimer, ...serializable } = room as any;
//     await this.redis.set(this.PREFIX + roomId, JSON.stringify(serializable));
//   }
//
//   async delete(roomId: string): Promise<boolean> {
//     const count = await this.redis.del(this.PREFIX + roomId);
//     return count > 0;
//   }
//
//   async list(): Promise<RoomState[]> {
//     const keys = await this.redis.keys(this.PREFIX + '*');
//     const rooms = await Promise.all(
//       keys.map((k) => this.redis.get(k).then((d) => d ? JSON.parse(d) as RoomState : null))
//     );
//     return rooms.filter((r): r is RoomState => r !== null);
//   }
//
//   async size(): Promise<number> {
//     const keys = await this.redis.keys(this.PREFIX + '*');
//     return keys.length;
//   }
// }

// === 全局房间注册表单例 ===
// server.ts 通过此单例访问房间 (单房间模式下始终返回 'default' 房间)
export const roomRegistry = new RoomRegistry();
// 启动时创建默认房间
roomRegistry.createRoom('default');

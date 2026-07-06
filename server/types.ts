// ============================================================
// server/types.ts — 服务端共享类型 (H-01 修复: 从 server.ts 抽出)
// ============================================================
// 供 server.ts + server/room-state.ts 共享的类型定义
// ------------------------------------------------------------
import type { Tile as LibTile } from '../lib/mahjong.ts';

// L-02 修复: 复用 lib/mahjong.ts 的强类型 Tile, 不重新定义
export type Tile = LibTile;

export interface Meld {
  kind: string;  // 'pong'|'kong'|'ckong'|'addKong', 用 string 兼容服务端动态赋值
  tiles: Tile[];
  fromSeat: number;
  meldIdx?: number;
  upgrade?: boolean;
  slot?: number;
}

export interface Seat {
  ws: import('ws').WebSocket | null;
  name: string;
  ready: boolean;
  disconnectedAt: number | null;
  reconnectTimer: NodeJS.Timeout | null;
  lastPongAt: number;
  // seatToken 鉴权, 防止同名踢人攻击
  seatToken: string;
  // token 发放时间戳 (N9: 防止 WELCOME 丢失导致死锁, L-08: 缩短为 3s 内允许无 token 重连)
  tokenIssuedAt: number;
  // 累计计分 (雀局正式规则: 胡牌番数累计, 流局听牌罚分)
  score: number;
  // 连胜计数 (连庄加成: 连续 N 次庄家胡牌, 第 N+1 次额外 +N 番)
  consecutiveDealerWins: number;
}

export interface Claim {
  tile: Tile;
  fromSeat: number;
  pending: Set<number>;
  offers: Record<number, string[]>;
  responses: Record<number, { action: 'win' | 'kong' | 'pong' | 'pass'; value?: Tile }>;
  timer: NodeJS.Timeout | null;
  deadline: number; // 认领窗口截止时间戳 (重连时读此值, 避免重置)
}

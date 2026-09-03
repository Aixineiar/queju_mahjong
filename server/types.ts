// ============================================================
// server/types.ts — 服务端共享类型
// ============================================================
// 供 server.ts 使用的权威状态类型定义, 复用 lib/mahjong.ts 的强类型 Tile。
// ------------------------------------------------------------
import type { Tile as LibTile } from '../lib/mahjong.ts';

export type Tile = LibTile;

export interface Meld {
  kind: string; // 'pong'|'kong'|'ckong'|'addKong', 用 string 兼容服务端动态赋值
  tiles: Tile[];
  fromSeat: number;
  meldIdx?: number;
  upgrade?: boolean;
}

export interface Seat {
  ws: import('ws').WebSocket | null;
  name: string;
  // 稳定玩家身份 (客户端 localStorage 持久 UUID, JOIN 时携带)。
  // 计分聚合以它为 key, 同名不同人不混淆、改名不丢分; 空串 = 旧客户端未携带。
  playerId: string;
  disconnectedAt: number | null;
  reconnectTimer: NodeJS.Timeout | null;
  lastPongAt: number;
  // seatToken 鉴权, 防止同名踢人攻击
  seatToken: string;
  // token 发放时间戳 (WELCOME 丢失时 3s 宽限期内允许无 token 重连)
  tokenIssuedAt: number;
  // 累计计分 (胡牌番数累计, 流局听牌罚分)
  score: number;
  // 连庄计数 (连续 N 次庄家胡牌, 第 N+1 次额外 +N 番)
  consecutiveDealerWins: number;
}

export interface Claim {
  tile: Tile;
  fromSeat: number;
  offers: Record<number, string[]>;
  responses: Record<number, { action: 'win' | 'kong' | 'pong' | 'pass'; value?: Tile }>;
  timer: NodeJS.Timeout | null;
  deadline: number; // 认领窗口截止时间戳 (重连时读此值, 避免重置)
}

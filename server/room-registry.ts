// ============================================================
// server/room-registry.ts — 多房间注册表 (房间码支持)
// ------------------------------------------------------------
// 背景: 单房间单进程是 cluster 部署矛盾的根源,
// 房间码也是公网游玩的前置。本模块维护「房间码 → Room」注册表:
//   - '' 为默认房间: 兼容所有不带 room 参数的旧客户端/测试脚本,
//     行为与历史单房间版本完全一致
//   - 非空房间码由连接层按 WS URL ?room= 参数创建 (懒创建),
//     无人使用的空房间由 connections 的清扫定时器回收
// 单进程内存态架构不变 —— 多进程横向扩展仍需房间状态外置 (见 README 部署节)。
// ------------------------------------------------------------
import type { Room } from './room.ts';

export const DEFAULT_ROOM_CODE = '';
export const MAX_ROOM_CODE_LEN = 8;

const rooms = new Map<string, Room>();

/** 规范化房间码: 大写字母数字, 最长 8 位; 非法输入回落默认房间 */
export function normalizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_ROOM_CODE;
  const c = raw
    .trim()
    .toUpperCase()
    .slice(0, MAX_ROOM_CODE_LEN)
    .replace(/[^A-Z0-9]/g, '');
  return c;
}

export function registerRoom(room: Room): void {
  rooms.set(room.code, room);
}

export function getRoom(code: string): Room | undefined {
  return rooms.get(code);
}

export function allRooms(): Room[] {
  return [...rooms.values()];
}

export function removeRoom(code: string): void {
  if (code === DEFAULT_ROOM_CODE) return; // 默认房间永驻
  rooms.delete(code);
}

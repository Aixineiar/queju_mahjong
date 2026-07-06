// ============================================================
// server/security.ts — 安全工具 (H-01 修复: 从 server.ts 抽出)
// ============================================================
// 职责:
//   1. sanitizeText: HTML 转义 + 控制字符过滤 + 长度截断 (XSS 防御)
//   2. originAllowed: WebSocket Origin 白名单校验
//   3. createRateLimiter: 速率限制器工厂
// ------------------------------------------------------------
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';

// 用户输入 sanitization: 防 XSS。所有从客户端收到的字符串字段必须经过这里。
// 1) HTML 转义 5 个关键字符
// 2) 去除控制字符
// 3) 截断到 maxLen
export function sanitizeText(s: unknown, maxLen: number = 32): string {
  let str: string;
  if (typeof s !== 'string') str = String(s ?? '');
  else str = s;
  return (
    str
      // sanitizeText 需要识别控制字符
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001F\u007F]/g, '') // 控制字符
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .slice(0, maxLen)
      .trim()
  );
}

// Origin 白名单校验: 同源 http/https 校验
// 缺失 Origin 头: 仅允许 localhost 非浏览器客户端 (本地运维工具)
export function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin) {
    const ip = req.socket?.remoteAddress;
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  }
  if (!host) return false;
  // 允许 http://host 或 https://host (含端口)
  return origin === `http://${host}` || origin === `https://${host}`;
}

// 速率限制器接口
export interface RateLimiter {
  timestamps: number[];
  check(): boolean;
}

// 速率限制器工厂: 滑动窗口算法
export function createRateLimiter(maxPerSec: number = 20, windowMs: number = 1000): RateLimiter {
  const timestamps: number[] = [];
  return {
    timestamps,
    check() {
      const now = Date.now();
      // 清理窗口外的旧时间戳
      while (this.timestamps.length && now - this.timestamps[0] > windowMs) {
        this.timestamps.shift();
      }
      if (this.timestamps.length >= maxPerSec) return false;
      this.timestamps.push(now);
      return true;
    },
  };
}

// seatToken 生成 (crypto.randomUUID 封装)
export function generateSeatToken(): string {
  return crypto.randomUUID();
}

// 常量导出 (供 server.ts 使用)
export const MAX_MSG_PER_SEC = 20;
export const RATE_WINDOW_MS = 1000;
export const MAX_PAYLOAD = 64 * 1024;
export const MAX_CONNECTIONS_PER_IP = 20;

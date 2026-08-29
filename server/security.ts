// ============================================================
// server/security.ts — 安全工具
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
      // 顺序很重要: 必须先截断再转义。先转义会把 "&" 变成 5 字符的 "&amp;",
      // 截断时可能正好切在实体中间 ("&am"), 页面上就直接显示半截实体。
      .slice(0, maxLen)
      .trim()
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  );
}

// 允许的 WebSocket Origin —— 显式白名单。
//
// 不要退回 `origin === http://${host}` 这种"同源"判断: Host 头由客户端提供,
// 经过反代 / 隧道 / 端口映射后可能与真实来源不一致, 等于把校验依据交给攻击者
// 可控的值, 可被用来绕过 CSWSH (跨站 WebSocket 劫持)。
// 默认只允许本机; 跨机或上线部署时用 ALLOWED_ORIGINS 逗号分隔显式配置, 例如:
//   ALLOWED_ORIGINS="https://mahjong.example.com,http://192.168.1.10:8080"
function allowedOrigins(): string[] {
  const raw = process.env.ALLOWED_ORIGINS;
  if (raw) {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const port = process.env.PORT || '8080';
  return [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
}

// Origin 白名单校验
// 缺失 Origin 头: 仅允许 localhost 非浏览器客户端 (本地运维工具)
export function originAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) {
    const ip = req.socket?.remoteAddress;
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  }
  return allowedOrigins().includes(String(origin));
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

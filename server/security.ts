// ============================================================
// server/security.ts — 安全工具
// ============================================================
// 职责:
//   1. sanitizeText: 控制字符过滤 + 长度截断 (存储层净化)
//   2. originAllowed: WebSocket Origin 白名单校验
//   3. createRateLimiter: 速率限制器工厂
// ------------------------------------------------------------
import crypto from 'node:crypto';
import os from 'node:os';
import type { IncomingMessage } from 'node:http';

// 用户输入 sanitization: 所有从客户端收到的字符串字段必须经过这里。
// 1) 去除控制字符
// 2) 截断到 maxLen
// 3) trim 两侧空白
//
// 不做 HTML 转义: 服务端只有 JSON 出口 (WS 消息 / HTTP API / 战报),
// 没有任何把用户文本拼进 HTML 的路径; 客户端渲染全部走 textContent / DOM API
// (ui.ts el() / lobby.ts / win.ts), 天然免疫注入。存储层再转义反而会与
// textContent 叠加成双重转义, 名字含 & < > 的玩家会看到 Tom&amp;Jerry
// 这类字面实体。XSS 验证见 regression-test.sh (存储原文 + 渲染层无注入面)。
export function sanitizeText(s: unknown, maxLen: number = 32): string {
  let str: string;
  if (typeof s !== 'string') str = String(s ?? '');
  else str = s;
  return (
    str
      // sanitizeText 需要识别控制字符
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001F\u007F]/g, '') // 控制字符
      .slice(0, maxLen)
      .trim()
  );
}

// 允许的 WebSocket Origin —— 显式白名单。
//
// 不要退回 `origin === http://${host}` 这种"同源"判断: Host 头由客户端提供,
// 经过反代 / 隧道 / 端口映射后可能与真实来源不一致, 等于把校验依据交给攻击者
// 可控的值, 可被用来绕过 CSWSH (跨站 WebSocket 劫持)。
//
// 默认值按运行模式区分, 因为两条文档主路径都必须开箱可用:
//   - 开发/测试 (NODE_ENV !== 'production'): 本机任意端口 (Vite :5173/:4173)
//     + 本机网卡的局域网 IP:PORT (四人联机分享地址)。攻击面仍限于本机回环
//     与本机网卡, 公网域名必须显式配置。
//   - 生产: 只认 localhost:PORT / 127.0.0.1:PORT, 跨机部署必须显式配置
//     ALLOWED_ORIGINS (逗号分隔)。
export interface OriginPolicyOptions {
  /** 环境变量来源 (默认 process.env, 测试可注入) */
  env?: Record<string, string | undefined>;
  /** 覆盖 NODE_ENV (默认读 env.NODE_ENV) */
  nodeEnv?: string;
  /** 覆盖服务端口 (默认读 env.PORT) */
  port?: string;
  /** 覆盖本机局域网 IP 列表 (默认读网卡) */
  lanIPs?: string[];
}

const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
/** Vite dev / preview 的默认端口: 开发模式下本机任意端口都放行, 这里仅用于展示列表 */
const DEV_PAGE_PORTS = ['5173', '4173'];

/** 本机全部非内部 IPv4 (局域网分享地址的来源; 60s 缓存, 连接风暴下不反复查网卡) */
let lanCache: { at: number; ips: string[] } | null = null;
export function detectLanIPs(): string[] {
  const now = Date.now();
  if (lanCache && now - lanCache.at < 60_000) return lanCache.ips;
  const ifaces = os.networkInterfaces();
  const out: string[] = [];
  for (const name of Object.keys(ifaces)) {
    for (const it of ifaces[name] ?? []) {
      if (it.family === 'IPv4' && !it.internal) out.push(it.address);
    }
  }
  lanCache = { at: now, ips: out };
  return out;
}

function envOf(opts: OriginPolicyOptions): Record<string, string | undefined> {
  return opts.env ?? process.env;
}

function nodeEnvOf(opts: OriginPolicyOptions): string {
  return opts.nodeEnv ?? envOf(opts).NODE_ENV ?? 'development';
}

function portOf(opts: OriginPolicyOptions): string {
  return String(opts.port ?? envOf(opts).PORT ?? '8080');
}

/** 显式配置的白名单; 未配置返回 null (表示走模式默认值) */
function explicitOrigins(opts: OriginPolicyOptions): string[] | null {
  const raw = envOf(opts).ALLOWED_ORIGINS;
  if (!raw) return null;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 当前模式下的白名单快照 (服务启动日志 / 测试断言用; 判定见 isOriginAllowed) */
export function computeAllowedOrigins(opts: OriginPolicyOptions = {}): string[] {
  const explicit = explicitOrigins(opts);
  if (explicit) return explicit;
  const port = portOf(opts);
  const local = [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
  if (nodeEnvOf(opts) === 'production') return local;
  const devPages = DEV_PAGE_PORTS.flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`]);
  const lan = (opts.lanIPs ?? detectLanIPs()).map((ip) => `http://${ip}:${port}`);
  return [...new Set([...local, ...devPages, ...lan])];
}

/** 解析成规范的 http(s) Origin; 畸形/非 http(s)/带路径一律返回 null */
function parseOrigin(origin: string): string | null {
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin === origin ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * Origin 判定 (纯函数, 可注入环境)。
 * 缺失 Origin 头: 仅允许本机回环地址 —— 浏览器必定发送 Origin,
 * 没有 Origin 的只可能是本地运维/测试客户端。
 */
export function isOriginAllowed(
  origin: string | undefined | null,
  socketIp: string | undefined,
  opts: OriginPolicyOptions = {}
): boolean {
  if (origin == null) return !!socketIp && LOOPBACK_IPS.has(socketIp);
  const value = String(origin);
  if (!value) return false; // 空 Origin 头属于畸形请求, 不按"无 Origin"放行
  if (computeAllowedOrigins(opts).includes(value)) return true;
  // 显式白名单是封闭集合, 不再叠加开发期放宽
  if (explicitOrigins(opts)) return false;
  if (nodeEnvOf(opts) === 'production') return false;
  const normalized = parseOrigin(value);
  if (!normalized) return false;
  // 开发模式: 本机回环任意端口 (Vite 换端口/反代隧道)
  return LOOPBACK_HOSTS.has(new URL(normalized).hostname);
}

/** Origin 白名单校验 (IncomingMessage 适配层) */
export function originAllowed(req: IncomingMessage, opts: OriginPolicyOptions = {}): boolean {
  const raw = req.headers?.origin;
  const origin = Array.isArray(raw) ? raw[0] : raw;
  const socketIp = (req.socket as { remoteAddress?: string } | undefined)?.remoteAddress;
  return isOriginAllowed(origin, socketIp, opts);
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

/**
 * 恒定时间字符串比较 (S-04): 杜绝 `===` 短路比较的时序侧信道。
 * 两侧编码为 Buffer 后用 timingSafeEqual 比较; 长度不一致直接不等
 * (timingSafeEqual 要求等长, 先比长度不会泄漏内容)。
 */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// 常量导出 (供 server.ts 使用)
export const MAX_MSG_PER_SEC = 20;
export const RATE_WINDOW_MS = 1000;
export const MAX_PAYLOAD = 64 * 1024;
export const MAX_CONNECTIONS_PER_IP = 20;

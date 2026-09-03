// ============================================================
// server/ws-ext.d.ts — WebSocket 连接的业务字段扩展
// ============================================================
// ws 客户端连接上挂载的业务状态。此前声明在 server.ts 内, 拆分后
// connections / protocol / room 各模块都读写这些字段, 统一移到这里
// (module augmentation 全局生效, 只声明一处)。
// ------------------------------------------------------------
import type { RateLimiter } from './security.ts';

declare module 'ws' {
  interface WebSocket {
    /** 已入座的座位号 (-1 = pre-JOIN, 尚未入座) */
    mySeat?: number;
    /** 入座时使用的玩家名 */
    myName?: string;
    /** per-connection 消息速率限制器 */
    rateLimiter?: RateLimiter;
    /** 最近一次 pong 时间 (pre-JOIN 连接的心跳判定用) */
    _lastPongAt?: number;
    /** 该连接的 S→C 消息序号 (每条连接独立递增, send() 注入) */
    _outSeq?: number;
  }
}

export {};

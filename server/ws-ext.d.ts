// ============================================================
// server/ws-ext.d.ts — WebSocket 连接的业务字段扩展
// ============================================================
// ws 客户端连接上挂载的业务状态。connections / protocol / room 各模块都
// 读写这些字段, 统一在此声明 (module augmentation 全局生效, 只声明一处)。
// ------------------------------------------------------------
import type { RateLimiter } from './security.ts';
import type { Room } from './room.ts';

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
    /** 该连接绑定的房间 (连接建立时按 WS URL ?room= 参数绑定; 无参数 = 默认房间) */
    room?: Room;
  }
}

export {};

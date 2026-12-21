// ============================================================
// server/http-api.ts — HTTP 接口层
// ============================================================
// 优先匹配 /health /metrics /api/rooms /api/records 四个端点,
// 其余交由下一层 (静态文件服务) 处理。数据全部来自权威状态
// (GameCore + 座位表), 与 WebSocket 端看到的是同一份。
//
// 鉴权: /api/rooms 与 /api/records 属监控/数据面, 默认无鉴权 (局域网玩具定位,
// 与历史行为一致); 部署到不受信网络时设置 ROOMS_API_TOKEN 环境变量, 这两组
// 端点即要求 `Authorization: Bearer <token>`。查询参数形式的 token 已移除:
// 它会进入访问日志、浏览器历史与 Referer, 比请求头更容易泄漏。
// /health /metrics 永远免鉴权 (存活探针/Prometheus 抓取的标准约定)。
// ------------------------------------------------------------
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GameCore } from '../lib/game-core.ts';
import type { Seat } from './types.ts';
import type { Room } from './room.ts';
import { listGameRecords, readGameRecord } from './records.ts';
import { createRateLimiter, safeEqual, type RateLimiter } from './security.ts';

export interface HttpApiDeps {
  /** 一局状态机 (装配后可用; 默认房间) */
  getCore: () => GameCore;
  /** 座位表 (默认房间权威状态) */
  getSeats: () => (Seat | null)[];
  /** 当前 WebSocket 连接总数 */
  getTotalConnections: () => number;
  /** 全部房间 (多房间模式下 /api/rooms 逐个列出) */
  getRooms: () => Room[];
  /** 服务器版本号 (/health 输出) */
  serverVersion: string;
  /** 未命中 API 端点时交给静态文件服务 */
  next: (req: IncomingMessage, res: ServerResponse) => void;
}

const ROOMS_API_TOKEN = process.env.ROOMS_API_TOKEN || '';

// 战报列表限流: per-IP 滑动窗口。列表本身有 5s 缓存, 这里的限流是第二道闸门 ——
// 防止单 IP 用不同 limit/时间戳绕过缓存, 反复触发磁盘扫描与 JSON 解析。
const RECORDS_RATE_PER_SEC = 60;
const recordsLimiters = new Map<string, RateLimiter>();

function recordsRateLimited(req: IncomingMessage): boolean {
  const ip = req.socket?.remoteAddress || 'unknown';
  let limiter = recordsLimiters.get(ip);
  if (!limiter) {
    limiter = createRateLimiter(RECORDS_RATE_PER_SEC, 1000);
    recordsLimiters.set(ip, limiter);
    // 上限保护: 内存里不给每个来源永久留表项
    if (recordsLimiters.size > 256) {
      const oldest = recordsLimiters.keys().next();
      if (!oldest.done) recordsLimiters.delete(oldest.value);
    }
  }
  return !limiter.check();
}

/** 数据面端点鉴权: 未配置 token 时放行 (局域网定位); 配置后只认 Bearer 头 (恒定时间比较) */
function dataPlaneAuthorized(req: IncomingMessage): boolean {
  if (!ROOMS_API_TOKEN) return true;
  const header = String(req.headers.authorization || '');
  const prefix = 'Bearer ';
  if (!header.startsWith(prefix)) return false;
  return safeEqual(header.slice(prefix.length), ROOMS_API_TOKEN);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body, null, 2));
}

function sendUnauthorized(res: ServerResponse): void {
  res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(
    JSON.stringify({
      error: 'unauthorized',
      hint: 'server has ROOMS_API_TOKEN set; pass it via "Authorization: Bearer <token>"',
    })
  );
}

export function createHttpApiHandler(deps: HttpApiDeps): (req: IncomingMessage, res: ServerResponse) => void {
  return async (req, res) => {
    const url = (req.url || '/').split('?')[0];
    if (url === '/health') {
      const core = deps.getCore();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          phase: core.phase,
          seats: deps.getSeats().filter(Boolean).length,
          connections: deps.getTotalConnections(),
          uptime: process.uptime(),
          version: deps.serverVersion,
        })
      );
      return;
    }
    if (url === '/metrics') {
      // Prometheus exposition format (text/plain, version 0.0.4)
      // 无需 prom-client 依赖, 手动输出符合规范的指标
      const core = deps.getCore();
      const seats = deps.getSeats();
      const mem = process.memoryUsage();
      const lines: string[] = [
        '# HELP queju_connections_current Current WebSocket connections',
        '# TYPE queju_connections_current gauge',
        `queju_connections_current ${deps.getTotalConnections()}`,
        '',
        '# HELP queju_seats_occupied Occupied seats (0-4)',
        '# TYPE queju_seats_occupied gauge',
        `queju_seats_occupied ${seats.filter(Boolean).length}`,
        '',
        '# HELP queju_phase_current Current game phase (0=waiting,1=dice,2=deal,3=play)',
        '# TYPE queju_phase_current gauge',
        `queju_phase_current ${core.phase === 'waiting' ? 0 : core.phase === 'dice' ? 1 : core.phase === 'deal' ? 2 : 3}`,
        '',
        '# HELP queju_game_over Whether game is over (0/1)',
        '# TYPE queju_game_over gauge',
        `queju_game_over ${core.gameOver ? 1 : 0}`,
        '',
        '# HELP queju_uptime_seconds Server uptime in seconds',
        '# TYPE queju_uptime_seconds counter',
        `queju_uptime_seconds ${process.uptime()}`,
        '',
        '# HELP nodejs_memory_heap_used_bytes Node.js heap used (bytes)',
        '# TYPE nodejs_memory_heap_used_bytes gauge',
        `nodejs_memory_heap_used_bytes ${mem.heapUsed}`,
        '',
        '# HELP nodejs_memory_heap_total_bytes Node.js heap total (bytes)',
        '# TYPE nodejs_memory_heap_total_bytes gauge',
        `nodejs_memory_heap_total_bytes ${mem.heapTotal}`,
        '',
        '# HELP nodejs_memory_rss_bytes Node.js RSS (bytes)',
        '# TYPE nodejs_memory_rss_bytes gauge',
        `nodejs_memory_rss_bytes ${mem.rss}`,
        '',
      ];
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
      res.end(lines.join('\n'));
      return;
    }
    // /api/rooms — 房间状态监控 (多房间, 数据来自权威状态)
    if (url === '/api/rooms') {
      if (!dataPlaneAuthorized(req)) return sendUnauthorized(res);
      const rooms = deps.getRooms().map((room) => {
        const core = room.core;
        const seats = room.seats;
        return {
          // roomId 是历史字段名, 保留给既有监控脚本; roomCode 是统一叫法
          // (与会话内部的 room.code 同源), 新代码请读 roomCode
          roomId: room.code || 'default',
          roomCode: room.code || 'default',
          phase: core.phase,
          occupiedSeats: seats.filter(Boolean).length,
          connectedSeats: seats.filter((s) => s && s.ws).length,
          isFull: seats.every((s) => s),
          dealer: core.dealer,
          currentTurn: core.currentTurn,
          gameOver: core.gameOver,
          wallRemaining: core.wallRemaining(),
          scores: seats.map((s) => (s ? s.score : 0)),
        };
      });
      const totalPlayers = rooms.reduce((acc, r) => acc + r.occupiedSeats, 0);
      sendJson(res, 200, { totalRooms: rooms.length, totalPlayers, rooms });
      return;
    }
    // /api/records — 战报列表 (回放功能 #2, 元信息; ?limit= 限条数, 默认 100 上限 500)
    if (url === '/api/records') {
      if (!dataPlaneAuthorized(req)) return sendUnauthorized(res);
      if (recordsRateLimited(req)) {
        sendJson(res, 429, { error: 'too many requests' });
        return;
      }
      const limitRaw = new URLSearchParams((req.url || '').split('?')[1] || '').get('limit');
      const limit = Math.min(Math.max(parseInt(limitRaw || '100', 10) || 100, 1), 500);
      listGameRecords(limit)
        .then((records) => sendJson(res, 200, { records }))
        .catch(() => sendJson(res, 500, { error: 'records unavailable' }));
      return;
    }
    // /api/records/<day>/<file>.json — 单条战报全文 (replay.html 数据源)
    const recordMatch = /^\/api\/records\/(.+)\.json$/.exec(url);
    if (recordMatch) {
      if (!dataPlaneAuthorized(req)) return sendUnauthorized(res);
      // S-11: 异步读盘 + 体积上限, 避免异常大战报阻塞事件循环 (readGameRecord 内部校验)。
      const rec = await readGameRecord(recordMatch[1] + '.json');
      if (!rec) {
        sendJson(res, 404, { error: 'record not found' });
        return;
      }
      sendJson(res, 200, rec);
      return;
    }
    deps.next(req, res);
  };
}

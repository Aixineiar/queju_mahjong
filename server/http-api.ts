// ============================================================
// server/http-api.ts — HTTP 接口层
// ============================================================
// 优先匹配 /health /metrics /api/rooms 三个端点, 其余交由下一层
// (静态文件服务) 处理。数据全部来自权威状态 (GameCore + 座位表),
// 与 WebSocket 端看到的是同一份。
// ------------------------------------------------------------
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GameCore } from '../lib/game-core.ts';
import type { Seat } from './types.ts';

export interface HttpApiDeps {
  /** 一局状态机 (装配后可用) */
  getCore: () => GameCore;
  /** 座位表 (房间权威状态) */
  getSeats: () => (Seat | null)[];
  /** 当前 WebSocket 连接总数 */
  getTotalConnections: () => number;
  /** 服务器版本号 (/health 输出) */
  serverVersion: string;
  /** 未命中 API 端点时交给静态文件服务 */
  next: (req: IncomingMessage, res: ServerResponse) => void;
}

export function createHttpApiHandler(deps: HttpApiDeps): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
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
    // /api/rooms — 房间状态监控 (单房间, 数据来自权威状态)
    if (url === '/api/rooms') {
      const core = deps.getCore();
      const seats = deps.getSeats();
      const room = {
        roomId: 'default',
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
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ totalRooms: 1, totalPlayers: room.occupiedSeats, rooms: [room] }, null, 2));
      return;
    }
    deps.next(req, res);
  };
}

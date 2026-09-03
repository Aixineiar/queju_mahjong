// ============================================================
// 雀局 · 联机麻将 — 服务器装配层 — TypeScript
// ============================================================
// server.ts 只做装配与进程生命周期, 业务分散在 server/ 各模块:
//   server/room.ts         房间状态机 (座位/广播/占座三分支/重连状态)
//   server/protocol.ts     C→S 协议分发 (JOIN/DISCARD/CLAIM/…)
//   server/connections.ts  WebSocket 连接生命周期 (心跳/准入/断线兜底)
//   server/timers.ts       防挂机自动代打定时器
//   server/http-api.ts     /health /metrics /api/rooms
//   server/seat-auth.ts    座位令牌鉴权
//   server/scheduler.ts    TIMING 常量与 tick 压缩
//   server/security.ts     鉴权/限流/文本清洗
//   server/static.ts       静态文件服务
//   server/stats.ts        计分持久化
// 一局流程本体在 lib/game-core.ts (GameCore), 与单机引擎共用;
// 本文件把 GameHost 适配器 (WebSocket I/O + 定时器 + 座位计分) 注入进去。
// ------------------------------------------------------------
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { PHASE, MSG, DICE_ORDER } from './public/proto/protocol.mjs';
import {
  GameCore,
  buildDeck,
  playerOrderOf,
  type GameHost,
  type GameProtocol,
  type GameTiming,
} from './lib/game-core.ts';
import { buildTestDeck } from './server/test-deck.ts';
import { createServeStatic } from './server/static.ts';
import { logger } from './server/logger.ts';
import { sanitizeText, originAllowed } from './server/security.ts';
import { TIMING, tick, TEST_MODE, MANUAL_TEST } from './server/scheduler.ts';
import { createRoom } from './server/room.ts';
import { createProtocol } from './server/protocol.ts';
import { setupConnections } from './server/connections.ts';
import { createAutoTimers } from './server/timers.ts';
import { createHttpApiHandler } from './server/http-api.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT: number = parseInt(process.env.PORT || '8080', 10);
const SERVER_VERSION = '2.3.0';

// 检测 node_modules 是否存在 (开发模式统一三方库来源)
// 若存在, game.html 的 importmap 改写为 /node_modules/..., 与 Vite (npm run dev) 一致
// 若不存在 (离线部署), 回退到 /vendor/...
const HAS_NODE_MODULES = fs.existsSync(path.join(__dirname, 'node_modules', 'three'));

// ---------------- 静态文件服务 ----------------
const PUBLIC_DIR = path.join(__dirname, 'public');
const VENDOR_DIR = path.join(__dirname, 'vendor');
const DIST_DIR = path.join(__dirname, 'dist');
const NODE_MODULES_DIR = path.join(__dirname, 'node_modules');
// 项目根 lib/ 目录 — 单人模式 engine.ts import '/lib/*.ts' 时,
// server/static.ts 从此处读取并 esbuild 转译 (dev + prod 均生效)
const LIB_DIR = path.join(__dirname, 'lib');
const serveStaticHandler = createServeStatic({
  publicDir: PUBLIC_DIR,
  vendorDir: VENDOR_DIR,
  distDir: DIST_DIR,
  nodeModulesDir: NODE_MODULES_DIR,
  libDir: LIB_DIR,
  testMode: TEST_MODE,
  manualTest: MANUAL_TEST,
  hasNodeModules: HAS_NODE_MODULES,
});

// ---------------- 房间 / 一局状态机 装配 ----------------
// room.core 晚绑定: GameCore 构造需要 room.broadcast, 而 broadcast
// 不依赖 core, 无循环 (见 server/room.ts 头注释)。
const room = createRoom();

// 防挂机定时器: core 经 getter 晚绑定 (GameCore 构造时 host 即需 clearAutoTimers)
const autoTimers = createAutoTimers(() => core);

const SERVER_PROTOCOL: GameProtocol = { PHASE, MSG, DICE_ORDER };
const SERVER_TIMING: GameTiming = {
  diceAnim: TIMING.diceAnim,
  claimWindow: TIMING.claimWindow,
  turnDelay: TIMING.turnDelay,
  dealStep: TIMING.dealStep,
  // 测试模式发牌步进。tick() 会把 55ms 压到 min(ms,20)=20ms, 这里沿用原节奏 40ms
  dealStepFast: 40,
};

const serverHost: GameHost = {
  proto: SERVER_PROTOCOL,
  timing: SERVER_TIMING,
  testMode: TEST_MODE,

  // --- 座位查询与计分 ---
  isOccupied: (seat) => !!room.seats[seat],
  seatName: (seat) => room.seats[seat]?.name ?? '',
  getScore: (seat) => room.seats[seat]?.score ?? 0,
  addScore: (seat, delta) => {
    if (room.seats[seat]) room.seats[seat]!.score += delta;
  },
  getDealerWins: (seat) => room.seats[seat]?.consecutiveDealerWins ?? 0,
  addDealerWin: (seat) => {
    if (room.seats[seat]) room.seats[seat]!.consecutiveDealerWins += 1;
  },
  clearDealerWins: (seat) => {
    if (room.seats[seat]) room.seats[seat]!.consecutiveDealerWins = 0;
  },

  // --- 消息出口 ---
  broadcast: (msg) => room.broadcast(msg),
  broadcastRoom: () => room.broadcastRoom(),
  sendToSeat: (seat, msg) => room.send(room.seats[seat]?.ws ?? null, msg),
  // 发牌/摸牌按接收者过滤: 自己看牌面, 他人只看背面 (防作弊)
  sendTileToAll: (ownerSeat, build) => {
    for (let s = 0; s < 4; s++) {
      const seatObj = room.seats[s];
      if (!seatObj || !seatObj.ws || seatObj.ws.readyState !== seatObj.ws.OPEN) continue;
      room.send(seatObj.ws, build(s === ownerSeat));
    }
  },
  offerClaim: (seat, tile, fromSeat, options, deadline) => {
    const seatObj = room.seats[seat];
    if (seatObj) room.send(seatObj.ws, { type: MSG.CLAIM_OFFER, tile, fromSeat, options, deadline });
  },
  offerSelfOptions: (seat, opts) => {
    const seatObj = room.seats[seat];
    if (seatObj) room.send(seatObj.ws, { type: MSG.SELF_OPTIONS, ...opts });
  },

  // --- 定时器 ---
  schedule: (fn, ms) => tick(fn, ms),
  cancel: (handle) => {
    if (handle) clearTimeout(handle as NodeJS.Timeout);
  },
  clearAutoTimers: autoTimers.clearAutoTimers,
  scheduleActionTimer: autoTimers.scheduleActionTimer,
  scheduleDiceTimer: autoTimers.scheduleDiceTimer,
  scheduleDealTimer: autoTimers.scheduleDealTimer,

  // --- 日志 ---
  log: (level, tag, msg, meta) => logger[level](tag, msg, meta),

  // --- 生命周期 ---
  onRoundReset: () => {
    room.restartReady.clear();
    room.winBc.snapshot = null;
  },
  // 胡牌/流局结算后立即落盘, 防止后续清座时丢失各家累计计分
  persistStats: () => room.saveAllSeatStats(),

  // --- 测试牌堆 (仅 TEST_DEAL 走这条路) ---
  buildTestDeck,
};

const core = new GameCore(serverHost);
room.core = core; // 晚绑定完成

// ---------------- HTTP / WebSocket 装配 ----------------
const httpHandler = createHttpApiHandler({
  getCore: () => core,
  getSeats: () => room.seats,
  getTotalConnections: () => connections.totalConnections(),
  serverVersion: SERVER_VERSION,
  next: serveStaticHandler,
});
const server = http.createServer(httpHandler);

// 协议层 + 连接层; 连接层经 room.handleMessage 进协议层 (只认识 Room)
const protocol = createProtocol(room, autoTimers);
room.handleMessage = protocol.handleMessage;
const connections = setupConnections(server, { room });
// 玩家重连成功后取消全员断线兜底定时器 (connections 层持有)
room.onSeatResumed = () => connections.checkAllDisconnected();

// ---------------- 局域网 IP 提示 ----------------
function lanIPs(): string[] {
  const ifaces = os.networkInterfaces();
  const out: string[] = [];
  for (const name of Object.keys(ifaces)) {
    const list = ifaces[name];
    if (!list) continue;
    for (const it of list) {
      if (it.family === 'IPv4' && !it.internal) out.push(it.address);
    }
  }
  return out;
}

// ---------------- 启动 ----------------
// 仅当 server.ts 是主入口时启动服务器 (作为测试 import 时不启动)
// 例外: Vite dev 插件通过 import('./server.ts') 动态导入时, 用 START_SERVER=1 强制启动
const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === __filename;
const forceStart = process.env.START_SERVER === '1';
if (isMainModule || forceStart) {
  // 生产模式检查 dist/ 必须存在, 否则拒绝启动 (避免意外回退 dev 模式暴露 testDealBtn)
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.join(__dirname, 'dist');
    if (!fs.existsSync(distDir) || !fs.existsSync(path.join(distDir, 'game.html'))) {
      console.error('\n  [FATAL] 生产模式 (NODE_ENV=production) 但 dist/ 不存在或不完整');
      console.error('  请先执行: npm run build');
      console.error('  或检查 dist/game.html 是否存在\n');
      process.exit(1);
    }
  }
  // 双栈监听 (不指定 host), 兼容 IPv4 + IPv6
  // 避免某些系统 ::1 localhost 优先导致 ws://localhost ECONNREFUSED
  server.listen(PORT, () => {
    console.log('\n  雀局 · 联机麻将服务器已启动');
    console.log('  ────────────────────────────────────');
    console.log('  本机:   http://localhost:' + PORT);
    for (const ip of lanIPs()) {
      console.log('  局域网: http://' + ip + ':' + PORT);
    }
    console.log('  ────────────────────────────────────');
    console.log('  让其他玩家用「局域网」地址打开浏览器\n');
    logger.info('server', '服务器已启动', { port: PORT, logLevel: process.env.LOG_LEVEL || 'info' });
  });
  connections.startHeartbeat();
}

// ---------------- Graceful Shutdown ----------------
// 收到 SIGTERM/SIGINT 时: 停止接受新连接, 广播关闭通知, 等连接 drain 后退出
let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('server', '收到 ' + signal + ', 准备关闭');

  // 通知所有客户端 (用 ERROR 代替专用 SHUTDOWN 协议, 客户端 showError)
  room.broadcast({ type: MSG.ERROR, msg: '服务器即将关闭' });

  // 给客户端 2s 收到通知 (移动网络需要更长), 然后强制断开所有连接
  // 测试模式下压缩到 50ms
  tick(() => {
    for (const s of room.seats) {
      if (s && s.ws && s.ws.readyState === s.ws.OPEN) {
        try {
          s.ws.close();
        } catch {
          /* 忽略 */
        }
      }
    }
    server.close(() => {
      logger.info('server', '已关闭');
      process.exit(0);
    });
    tick(() => process.exit(0), 2000);
  }, 2000);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
// 致命错误后必须退出: 进程状态可能已损坏, 继续服务风险高
// 配合进程管理器 (pm2/systemd/k8s) 自动重启
process.on('uncaughtException', (err) => {
  logger.error('fatal', 'uncaughtException, 准备退出', { err: err.message, stack: err.stack });
  setTimeout(() => process.exit(1), 1000);
});
// unhandledRejection 不退出: 单个请求的异步异常不应该让整个服务器下线
// (一条畸形请求就能打挂全服)。请求级异常应在各自 try/catch 内消化,
// 这里只记录并继续服务。真正状态损坏的同步异常仍由 uncaughtException 处理。
process.on('unhandledRejection', (reason) => {
  logger.error('unhandledRejection', '已记录, 进程继续运行', {
    reason: reason instanceof Error ? { err: reason.message, stack: reason.stack } : String(reason),
  });
});

// 导出内部函数供单元测试 (导出绑定的 room 实例方法,
// 保证测试操作的状态与装配实例是同一份。
// room 的方法内部引用闭包变量 room 而非 this, 取函数引用即安全)
const buildReconnectState = room.buildReconnectState;
const resetRoundState = room.resetRoundState;
const getState = room.getState;
const drawForSeat = room.drawForSeat;

export {
  buildDeck,
  buildTestDeck,
  buildReconnectState,
  sanitizeText,
  originAllowed,
  playerOrderOf,
  resetRoundState,
  getState,
  // 供回归测试验证牌墙头尾游标不交叉 (杠后摸牌不发出重复牌)
  drawForSeat,
};

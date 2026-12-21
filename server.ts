// ============================================================
// 雀局 · 联机麻将 — 服务器装配层 — TypeScript
// ============================================================
// server.ts 只做装配与进程生命周期, 业务分散在 server/ 各模块:
//   server/room-registry.ts        房间码注册表 (多房间; '' = 默认房间)
//   server/room.ts         房间状态机 (座位/广播/占座分支/重连/顶替)
//   server/protocol.ts     C→S 协议分发 (JOIN/DISCARD/CLAIM/…)
//   server/connections.ts  WebSocket 连接生命周期 (心跳/准入/断线兜底)
//   server/timers.ts       防挂机自动代打定时器 (每房间独立)
//   server/http-api.ts     /health /metrics /api/rooms
//   server/records.ts      对局结算战报落盘
//   server/seat-auth.ts    座位令牌鉴权
//   server/scheduler.ts    TIMING 常量与 tick 压缩
//   server/security.ts     鉴权/限流/文本清洗
//   server/static.ts       静态文件服务
//   server/stats.ts        计分持久化
// 一局流程本体在 lib/game-core.ts (GameCore), 与单机引擎共用;
// assembleRoom() 把 GameHost 适配器 (WebSocket I/O + 定时器 + 座位计分)
// 注入进去, 每个房间一份完全独立的 GameCore/protocol/timers 实例。
// ------------------------------------------------------------
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PHASE, MSG, DICE_ORDER } from './public/proto/protocol.mjs';
import {
  GameCore,
  buildDeck,
  playerOrderOf,
  selfOptionsTimeFields,
  type GameHost,
  type GameProtocol,
  type GameRules,
  type GameTiming,
} from './lib/game-core.ts';
import { buildTestDeck } from './test/harness/test-deck.ts';
import { createServeStatic } from './server/static.ts';
import { logger } from './server/logger.ts';
import { sanitizeText, originAllowed, detectLanIPs, computeAllowedOrigins } from './server/security.ts';
import { TIMING, tick, TEST_MODE, MANUAL_TEST } from './server/scheduler.ts';
import { createRoom, type Room } from './server/room.ts';
import { createProtocol } from './server/protocol.ts';
import { setupConnections } from './server/connections.ts';
import { createAutoTimers, type AutoTimers } from './server/timers.ts';
import { createHttpApiHandler } from './server/http-api.ts';
import {
  DEFAULT_ROOM_CODE,
  registerRoom,
  getRoom,
  allRooms,
  removeRoom,
  normalizeRoomCode,
} from './server/room-registry.ts';
import { writeGameRecord } from './server/records.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT: number = parseInt(process.env.PORT || '8080', 10);
const SERVER_VERSION = '2.4.3';

// ---------------- 静态文件服务 ----------------
const PUBLIC_DIR = path.join(__dirname, 'public');
const DIST_DIR = path.join(__dirname, 'dist');
const NODE_MODULES_DIR = path.join(__dirname, 'node_modules');
// 项目根 lib/ 目录 — 单人模式 engine.ts import '/lib/*.ts' 时,
// server/static.ts 从此处读取并 esbuild 转译 (dev + prod 均生效)
const LIB_DIR = path.join(__dirname, 'lib');
const serveStaticHandler = createServeStatic({
  publicDir: PUBLIC_DIR,
  distDir: DIST_DIR,
  nodeModulesDir: NODE_MODULES_DIR,
  libDir: LIB_DIR,
  testMode: TEST_MODE,
  manualTest: MANUAL_TEST,
});

// ---------------- 可配置规则开关 (审计附录新功能 #5) ----------------
// 多个审计发现 (P0-#1 自摸计分语义 / P1-#2 连庄 / P2-#2 罚分取整) 的本质
// 是「规则语义未参数化」。环境变量装配一次, 全部房间共享同一套语义;
// 单机引擎用 lib 内默认值 (与这里的默认一致), 两端不漂移。
function loadRules(): GameRules {
  const pay = (process.env.RULE_SELF_DRAW_PAY || 'all').trim().toLowerCase();
  const cont = (process.env.RULE_DEALER_CONTINUE || '').trim().toLowerCase();
  const rnd = (process.env.RULE_DRAW_PENALTY || 'remainder-dealer').trim().toLowerCase();
  return {
    // 自摸结算: 'all'=三家各付全额 (传统, 默认); 'split'=三家共付总额
    selfDrawPay: pay === 'split' ? 'split' : 'all',
    // 连庄: '0'/'false' 关闭 (每局投骰定庄); 其余值启用 (默认)
    dealerContinue: !(cont === '0' || cont === 'false'),
    // 流局罚分取整: 'round'=四舍五入; 其余值=余数归庄家 (默认, 国标惯例)
    drawPenaltyRounding: rnd === 'round' ? 'round' : 'remainder-dealer',
  };
}
const SERVER_RULES: GameRules = loadRules();

// ---------------- 房间 / 一局状态机 装配 ----------------
// 每个房间一份独立实例族: Room + AutoTimers + GameCore(host) + protocol。
// room.core 晚绑定: GameCore 构造需要 room.broadcast, 而 broadcast
// 不依赖 core, 无循环 (见 server/room.ts 头注释)。
// connections.onSeatResumed 由装配回调补挂 (见下方 setupConnections 之后)。
function assembleRoom(code: string): Room {
  const room = createRoom(code);

  // 防挂机定时器: core 经 getter 晚绑定 (GameCore 构造时 host 即需 clearAutoTimers)
  const autoTimers: AutoTimers = createAutoTimers(() => room.core);

  const SERVER_PROTOCOL: GameProtocol = { PHASE, MSG, DICE_ORDER };
  const SERVER_TIMING: GameTiming = {
    diceAnim: TIMING.diceAnim,
    claimWindow: TIMING.claimWindow,
    turnDelay: TIMING.turnDelay,
    dealStep: TIMING.dealStep,
    // 测试模式发牌步进。tick() 会把 55ms 压到 min(ms,20)=20ms, 这里沿用原节奏 40ms
    dealStepFast: 40,
    turnTimeout: TIMING.turnTimeout,
  };

  const serverHost: GameHost = {
    proto: SERVER_PROTOCOL,
    timing: SERVER_TIMING,
    testMode: TEST_MODE,
    rules: SERVER_RULES,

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
      if (seatObj)
        room.send(seatObj.ws, {
          type: MSG.CLAIM_OFFER,
          tile,
          fromSeat,
          options,
          deadline,
          // 权威剩余毫秒 (发送时刻): 客户端用收到消息时的本地单调时钟 + remainingMs 计时,
          // 不再用客户端墙钟减服务端绝对 deadline (UI-01 时钟偏移)。
          remainingMs: Math.max(0, deadline - Date.now()),
        });
    },
    offerSelfOptions: (seat, opts, deadline) => {
      const seatObj = room.seats[seat];
      if (seatObj) {
        room.send(seatObj.ws, {
          type: MSG.SELF_OPTIONS,
          ...opts,
          // NEW-002: dl<=0 (无 turnTimeout 的假设配置) 时省略 remainingMs, 只留 deadline:0
          ...selfOptionsTimeFields(deadline),
        });
      }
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

    // --- 对局结算战报落盘 (审计附录新功能 #4) ---
    // seq 广播已具备完整回放数据源; WIN_BC 快照含手牌/副露/番型明细/各家总分,
    // 加上房间/规则元数据后即为可仲裁的 JSON 战报。
    onRoundEnd: (reason) => {
      try {
        const core = room.core;
        writeGameRecord({
          room: room.code || 'default',
          reason,
          endedAt: Date.now(),
          // 复盘归属: 战报需能对应到产生它的代码版本
          version: SERVER_VERSION,
          rules: SERVER_RULES,
          meta: core.roundMeta(),
          dealer: core.dealer,
          currentTurn: core.currentTurn,
          wallRemaining: core.wallRemaining(),
          handCounts: core.handCounts.map((n) => n),
          players: [0, 1, 2, 3].map((s) => ({
            seat: s,
            name: room.seats[s]?.name ?? null,
            connected: !!room.seats[s]?.ws,
            score: room.seats[s]?.score ?? 0,
          })),
          lastWinBc: room.winBc.snapshot,
        });
      } catch {
        /* 战报落盘失败不影响游戏 */
      }
    },

    // --- 测试牌堆 (仅 TEST_DEAL 走这条路) ---
    buildTestDeck,
  };

  room.core = new GameCore(serverHost);

  // 协议层 (每房间一份, handlers 闭包绑定本房间)
  const protocol = createProtocol(room, autoTimers);
  room.handleMessage = protocol.handleMessage;

  registerRoom(room);
  return room;
}

// 默认房间 (''): 兼容一切不带 room 参数的旧客户端与测试脚本
const room = assembleRoom(DEFAULT_ROOM_CODE);

// ---------------- HTTP / WebSocket 装配 ----------------
const httpHandler = createHttpApiHandler({
  getCore: () => room.core,
  getSeats: () => room.seats,
  getTotalConnections: () => connections.totalConnections(),
  getRooms: () => allRooms(),
  serverVersion: SERVER_VERSION,
  next: serveStaticHandler,
});
const server = http.createServer(httpHandler);

// 连接层: 按房间码绑定连接 → 房间; 心跳/兜底/清扫覆盖全部房间
const connections = setupConnections(server, {
  getOrCreateRoom(code: string) {
    const normalized = normalizeRoomCode(code);
    let r = getRoom(normalized);
    if (!r) {
      r = assembleRoom(normalized);
      // 玩家重连成功后取消该房间全员断线兜底定时器 (闭包在连接建立后才触发)
      r.onSeatResumed = () => connections.checkAllDisconnected(r!);
    }
    return r;
  },
  allRooms,
  removeRoom,
});
// 默认房间同样挂接 (上面循环只在装配完成后运行一次, 覆盖已存在房间)
for (const r of allRooms()) {
  r.onSeatResumed = () => connections.checkAllDisconnected(r);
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
    for (const ip of detectLanIPs()) {
      console.log('  局域网: http://' + ip + ':' + PORT);
    }
    console.log('  ────────────────────────────────────');
    console.log('  让其他玩家用「局域网」地址打开浏览器');
    console.log('  允许来源: ' + computeAllowedOrigins().join(', '));
    console.log('');
    logger.info('server', '服务器已启动', {
      port: PORT,
      logLevel: process.env.LOG_LEVEL || 'info',
      rules: SERVER_RULES,
    });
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

  // 通知所有房间的客户端 (用 ERROR 代替专用 SHUTDOWN 协议, 客户端 showError)
  for (const r of allRooms()) {
    r.broadcast({ type: MSG.ERROR, msg: '服务器即将关闭' });
  }

  // 给客户端 2s 收到通知 (移动网络需要更长), 然后强制断开所有连接
  // 测试模式下压缩到 50ms。S-08: 关闭范围覆盖 wss.clients 全部连接 ——
  // 不仅是已入座的 seat WS, 还包括尚未 JOIN 的 pre-JOIN 连接, 避免残留连接拖到 2s 兜底退出。
  tick(() => {
    for (const ws of connections.wss.clients) {
      if (ws && ws.readyState === ws.OPEN) {
        try {
          ws.close();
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

// 导出内部函数供单元测试 (导出绑定的默认房间实例方法,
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

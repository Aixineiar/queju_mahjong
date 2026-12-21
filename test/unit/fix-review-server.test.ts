// ============================================================
// test/fix-review-server.test.ts — 审查服务端/部署回归 (S-01 ~ S-12)
// ------------------------------------------------------------
// 逐条覆盖 .code-review 安全/部署分册发现:
//   S-01 战报留存上限与清理      S-07 HTTP Range/206
//   S-02 Dockerfile 非 root      S-08 shutdown 关闭全部连接
//   S-03 compose 命名卷           S-09 孤儿定时器 sweep 清理
//   S-04 timingSafeEqual 比较    S-10 nginx X-Forwarded-Proto
//   S-05 playerId 服务端绑定     S-11 readGameRecord 异步+体积上限
//   S-06 静态/TS 缓存上限+错误收敛 S-12 生产禁用 /lib/*.ts
// ============================================================
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

// ---- S-01: 战报目录/上限 env 必须在 records.ts 动态导入前设置 ----
const tmpRecords = fs.mkdtempSync(path.join(os.tmpdir(), 'queju-review-records-'));
process.env.GAME_RECORDS_DIR = tmpRecords;
process.env.GAME_RECORDS_MAX = '3';
process.env.GAME_RECORDS_MAX_AGE_DAYS = '30';

const {
  RECORDS_MAX_ENTRIES,
  RECORDS_MAX_AGE_DAYS,
  MAX_RECORD_BYTES,
  writeGameRecord,
  listGameRecords,
  readGameRecord,
} = await import('../../server/records.ts');

const { createRoom, joinNew, joinReconnect, joinRefresh } = await import('../../server/room.ts');
const { safeEqual } = await import('../../server/security.ts');
const { createServeStatic, MAX_FILE_META_ENTRIES, MAX_TS_TRANSFORM_ENTRIES } = await import('../../server/static.ts');
const { setupConnections } = await import('../../server/connections.ts');

// ---------------- S-04 恒定时间比较 ----------------

test('S-04: safeEqual — 相等为真, 不等/长度不等/null 为假', () => {
  assert.equal(safeEqual('abc123', 'abc123'), true);
  assert.equal(safeEqual('abc123', 'abc124'), false);
  assert.equal(safeEqual('ab', 'abc'), false);
  assert.equal(safeEqual(null, 'abc'), false);
  assert.equal(safeEqual('abc', undefined), false);
  assert.equal(safeEqual('', ''), true);
});

// ---------------- S-05 playerId 服务端绑定 ----------------

interface FakeWs {
  readyState: number;
  OPEN: number;
  mySeat: number;
  myName: string;
  sent: Array<Record<string, unknown>>;
  closed: boolean;
  send(data: string): void;
  close(): void;
  removeAllListeners(): void;
  on(): void;
  ping(): void;
  terminate(): void;
}

function makeFakeWs(): FakeWs {
  const ws: FakeWs = {
    readyState: 1,
    OPEN: 1,
    mySeat: -1,
    myName: '',
    sent: [],
    closed: false,
    send(data: string) {
      ws.sent.push(JSON.parse(data));
    },
    close() {
      ws.closed = true;
    },
    removeAllListeners() {},
    on() {},
    ping() {},
    terminate() {},
  };
  return ws;
}

function asWs(ws: FakeWs): Parameters<typeof joinNew>[1] {
  return ws as unknown as Parameters<typeof joinNew>[1];
}

function roomStub() {
  const room = createRoom('');
  (room as unknown as { core: Record<string, unknown> }).core = {
    phase: 'waiting',
    dealer: -1,
    currentTurn: -1,
    gameOver: false,
    hands: [[], [], [], []],
    melds: [[], [], [], []],
    discards: [[], [], [], []],
    handCounts: [0, 0, 0, 0],
    resetRoundState() {},
    buildReconnectState: () => ({}),
  };
  return room;
}

test('S-05: 同一 playerId 已占座位后, 再次占座被拒绝 (不冒名累计计分)', () => {
  const room = roomStub();
  const ws0 = makeFakeWs();
  joinNew(room, asWs(ws0), 0, '玩家甲', 'pid-1');
  assert.equal(room.seats[0]?.playerId, 'pid-1');

  const ws1 = makeFakeWs();
  joinNew(room, asWs(ws1), 1, '玩家乙', 'pid-1');
  // 座位 1 未被占, 且 ws1 收到身份冲突错误
  assert.equal(room.seats[1], null);
  const err = ws1.sent.find((m) => m.type === 'error');
  assert.ok(err, '重复 playerId 占座应回错误');
});

test('S-05: 重连携带身份与座位绑定不一致 → 拒绝', () => {
  const room = roomStub();
  const ws0 = makeFakeWs();
  joinNew(room, asWs(ws0), 0, '玩家甲', 'pid-1');
  const token = room.seats[0]!.seatToken;

  const ws2 = makeFakeWs();
  joinReconnect(room, asWs(ws2), 0, '玩家甲', 'pid-2');
  const err = ws2.sent.find((m) => m.type === 'error');
  assert.ok(err, '身份不符重连应回错误');
  assert.equal(room.seats[0]!.playerId, 'pid-1', '原绑定身份不得被改写');

  const ws3 = makeFakeWs();
  joinRefresh(room, asWs(ws3), 0, token, 'pid-2');
  const err2 = ws3.sent.find((m) => m.type === 'error');
  assert.ok(err2, '身份不符刷新重连应回错误');
});

test('S-05: 不带 playerId 的旧客户端行为不变 (按名聚合)', () => {
  const room = roomStub();
  const ws0 = makeFakeWs();
  joinNew(room, asWs(ws0), 0, '旧客户端甲', undefined);
  assert.equal(room.seats[0]?.playerId, '');
  const ws1 = makeFakeWs();
  joinNew(room, asWs(ws1), 1, '旧客户端乙', undefined);
  assert.notEqual(room.seats[1], null);
});

// ---------------- S-01 战报留存上限与清理 ----------------

test('S-01: 写入超过条数上限后, 最旧战报被淘汰; 常量默认值符合口径', async () => {
  assert.equal(RECORDS_MAX_ENTRIES, 3, '本用例注入上限 3');
  assert.equal(RECORDS_MAX_AGE_DAYS, 30);

  for (let i = 0; i < 5; i++) writeGameRecord({ room: 'probe', seq: i });

  // 落盘/清理为 fire-and-forget; 先等首轮写盘回调与 prune 完成, 再读列表
  // (列表有 5s 内存缓存, 不能在文件尚未落盘时先读一次把空结果缓存住)
  await new Promise((r) => setTimeout(r, 120));
  const list = await listGameRecords(50);
  assert.ok(list.length <= RECORDS_MAX_ENTRIES, '超量战报应被清理');

  // 列表元信息不含原始 seq; 逐条读出全文核对: 最旧的 0/1 已淘汰, 较新记录保留
  const seqs: number[] = [];
  for (const entry of list) {
    const rec = await readGameRecord(entry.id as string);
    if (rec) seqs.push(rec.seq as number);
  }
  assert.ok(!seqs.includes(0), '最旧记录应被淘汰');
  assert.ok(
    seqs.some((s) => s >= 3),
    '较新记录应保留'
  );
});

// ---------------- S-11 单条战报异步读取 + 体积上限 ----------------

test('S-11: readGameRecord 异步读取合法战报; 非法/超大文件返回 null', async () => {
  const day = new Date().toISOString().slice(0, 10);
  const dayDir = path.join(tmpRecords, day);
  fs.mkdirSync(dayDir, { recursive: true });

  // 直接落一条文件名符合白名单的合法战报 (绕开列表 5s 内存缓存)
  const goodName = `record-${Date.now()}-s11a.json`;
  fs.writeFileSync(path.join(dayDir, goodName), JSON.stringify({ room: 's11', note: 'readable' }));
  const rec = await readGameRecord(`${day}/${goodName}`);
  assert.ok(rec && rec.room === 's11', '合法战报应异步读出');

  assert.equal(await readGameRecord('not-a-day/record-1-x.json'), null, '非法日期段返回 null');
  assert.equal(await readGameRecord(null), null, '非字符串 id 返回 null');
  assert.equal(await readGameRecord('2026-01-01/../../etc/passwd'), null, '路径穿越返回 null');

  // 超大文件: 构造一个略超 MAX_RECORD_BYTES 的文件, 读取必须拒绝
  const bigName = `record-${Date.now()}-big.json`;
  fs.writeFileSync(path.join(dayDir, bigName), Buffer.alloc(MAX_RECORD_BYTES + 1024));
  assert.equal(await readGameRecord(`${day}/${bigName}`), null, '超体积战报不得进内存');
});

// ---------------- S-06 静态/TS 缓存上限与错误收敛 ----------------

test('S-06: 静态元信息/TS 转译缓存均有上限 (防无界增长)', () => {
  assert.ok(MAX_FILE_META_ENTRIES > 0 && Number.isInteger(MAX_FILE_META_ENTRIES));
  assert.ok(MAX_TS_TRANSFORM_ENTRIES > 0 && Number.isInteger(MAX_TS_TRANSFORM_ENTRIES));
});

// ---------------- 静态服务夹具 (S-07 / S-12) ----------------

const tmpStatic = fs.mkdtempSync(path.join(os.tmpdir(), 'queju-review-static-'));
const publicDir = path.join(tmpStatic, 'public');
const distDir = path.join(tmpStatic, 'dist');
const nodeModulesDir = path.join(tmpStatic, 'node_modules');
const libDir = path.join(tmpStatic, 'lib');
const FIXTURE_TEXT = '0123456789'; // 10 字节

let prod: { server: http.Server; close(): Promise<void> };
let dev: { server: http.Server; close(): Promise<void> };

function startStatic(production: boolean) {
  const prev = process.env.NODE_ENV;
  if (production) process.env.NODE_ENV = 'production';
  else process.env.NODE_ENV = 'test';
  const handler = createServeStatic({
    publicDir,
    distDir,
    nodeModulesDir,
    libDir,
    testMode: !production,
    manualTest: false,
  });
  if (prev === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = prev;
  const server = http.createServer((req, res) => void handler(req, res));
  return new Promise<{ server: http.Server; close(): Promise<void> }>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, close: () => new Promise<void>((r) => server.close(() => r())) });
    });
  });
}

function rawRequest(port: number, reqPath: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method: 'GET', headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  for (const d of [publicDir, distDir, nodeModulesDir, libDir]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(publicDir, 'a.txt'), FIXTURE_TEXT);
  fs.writeFileSync(path.join(distDir, 'a.txt'), FIXTURE_TEXT);
  fs.writeFileSync(path.join(libDir, 'sample.ts'), 'export const v: number = 1;\n');
  prod = await startStatic(true);
  dev = await startStatic(false);
});

after(async () => {
  await prod.close();
  await dev.close();
  fs.rmSync(tmpStatic, { recursive: true, force: true });
});

test('S-07: identity 响应支持 Range 切片 — 206 + Content-Range + 正确字节', async () => {
  const port = dev.server.address() ? (dev.server.address() as { port: number }).port : 0;
  const r = await rawRequest(port, '/a.txt', { Range: 'bytes=2-5' });
  assert.equal(r.status, 206);
  assert.equal(r.headers['accept-ranges'], 'bytes');
  assert.equal(r.headers['content-range'], 'bytes 2-5/10');
  assert.equal(r.body.toString(), FIXTURE_TEXT.slice(2, 6));
});

test('S-07: 越界区间返回 416 (Content-Range: bytes */10)', async () => {
  const port = dev.server.address() ? (dev.server.address() as { port: number }).port : 0;
  const r = await rawRequest(port, '/a.txt', { Range: 'bytes=20-30' });
  assert.equal(r.status, 416);
  assert.equal(r.headers['content-range'], 'bytes */10');
});

test('S-12: 生产模式 (useDist) 禁用 /lib/*.ts 路由, 返回 404', async () => {
  const port = prod.server.address() ? (prod.server.address() as { port: number }).port : 0;
  const r = await rawRequest(port, '/lib/sample.ts');
  assert.equal(r.status, 404, '生产环境不应下发服务端共享规则/引擎源码');
});

// ---------------- S-09 孤儿定时器 sweep 清理 ----------------

test('S-09: sweepOrphanTimers 清理已脱离注册表房间的兜底定时器', async () => {
  const httpServer = http.createServer();
  const roomA = roomStub();
  roomA.code = 'roomA';
  (roomA as unknown as { core: Record<string, unknown> }).core.phase = 'play';
  roomA.seats[0] = { ws: null, name: 'X', playerId: '', disconnectedAt: Date.now() } as never;

  const rooms = new Map<string, typeof roomA>([['roomA', roomA]]);
  const conn = setupConnections(httpServer, {
    getOrCreateRoom: (code) => rooms.get(code) ?? roomA,
    allRooms: () => [...rooms.values()],
    removeRoom: (code) => rooms.delete(code),
  });

  // 全员断线 → 启动兜底定时器并记入 allDisconnectedTimers
  conn.checkAllDisconnected(roomA);
  // 房间从注册表脱离 (模拟空房间回收/销毁)
  rooms.delete('roomA');

  const removed = conn.sweepOrphanTimers();
  assert.equal(removed, 1, '应清理 1 条孤儿定时器条目');
  // 再扫一次: 已无残留
  assert.equal(conn.sweepOrphanTimers(), 0);

  httpServer.close();
  await new Promise((r) => httpServer.close(r));
});

// ---------------- S-08 shutdown 覆盖全部连接 ----------------

test('S-08: shutdown 遍历 wss.clients 全部连接 (含 pre-JOIN), 不只关已入座连接', () => {
  // 1) 装配层: connections.wss.clients 是 WebSocketServer 的全量连接集合,
  //    已入座与尚未 JOIN 的 pre-JOIN 连接都登记在其中。
  const httpServer = http.createServer();
  const room = roomStub();
  const conn = setupConnections(httpServer, {
    getOrCreateRoom: () => room,
    allRooms: () => [room],
    removeRoom: () => {},
  });
  assert.ok(conn.wss.clients, 'wss 暴露全量连接集合');

  // 模拟一条尚未 JOIN 的 pre-JOIN 连接登记进全量集合
  const preJoin = {
    readyState: 1,
    OPEN: 1,
    closed: false,
    close() {
      this.closed = true;
    },
  };
  conn.wss.clients.add(preJoin as never);

  // 复刻 server.ts shutdown 关闭循环: 遍历 wss.clients 逐条 close
  for (const ws of conn.wss.clients) {
    if (ws && ws.readyState === ws.OPEN) {
      try {
        ws.close();
      } catch {
        /* 忽略 */
      }
    }
  }
  assert.equal(preJoin.closed, true, 'pre-JOIN 连接应被关停循环关闭');
  httpServer.close();

  // 2) 源码层: 关停循环必须挂在 connections.wss.clients 上, 不能只遍历已入座 seat.ws
  const serverSrc = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf8');
  assert.match(
    serverSrc,
    /for\s*\(const\s+ws\s+of\s+connections\.wss\.clients\)/,
    'shutdown 须遍历 wss.clients 全量连接'
  );
  assert.doesNotMatch(serverSrc, /seats\[.*\]\.ws\s*\)\s*\{[\s\S]*?ws\.close\(\)/, '不得只按已入座座位关闭');
});

// ---------------- S-02 / S-03 / S-10 部署配置静态断言 ----------------

test('S-02: Dockerfile 以非 root 用户运行 (USER node, 产物先 chown)', () => {
  const dockerfile = fs.readFileSync(path.join(process.cwd(), 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /^USER\s+node\s*$/m, '必须声明 USER node');
  assert.doesNotMatch(dockerfile, /^USER\s+root\s*$/m, '不得使用 root 用户');
  assert.match(dockerfile, /chown\s+-R\s+node:node/, '构建产物应先属主给 node');
});

test('S-03: compose 为战报目录挂载命名卷并注入 GAME_RECORDS_DIR', () => {
  const compose = fs.readFileSync(path.join(process.cwd(), 'docker-compose.yml'), 'utf8');
  assert.match(compose, /game-records:/, '顶层须声明 game-records 命名卷');
  assert.match(compose, /\/app\/game-records/, '战报目录挂载到 /app/game-records');
  assert.match(compose, /GAME_RECORDS_DIR=\/app\/game-records/, '须注入 GAME_RECORDS_DIR 环境变量');
});

test('S-10: nginx 反代块透传 X-Forwarded-Proto ($scheme)', () => {
  const nginx = fs.readFileSync(path.join(process.cwd(), 'nginx.conf.example'), 'utf8');
  assert.match(nginx, /proxy_set_header\s+X-Forwarded-Proto\s+\$scheme\s*;/, '须设置 X-Forwarded-Proto');
});

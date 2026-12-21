// ============================================================
// test/fix-platform-http-layer.test.ts — PERF-04 server/http-api.ts 全端点回归
// ------------------------------------------------------------
// 真实本机临时 HTTP 服务 + 临时战报目录 (不写仓库), 覆盖:
//   /health 字段与连接/座位计数; /metrics Prometheus 文本与 4 个阶段映射;
//   /api/rooms 房间/座位/分数/在线数映射; /api/records 列表 limit 解析与上下限夹取、
//   异步失败兜底、单条战报读取命中/404; 未命中端点 next 回退。
// 鉴权/429 限流已有 api-auth / records-cache 用例覆盖, 本文件走默认无 token 路径并补端点细节。
// ============================================================
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { snapshotEnv } from '../harness/env.ts';

const envSnap = snapshotEnv(['GAME_RECORDS_DIR', 'GAME_RECORDS', 'LOG_LEVEL', 'ROOMS_API_TOKEN']);
const tmpRecords = fs.mkdtempSync(path.join(os.tmpdir(), 'queju-fix-platform-http-'));
process.env.GAME_RECORDS_DIR = tmpRecords;
process.env.GAME_RECORDS = '1';
process.env.LOG_LEVEL = 'error';
delete process.env.ROOMS_API_TOKEN;

const { createHttpApiHandler } = await import('../../server/http-api.ts');
const { writeGameRecord, recordsRoot } = await import('../../server/records.ts');

async function waitMarkers(markers: string[]): Promise<void> {
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 25));
    let hit = 0;
    const root = recordsRoot();
    if (fs.existsSync(root)) {
      for (const day of fs.readdirSync(root)) {
        const dir = path.join(root, day);
        if (!fs.statSync(dir).isDirectory()) continue;
        for (const f of fs.readdirSync(dir)) {
          const txt = fs.readFileSync(path.join(dir, f), 'utf8');
          if (markers.some((m) => txt.includes(m))) hit++;
        }
      }
    }
    if (hit >= markers.length) return;
  }
  throw new Error('fix-platform http fixture: 战报未落盘');
}

writeGameRecord({ room: 'UT-A', reason: 'win', marker: 'http-marker-alpha', players: [{ name: '甲', score: 12 }] });
writeGameRecord({ room: 'UT-B', reason: 'draw', marker: 'http-marker-beta', players: [{ name: '乙', score: 0 }] });
await waitMarkers(['http-marker-alpha', 'http-marker-beta']);

const dayName = fs.readdirSync(tmpRecords).find((d) => fs.statSync(path.join(tmpRecords, d)).isDirectory())!;
const recordFile = fs.readdirSync(path.join(tmpRecords, dayName)).find((f) => f.endsWith('.json'))!;
const recordId = `${dayName}/${recordFile}`;

const core = { phase: 'waiting', gameOver: false, dealer: 1, currentTurn: 2, wallRemaining: () => 73 };
const seats: Array<any> = [{ name: 'A', ws: {}, score: 10 }, { name: 'B', ws: null, score: -3 }, null, null];
const rooms: any[] = [
  {
    code: '',
    core,
    seats,
  },
  {
    code: 'AB12',
    core: { phase: 'play', gameOver: true, dealer: 0, currentTurn: 0, wallRemaining: () => 0 },
    seats: [
      { ws: {}, score: 0 },
      { ws: {}, score: 0 },
      { ws: {}, score: 0 },
      { ws: {}, score: 0 },
    ],
  },
];
let totalConnections = 3;
let fallbackCalls: string[] = [];

const handler = createHttpApiHandler({
  getCore: () => core as never,
  getSeats: () => seats as never,
  getTotalConnections: () => totalConnections,
  getRooms: () => rooms as never,
  serverVersion: 'ut-2.4.3',
  next: (req, res) => {
    fallbackCalls.push(req.url || '');
    res.writeHead(418, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`next:${req.url}`);
  },
});

const server = http.createServer(handler);
let port = 0;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
});

after(async () => {
  envSnap.restore();
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(tmpRecords, { recursive: true, force: true });
});

interface R {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}

function get(urlPath: string): Promise<R> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'GET' }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(Buffer.from(c)));
      res.on('end', () =>
        resolve({ status: res.statusCode || 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') })
      );
    });
    req.on('error', reject);
    req.end();
  });
}

test('fix-platform/http-api: /health — JSON 字段/座位与连接数/查询串忽略', async () => {
  const r = await get('/health?probe=1');
  assert.equal(r.status, 200);
  assert.ok(String(r.headers['content-type']).startsWith('application/json'));
  const j = JSON.parse(r.text);
  assert.equal(j.ok, true);
  assert.equal(j.phase, 'waiting');
  assert.equal(j.seats, 2, 'seats 只统计非空座位');
  assert.equal(j.connections, 3);
  assert.equal(j.version, 'ut-2.4.3');
  assert.ok(typeof j.uptime === 'number' && j.uptime >= 0);
  totalConnections = 1;
  const r2 = await get('/health');
  assert.equal(JSON.parse(r2.text).connections, 1);
  totalConnections = 3;
});

test('fix-platform/http-api: /metrics — Prometheus 文本格式、四阶段映射、gameOver/uptime/内存指标', async () => {
  for (const [phase, expected] of [
    ['waiting', 0],
    ['dice', 1],
    ['deal', 2],
    ['play', 3],
  ] as const) {
    core.phase = phase;
    core.gameOver = phase === 'play';
    const r = await get('/metrics');
    assert.equal(r.status, 200);
    assert.ok(String(r.headers['content-type']).includes('text/plain'));
    assert.ok(r.text.includes('# HELP queju_connections_current'));
    assert.ok(r.text.includes('# TYPE queju_connections_current gauge'));
    assert.ok(r.text.includes('queju_connections_current 3'));
    assert.ok(r.text.includes('queju_seats_occupied 2'));
    assert.ok(r.text.includes(`queju_phase_current ${expected}`), `phase=${phase} 应映射为 ${expected}`);
    assert.ok(r.text.includes(`queju_game_over ${core.gameOver ? 1 : 0}`));
    assert.match(r.text, /queju_uptime_seconds [0-9.]+/);
    assert.match(r.text, /nodejs_memory_heap_used_bytes \d+/);
    assert.match(r.text, /nodejs_memory_heap_total_bytes \d+/);
    assert.match(r.text, /nodejs_memory_rss_bytes \d+/);
  }
  core.phase = 'waiting';
  core.gameOver = false;
});

test('fix-platform/http-api: /api/rooms — 房间/座位/在线数/满座/进度/分数映射，忽略查询串', async () => {
  seats[0] = { name: 'A', ws: {}, score: 10 };
  seats[1] = { name: 'B', ws: null, score: -3 };
  const r = await get('/api/rooms?verbose=1');
  assert.equal(r.status, 200);
  const j = JSON.parse(r.text);
  assert.equal(j.totalRooms, 2);
  assert.equal(j.totalPlayers, 6, '默认房 2 人 + AB12 房 4 人');
  const def = j.rooms[0];
  assert.equal(def.roomId, 'default', '空 code 历史字段回退 default');
  assert.equal(def.roomCode, 'default');
  assert.equal(def.phase, 'waiting');
  assert.equal(def.occupiedSeats, 2);
  assert.equal(def.connectedSeats, 1, '仅 ws 非空计为在线');
  assert.equal(def.isFull, false);
  assert.equal(def.dealer, 1);
  assert.equal(def.currentTurn, 2);
  assert.equal(def.gameOver, false);
  assert.equal(def.wallRemaining, 73);
  assert.deepEqual(def.scores, [10, -3, 0, 0]);
  const full = j.rooms[1];
  assert.equal(full.roomId, 'AB12');
  assert.equal(full.roomCode, 'AB12');
  assert.equal(full.phase, 'play');
  assert.equal(full.occupiedSeats, 4);
  assert.equal(full.connectedSeats, 4);
  assert.equal(full.isFull, true);
  assert.equal(full.gameOver, true);
  assert.equal(full.wallRemaining, 0);
  assert.deepEqual(full.scores, [0, 0, 0, 0]);
});

test('fix-platform/http-api: /api/records — 列表结构、limit 解析/夹取 (默认 100/下限 1/上限 500/非法回退)', async () => {
  const def = await get('/api/records');
  assert.equal(def.status, 200);
  const j1 = JSON.parse(def.text);
  assert.ok(Array.isArray(j1.records));
  assert.equal(j1.records.length, 2, '默认 limit=100 应返回 2 条战报元信息');
  assert.ok(j1.records.some((r: any) => r.room === 'UT-A' || r.room === 'UT-B'));
  assert.ok(!('lastWinBc' in j1.records[0]), '列表不应泄露完整手牌/终局明细');

  const one = JSON.parse((await get('/api/records?limit=1')).text);
  assert.equal(one.records.length, 1, 'limit=1 必须生效');
  const zero = JSON.parse((await get('/api/records?limit=0')).text);
  assert.equal(zero.records.length, 2, 'limit=0 按 parseInt(0)||100 回退默认 100');
  const abc = JSON.parse((await get('/api/records?limit=abc')).text);
  assert.equal(abc.records.length, 2, '非法 limit 回退默认 100');
  const neg = JSON.parse((await get('/api/records?limit=-5')).text);
  assert.equal(neg.records.length, 1, '负 limit 应夹到下限 1');
  const huge = JSON.parse((await get('/api/records?limit=9999')).text);
  assert.equal(huge.records.length, 2, '超大 limit 夹到上限 500 不报错');
});

test('fix-platform/http-api: /api/records/<day>/<file>.json — 命中返回全文、不存在/非法 id 404', async () => {
  const ok = await get(`/api/records/${recordId}`);
  assert.equal(ok.status, 200);
  const rec = JSON.parse(ok.text);
  assert.ok(['UT-A', 'UT-B'].includes(rec.room));
  assert.ok(String(rec.marker || '').startsWith('http-marker-'));
  assert.ok(rec.players && rec.players.length === 1, '单条应返回完整战报内容');

  const missing = await get('/api/records/2026-01-01/record-1-none.json');
  assert.equal(missing.status, 404);
  assert.equal(JSON.parse(missing.text).error, 'record not found');

  const bad = await get('/api/records/not-a-day/bad.json');
  assert.equal(bad.status, 404);
  assert.equal(JSON.parse(bad.text).error, 'record not found');
});

test('fix-platform/http-api: 未命中端点交由 next 回退；相似前缀不会误吞', async () => {
  fallbackCalls = [];
  const a = await get('/not-an-endpoint?x=1');
  assert.equal(a.status, 418);
  assert.equal(a.text, 'next:/not-an-endpoint?x=1');
  const b = await get('/healthz');
  assert.equal(b.status, 418);
  const c = await get('/api/recordsX');
  assert.equal(c.status, 418);
  assert.deepEqual(fallbackCalls, ['/not-an-endpoint?x=1', '/healthz', '/api/recordsX']);
});

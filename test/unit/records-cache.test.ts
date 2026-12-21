// ============================================================
// test/records-cache.test.ts — 战报列表的异步读 + 5s 缓存 + 限流
// ------------------------------------------------------------
// /api/records 曾经在请求线程里同步读最多 100 个 JSON: 局域网内任意客户端
// 高频请求即可把事件循环占满。本用例直接对 fs.promises.readFile 计数, 断言
// "第二次列表命中缓存, 不再触盘", 以及 http-api 的 per-IP 限流生效。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpRecords = fs.mkdtempSync(path.join(os.tmpdir(), 'queju-records-cache-'));
process.env.GAME_RECORDS_DIR = tmpRecords;

// records.ts 在模块加载时读 env → 必须动态 import
const { writeGameRecord, listGameRecords } = await import('../../server/records.ts');
const { createHttpApiHandler } = await import('../../server/http-api.ts');

/** 等待异步落盘完成 (writeGameRecord 是 fire-and-forget) */
async function waitForWrite(marker: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 25));
    const day = new Date().toISOString().slice(0, 10);
    const dir = path.join(tmpRecords, day);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (fs.readFileSync(path.join(dir, f), 'utf8').includes(marker)) return;
    }
  }
  throw new Error(`战报未落盘: ${marker}`);
}

test('records: 列表第二次调用命中 5s 缓存 (不重复触盘)', async () => {
  writeGameRecord({ room: 'cache-a', reason: 'win', marker: 'cache-probe-a' });
  writeGameRecord({ room: 'cache-b', reason: 'draw', marker: 'cache-probe-b' });
  await waitForWrite('cache-probe-a');
  await waitForWrite('cache-probe-b');

  const orig = fs.promises.readFile;
  let reads = 0;
  const spied = function (this: unknown, ...args: unknown[]) {
    reads++;
    return (orig as (...a: unknown[]) => Promise<unknown>).apply(fs.promises, args);
  };
  (fs.promises as unknown as Record<string, unknown>).readFile = spied;
  try {
    const first = await listGameRecords(50);
    const readsAfterFirst = reads;
    assert.ok(readsAfterFirst > 0, '首次列表必须触盘读取');
    assert.ok(
      first.some((r) => r.room === 'cache-a'),
      '缓存列表应包含刚落的战报'
    );

    const second = await listGameRecords(50);
    assert.equal(reads, readsAfterFirst, '第二次列表不应再读文件');
    assert.deepEqual(second, first, '缓存命中结果应一致');
  } finally {
    (fs.promises as unknown as Record<string, unknown>).readFile = orig;
  }
});

test('records: 写入新战报后缓存失效 (回放页能立刻看到)', async () => {
  const before = await listGameRecords(100);
  writeGameRecord({ room: 'fresh', reason: 'win', marker: 'fresh-after-cache' });
  await waitForWrite('fresh-after-cache');
  // 在列表读取前多等一拍, 让 writeGameRecord 的回调把缓存置空
  await new Promise((r) => setTimeout(r, 50));
  const after = await listGameRecords(100);
  assert.ok(after.length >= before.length);
  assert.ok(
    after.some((r) => r.room === 'fresh'),
    '新战报应在缓存失效后出现在列表里'
  );
});

test('http-api: /api/records 返回结构不变 + per-IP 限流', async () => {
  type Res = {
    status: number;
    body: string;
    writeHead(code: number): void;
    end(body: string): void;
  };
  const makeReq = () => ({ url: '/api/records?limit=5', headers: {}, socket: { remoteAddress: '10.9.9.9' } });
  const handler = createHttpApiHandler({
    getCore: () => ({ phase: 'waiting' }) as never,
    getSeats: () => [null, null, null, null],
    getTotalConnections: () => 0,
    getRooms: () => [],
    serverVersion: 'test',
    next: () => {
      throw new Error('不应落到静态文件层');
    },
  });

  async function call(): Promise<Res> {
    let status = 0;
    let body = '';
    const res: Res = {
      status: 0,
      body: '',
      writeHead(code: number) {
        status = code;
      },
      end(chunk: string) {
        body = chunk;
      },
    };
    handler(makeReq() as never, res as never);
    // 列表走异步读盘: 轮询等待响应写出 (5s 上限, 避免并行测试负载下 500ms 太紧)
    for (let i = 0; i < 1000 && !body; i++) await new Promise((r) => setTimeout(r, 5));
    res.status = status;
    res.body = body;
    return res;
  }

  const ok = await call();
  assert.equal(ok.status, 200, '首次请求应成功');
  const parsed = JSON.parse(ok.body) as { records: unknown[] };
  assert.ok(Array.isArray(parsed.records), '响应结构必须保持 { records: [...] }');

  let saw429 = false;
  for (let i = 0; i < 70 && !saw429; i++) {
    const r = await call();
    if (r.status === 429) saw429 = true;
  }
  assert.ok(saw429, '超过 per-IP 阈值后应返回 429');
});

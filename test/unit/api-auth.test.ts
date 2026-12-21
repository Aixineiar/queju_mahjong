// ============================================================
// test/api-auth.test.ts — 数据面鉴权只接受 Authorization: Bearer
// ------------------------------------------------------------
// 查询参数 ?token= 会进入访问日志 / 浏览器历史 / Referer, 比请求头更易泄漏。
// 本用例断言: 配置 ROOMS_API_TOKEN 后, ?token= 返回 401, Bearer 正常放行。
// ROOMS_API_TOKEN 在模块加载期求值, 故先设 env 再带 cache-busting 动态 import。
// ============================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { snapshotEnv } from '../harness/env.ts';

// 快照原始值; 用例结束后还原, 避免 token 泄漏到同进程后续用例
const envSnap = snapshotEnv(['ROOMS_API_TOKEN']);
process.env.ROOMS_API_TOKEN = 'ut-secret-token';
after(() => envSnap.restore());
const { createHttpApiHandler } = await import(`../../server/http-api.ts?auth=${Date.now()}`);

interface FakeRes {
  status: number;
  body: string;
  writeHead(code: number): void;
  end(chunk: string): void;
}

function makeRes(): FakeRes {
  const res: FakeRes = {
    status: 0,
    body: '',
    writeHead(code: number) {
      res.status = code;
    },
    end(chunk: string) {
      res.body = chunk;
    },
  };
  return res;
}

function makeReq(url: string, authorization?: string) {
  return { url, headers: authorization ? { authorization } : {}, socket: { remoteAddress: '127.0.0.1' } };
}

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

async function call(req: ReturnType<typeof makeReq>): Promise<FakeRes> {
  const res = makeRes();
  handler(req as never, res as never);
  // 5s 上限: 冷缓存要读战报目录, 并行跑整套测试时磁盘/CPU 争用可能让
  // 单次读取超过 500ms; 原来的 100×5ms 太紧, 会偶发得到空 body。
  for (let i = 0; i < 1000 && !res.body; i++) await new Promise((r) => setTimeout(r, 5));
  return res;
}

test('鉴权: /api/rooms?token= 被拒 (401), Bearer 放行', async () => {
  const denied = await call(makeReq('/api/rooms?token=ut-secret-token'));
  assert.equal(denied.status, 401, '查询参数 token 不再被接受');

  const ok = await call(makeReq('/api/rooms', 'Bearer ut-secret-token'));
  assert.equal(ok.status, 200);
  assert.ok(JSON.parse(ok.body).rooms, '响应应包含 rooms');
});

test('鉴权: /api/records?token= 被拒 (401), Bearer 放行', async () => {
  const denied = await call(makeReq('/api/records?token=ut-secret-token'));
  assert.equal(denied.status, 401);

  const ok = await call(makeReq('/api/records?limit=1', 'Bearer ut-secret-token'));
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray(JSON.parse(ok.body).records));
});

test('鉴权: 错误 token 与缺失头均为 401', async () => {
  assert.equal((await call(makeReq('/api/rooms'))).status, 401);
  assert.equal((await call(makeReq('/api/rooms', 'Bearer wrong'))).status, 401);
  assert.equal((await call(makeReq('/api/records/2026-01-01/record-1-a.json'))).status, 401);
});

test('鉴权: 401 提示不再宣传 ?token=', async () => {
  const denied = await call(makeReq('/api/rooms'));
  const hint = String(JSON.parse(denied.body).hint || '');
  assert.ok(!hint.includes('?token='), `401 提示不应再引导使用 query token: ${hint}`);
  assert.ok(hint.includes('Authorization: Bearer'));
});

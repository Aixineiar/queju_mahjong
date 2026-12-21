// test/deal-idempotency.test.ts — 发牌幂等性与纯函数判定回归
// 自启服务器子进程, 避免依赖外部运行中的服务器
import { test } from 'node:test';
import assert from 'node:assert';
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import WebSocket from 'ws';

// 动态申请空闲端口, 避免固定端口 18094 与并行进程/残留服务冲突
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

const PORT = String(await freePort());
const URL = `ws://127.0.0.1:${PORT}`;
let serverProc: ChildProcess | null = null;

async function startServer() {
  serverProc = spawn('node', ['server.ts'], {
    env: { ...process.env, NODE_ENV: 'test', PORT, START_SERVER: '1' },
    stdio: 'ignore',
  });
  // 等待 health 端点就绪
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server failed to start');
}

async function stopServer() {
  if (serverProc) {
    try {
      serverProc.kill('SIGTERM');
    } catch {}
    serverProc = null;
  }
  await new Promise((r) => setTimeout(r, 200));
}

function makeClient(seat: number, name: string, token: string | null): Promise<any> {
  return new Promise((resolve) => {
    const ws = new WebSocket(URL);
    const c: any = { ws, seat, hand: [] as any[], token: null as any, dealCount: 0, dealer: undefined as any };
    ws.on('error', () => {});
    ws.on('open', () => {
      const join: any = { type: 'join', seat, name };
      if (token) join.seatToken = token;
      ws.send(JSON.stringify(join));
    });
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'welcome') {
        c.token = m.seatToken;
      }
      if (m.type === 'phase' && m.phase === 'deal') c.dealer = m.dealer;
      if (m.type === 'deal') {
        c.dealCount++;
        if (m.toSeat === seat && m.tile && !m.tile.isBack) c.hand.push(m.tile);
      }
      if (m.type === 'diceTurn' && m.seat === seat) ws.send(JSON.stringify({ type: 'rollDice' }));
      if (m.type === 'drawBc' && m.bySeat === seat && m.tile && !m.tile.isBack) {
        c.hand.push(m.tile);
        const t = c.hand.shift();
        setTimeout(() => {
          try {
            ws.send(JSON.stringify({ type: 'discard', tileId: t.id }));
          } catch {}
        }, 30);
      }
      if (m.type === 'claimOffer') ws.send(JSON.stringify({ type: 'claim', action: 'pass' }));
    });
    setTimeout(() => resolve(c), 300);
  });
}

test('P0-1: 连发两次 START_DEAL 不再双倍发牌 (handCounts 保持庄14闲13)', async () => {
  await startServer();
  try {
    const clients = [];
    for (let s = 0; s < 4; s++) clients.push(await makeClient(s, `T${s}`, null));
    await new Promise((r) => setTimeout(r, 200));
    // 等到 deal 阶段拿到 dealer
    let dealer = -1;
    for (let i = 0; i < 60; i++) {
      dealer = clients.find((c) => c.dealer !== undefined)?.dealer ?? -1;
      if (dealer >= 0) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(dealer >= 0, 'should have dealer');
    const d = clients[dealer];
    d.ws.send(JSON.stringify({ type: 'startDeal' }));
    await new Promise((r) => setTimeout(r, 80));
    d.ws.send(JSON.stringify({ type: 'startDeal' })); // 双击
    // 事件轮询等待发牌落到位 (不使用固定 8s sleep): 庄家 14 / 闲家 13 张, 最多等 10s
    const expectedHand = clients.map((_, i) => (i === dealer ? 14 : 13));
    for (let i = 0; i < 100; i++) {
      const ok = clients.every((c, idx) => c.hand.length >= expectedHand[idx]);
      if (ok) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    // 重连 seat1 取权威 handCounts
    const c1 = clients[1];
    try {
      c1.ws.close();
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
    const handCounts = await new Promise((resolve) => {
      const ws = new WebSocket(URL);
      ws.on('error', () => resolve(null));
      ws.on('open', () => ws.send(JSON.stringify({ type: 'join', seat: 1, name: 'T1', seatToken: c1.token })));
      ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString());
        if (m.type === 'reconnectState') {
          resolve(m.handCounts);
          try {
            ws.close();
          } catch {}
        }
      });
      setTimeout(() => {
        try {
          ws.close();
        } catch {}
        resolve(null);
      }, 3000);
    });
    // 关闭所有客户端
    for (const c of clients)
      try {
        c.ws.close();
      } catch {}
    assert.ok(handCounts, 'should receive reconnectState');
    const expected = [0, 0, 0, 0].map((_, i) => (i === dealer ? 14 : 13));
    assert.deepEqual(handCounts, expected, `handCounts should be ${expected}, got ${JSON.stringify(handCounts)}`);
    // 总 DEAL 消息数应 ~212 (53×4), 不应翻倍到 424+
    const totalDeals = clients.reduce((s, c) => s + c.dealCount, 0);
    assert.ok(totalDeals <= 240, `total DEAL should be ~212 (not doubled), got ${totalDeals}`);
  } finally {
    await stopServer();
  }
});

test('computeSelfOptionsPure: 纯函数可独立调用 (分步验证)', async () => {
  const { computeSelfOptionsPure } = await import('../../lib/self-options.ts');
  // 14 张七对手牌 (7 对) → canWin 应为 true
  const hand: any[] = [];
  for (let i = 1; i <= 7; i++) {
    hand.push({ type: 'wan', value: i });
    hand.push({ type: 'wan', value: i });
  }
  const r = computeSelfOptionsPure(hand, []);
  assert.equal(r.canWin, true, '七对应可胡');
  assert.equal(r.ckong.length, 0, '无暗杠');
  assert.equal(r.addKong.length, 0, '无续杠');
});

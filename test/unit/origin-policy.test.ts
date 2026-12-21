// ============================================================
// test/origin-policy.test.ts — WebSocket Origin 白名单判定
// ------------------------------------------------------------
// 判定逻辑与进程环境解耦为纯函数, 才能覆盖 {开发, 生产} × 来源组合:
//   - npm run dev (Vite :5173) 与局域网 IP:PORT 是文档主路径, 必须放行
//   - 陌生 Origin 一律拒绝; Host 头由客户端提供, 完全不参与判定
//   - 无 Origin 头只允许本机回环地址 (非浏览器客户端)
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAllowedOrigins, isOriginAllowed, originAllowed } from '../../server/security.ts';

const BASE = { port: '8080', lanIPs: ['192.168.1.5'], env: {} as Record<string, string | undefined> };

test('origin: 无 Origin 头 — 仅回环地址放行', () => {
  assert.equal(isOriginAllowed(undefined, '127.0.0.1', BASE), true);
  assert.equal(isOriginAllowed(undefined, '::1', BASE), true);
  assert.equal(isOriginAllowed(undefined, '::ffff:127.0.0.1', BASE), true);
  assert.equal(isOriginAllowed(undefined, '192.168.1.5', BASE), false, '非回环来源不得借无 Origin 头绕过');
  assert.equal(isOriginAllowed(undefined, undefined, BASE), false);
});

test('origin: 开发模式默认值 — localhost 任意端口与局域网 IP:PORT 放行', () => {
  const dev = { ...BASE, nodeEnv: 'development' };
  assert.equal(isOriginAllowed('http://localhost:5173', '192.168.1.9', dev), true, 'Vite dev 端口必须放行');
  assert.equal(isOriginAllowed('http://127.0.0.1:5173', '192.168.1.9', dev), true);
  assert.equal(isOriginAllowed('http://localhost:8080', '192.168.1.9', dev), true);
  assert.equal(isOriginAllowed('http://192.168.1.5:8080', '192.168.1.9', dev), true, '局域网页面必须能连 WS');
  assert.equal(isOriginAllowed('http://evil.example.com', '192.168.1.9', dev), false);
  assert.equal(
    isOriginAllowed('http://192.168.1.5:5173', '192.168.1.9', dev),
    false,
    '局域网的 WS 端口是 PORT 而非 Vite 端口'
  );
  assert.equal(isOriginAllowed('http://192.168.1.99:8080', '192.168.1.9', dev), false, '非本机网卡 IP 不放行');
});

test('origin: 生产模式默认值 — 仅 localhost:PORT / 127.0.0.1:PORT', () => {
  const prod = { ...BASE, nodeEnv: 'production' };
  assert.equal(isOriginAllowed('http://localhost:8080', '10.0.0.2', prod), true);
  assert.equal(isOriginAllowed('http://127.0.0.1:8080', '10.0.0.2', prod), true);
  assert.equal(isOriginAllowed('http://localhost:5173', '10.0.0.2', prod), false, '生产不放行 dev 端口');
  assert.equal(isOriginAllowed('http://192.168.1.5:8080', '10.0.0.2', prod), false, '生产需显式 ALLOWED_ORIGINS');
});

test('origin: 显式 ALLOWED_ORIGINS 覆盖默认值 (两套环境一致)', () => {
  const env = { ALLOWED_ORIGINS: ' https://mahjong.example.com , http://192.168.1.10:8080 ' };
  for (const nodeEnv of ['development', 'production']) {
    const opts = { ...BASE, nodeEnv, env };
    assert.equal(isOriginAllowed('https://mahjong.example.com', '1.1.1.1', opts), true);
    assert.equal(isOriginAllowed('http://192.168.1.10:8080', '1.1.1.1', opts), true);
    assert.equal(isOriginAllowed('http://localhost:8080', '1.1.1.1', opts), false, '显式配置后本机默认值一并收紧');
    assert.equal(isOriginAllowed('http://localhost:5173', '1.1.1.1', opts), false);
  }
});

test('origin: 伪造 Host 头不能放行任意 Origin', () => {
  const dev = { ...BASE, nodeEnv: 'development' };
  // 判定只读 Origin 与白名单/网卡, 请求对象里的 host 不参与
  assert.equal(
    originAllowed({ headers: { origin: 'http://evil.com', host: 'evil.com' }, socket: {} } as never, dev),
    false
  );
  assert.equal(
    originAllowed({ headers: { origin: 'http://localhost:5173', host: 'evil.com' }, socket: {} } as never, dev),
    true,
    '白名单内的 Origin 放行; Host 被忽略'
  );
  assert.equal(originAllowed({ headers: { origin: 'http://evil.com' }, socket: {} } as never, dev), false);
});

test('origin: 畸形 Origin 串直接拒绝', () => {
  const dev = { ...BASE, nodeEnv: 'development' };
  for (const bad of ['', 'null', 'not-a-url', 'ftp://localhost:8080', 'http://', 'javascript:alert(1)']) {
    assert.equal(isOriginAllowed(bad, '127.0.0.1', dev), false, `${bad} 不应放行`);
  }
});

test('origin: computeAllowedOrigins 输出与模式一致 (含 Vite 端口/局域网 IP)', () => {
  const dev = computeAllowedOrigins({ ...BASE, nodeEnv: 'development' });
  assert.ok(dev.includes('http://localhost:8080'));
  assert.ok(dev.includes('http://127.0.0.1:8080'));
  assert.ok(dev.includes('http://localhost:5173'));
  assert.ok(dev.includes('http://192.168.1.5:8080'));

  const prod = computeAllowedOrigins({ ...BASE, nodeEnv: 'production' });
  assert.deepEqual(prod, ['http://localhost:8080', 'http://127.0.0.1:8080']);

  const explicit = computeAllowedOrigins({ ...BASE, env: { ALLOWED_ORIGINS: 'https://a.example,https://b.example' } });
  assert.deepEqual(explicit, ['https://a.example', 'https://b.example']);
});

test('origin: 端口来自 PORT/env, 不写死 8080', () => {
  const dev = computeAllowedOrigins({ nodeEnv: 'development', env: { PORT: '19000' }, lanIPs: ['10.0.0.7'] });
  assert.ok(dev.includes('http://localhost:19000'));
  assert.ok(dev.includes('http://10.0.0.7:19000'));
  assert.equal(
    isOriginAllowed('http://10.0.0.7:19000', '10.0.0.8', {
      nodeEnv: 'development',
      env: { PORT: '19000' },
      lanIPs: ['10.0.0.7'],
    }),
    true
  );
});

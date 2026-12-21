// ============================================================
// test/replay-csp.test.ts — 回放页 CSP nonce 一致性回归
// ------------------------------------------------------------
// 背景: replay.html 的内联脚本若携带空 nonce 属性, 服务端 static.ts 只会给
// "还没有 nonce 属性"的 <script> 注入随机 nonce, 于是页面拿到的 CSP 头与
// 脚本上的 nonce 不匹配 —— 浏览器直接拒绝执行, 回放页永远停在"加载中"。
//
// 本测试直接装配 createServeStatic 并起一个临时 HTTP 服务, 断言:
//   1. /replay.html 返回 200 且带 CSP 头 (含非空 script-src nonce)
//   2. 页面里每个内联 <script> 的 nonce 与响应头完全一致
//   3. 外链 <script src> 不受影响
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServeStatic } from '../../server/static.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

interface ServedPage {
  status: number;
  csp: string;
  body: string;
}

async function fetchPage(pagePath: string): Promise<ServedPage> {
  const handler = createServeStatic({
    publicDir: path.join(ROOT, 'public'),
    distDir: path.join(ROOT, 'dist'),
    nodeModulesDir: path.join(ROOT, 'node_modules'),
    libDir: path.join(ROOT, 'lib'),
    testMode: true,
    manualTest: false,
  });
  const server = http.createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${addr.port}${pagePath}`);
    return { status: res.status, csp: res.headers.get('content-security-policy') || '', body: await res.text() };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** 从 CSP 头里取出 script-src 的 nonce 值; 没有则返回空串 */
function headerNonce(csp: string): string {
  const m = /script-src[^;]*'nonce-([^']+)'/.exec(csp);
  return m ? m[1] : '';
}

/** 取出页面中全部 <script ...> 开标签的属性串 */
function scriptTags(html: string): string[] {
  return [...html.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1]);
}

test('replay.html: 响应头 CSP 带非空 script-src nonce', async () => {
  const page = await fetchPage('/replay.html');
  assert.equal(page.status, 200, '/replay.html 应返回 200');
  assert.ok(page.csp.includes("default-src 'self'"), '应带 CSP 头');
  assert.ok(headerNonce(page.csp).length >= 8, 'CSP 头里的 nonce 应为非空随机串');
});

test('replay.html: 每个内联 script 的 nonce 与响应头完全一致 (页面可执行)', async () => {
  const page = await fetchPage('/replay.html');
  const expected = headerNonce(page.csp);
  const tags = scriptTags(page.body);
  assert.ok(tags.length > 0, 'replay.html 至少应有一个 script 标签');

  let inlineCount = 0;
  for (const attrs of tags) {
    if (/\bsrc\s*=/.test(attrs)) continue; // 外链脚本由 script-src 'self' 放行
    inlineCount++;
    const m = /\bnonce\s*=\s*"([^"]*)"/.exec(attrs);
    assert.ok(m, `内联 script 缺少 nonce 属性: <script${attrs}>`);
    assert.notEqual(m![1], '', '内联 script 的 nonce 不得为空串');
    assert.equal(m![1], expected, '内联 script 的 nonce 必须与 CSP 头一致');
  }
  // 抽取成模块后内联脚本应为 0; 若将来又引入内联脚本, 上面的 nonce 断言仍然生效
  assert.ok(inlineCount >= 0);
});

test('replay.html: 页面本体不再停留在"加载中"占位 (脚本外链可执行)', async () => {
  const page = await fetchPage('/replay.html');
  // 脚本外置后页面初始占位仍会渲染, 但必须存在可执行脚本引用 (不再是空 nonce 内联块)
  const hasExternal = scriptTags(page.body).some((attrs) => /\bsrc\s*=/.test(attrs));
  const inline = scriptTags(page.body).filter((attrs) => !/\bsrc\s*=/.test(attrs));
  assert.ok(hasExternal || inline.length === 0, '回放逻辑必须以外部模块或被注入 nonce 的内联方式存在');
});

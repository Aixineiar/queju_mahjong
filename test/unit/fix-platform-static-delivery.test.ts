// ============================================================
// test/fix-platform-static-delivery.test.ts — PERF-02 生产静态交付回归
// ------------------------------------------------------------
// 覆盖: 缓存策略 (dist/assets immutable、HTML/lib no-cache)、
// ETag/Last-Modified/If-None-Match(列表/弱比较/*)/If-Modified-Since/304、
// br/gzip q 值协商、预压缩 sibling 优先、运行时压缩缓存、已压缩/小文件跳过、
// Vary/Content-Length/HEAD、HTML CSP nonce 注入与 304 不重发 nonce、
// /lib/*.ts 转译 ETag+压缩+304、开发模式 no-cache 与 public TS 转译、
// 路径穿越/畸形 URI/404/405 边界。
// 全部走真实临时目录 + 本机临时 HTTP 服务原始字节校验 (不伪造响应)。
// ============================================================
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import {
  createServeStatic,
  negotiateEncoding,
  etagMatches,
  cacheControlFor,
  COMPRESS_MIN_BYTES,
  IMMUTABLE_CACHE_CONTROL,
  REVALIDATE_CACHE_CONTROL,
} from '../../server/static.ts';

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

interface Running {
  server: http.Server;
  port: number;
  close(): Promise<void>;
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'queju-fix-platform-static-'));
const publicDir = path.join(tmpRoot, 'public');
const distDir = path.join(tmpRoot, 'dist');
const nodeModulesDir = path.join(tmpRoot, 'node_modules');
const libDir = path.join(tmpRoot, 'lib');

const LARGE_JS =
  'export function perfMarker(n){const s=String(n);return s.repeat(3)+":cache/304/br/gzip-regression-payload";}\n'.repeat(
    48
  );
const SMALL_JS = 'export const tiny = 1;';
const HTML_SOURCE = `<!DOCTYPE html><html><head><title>fixture</title></head><body><main>fixture page</main>
<script>window.__inlineBootstrap = true;</script>
<script type="module" src="/assets/game-ABCDEF12.js"></script>
<p>${'静态交付测试页面内容 '.repeat(120)}</p></body></html>`;
const WEBP_BYTES = crypto.randomBytes(2400);
const LIB_TS =
  `// fixture lib ts for transpile/cache test\nexport interface Thing { id: number; label: string }\nexport function makeThing(id: number, label: string): Thing { return { id, label }; }\nexport const MARK: string = "lib-ts-marker-304";\n` +
  '// padding\n'.repeat(110);
const PUBLIC_DEV_TS = 'export const devValue: number = 42;\n' + '// dev padding\n'.repeat(110);
const PRE_ORIGINAL = 'export const preOriginal = "identity-body";\n' + '// precompress sibling padding\n'.repeat(70);
const PRE_BR_SENTINEL = 'br-sibling-sentinel: served only from .br file';
const PRE_GZ_SENTINEL = 'gz-sibling-sentinel: served only from .gz file';

let prod: Running;
let dev: Running;

function setupFixtures(): void {
  for (const d of [publicDir, distDir, nodeModulesDir, libDir]) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(publicDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(nodeModulesDir, 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(distDir, 'assets', 'game-ABCDEF12.js'), LARGE_JS);
  fs.writeFileSync(path.join(distDir, 'assets', 'small.js'), SMALL_JS);
  fs.writeFileSync(path.join(distDir, 'assets', 'tiles-atlas-XYZ789.webp'), WEBP_BYTES);
  fs.writeFileSync(path.join(distDir, 'game.html'), HTML_SOURCE);
  fs.writeFileSync(path.join(distDir, 'assets', 'pre-ABC123.js'), PRE_ORIGINAL);
  fs.writeFileSync(
    path.join(distDir, 'assets', 'pre-ABC123.js.br'),
    zlib.brotliCompressSync(Buffer.from(PRE_BR_SENTINEL))
  );
  fs.writeFileSync(path.join(distDir, 'assets', 'pre-ABC123.js.gz'), zlib.gzipSync(Buffer.from(PRE_GZ_SENTINEL)));
  fs.writeFileSync(path.join(publicDir, 'index.html'), HTML_SOURCE.replace('fixture page', 'dev fixture page'));
  fs.writeFileSync(path.join(publicDir, 'src', 'dev-only.ts'), PUBLIC_DEV_TS);
  fs.writeFileSync(path.join(nodeModulesDir, 'pkg', 'index.js'), 'export const pkgValue = 7;');
  fs.writeFileSync(path.join(libDir, 'sample.ts'), LIB_TS);
  fs.writeFileSync(path.join(libDir, 'broken.ts'), 'export const x: = ;;;');
}

function startStatic(production: boolean): Promise<Running> {
  const prev = process.env.NODE_ENV;
  let handler: ReturnType<typeof createServeStatic>;
  try {
    if (production) process.env.NODE_ENV = 'production';
    else process.env.NODE_ENV = 'test';
    handler = createServeStatic({
      publicDir,
      distDir,
      nodeModulesDir,
      libDir,
      testMode: !production,
      manualTest: false,
    });
  } finally {
    if (prev === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prev;
  }
  // 注意: createServeStatic 在创建时读取 NODE_ENV 计算 useDist，运行期不再依赖 env。
  const server = http.createServer((req, res) => void handler(req, res));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        server,
        port: addr.port,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

function rawRequest(
  port: number,
  reqPath: string,
  opts: { method?: string; headers?: Record<string, string> } = {}
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: reqPath,
        method: opts.method || 'GET',
        headers: opts.headers || {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () =>
          resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) })
        );
      }
    );
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  setupFixtures();
  prod = await startStatic(true);
  dev = await startStatic(false);
});

after(async () => {
  await prod.close();
  await dev.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('fix-platform/static: negotiateEncoding 纯函数 — q 值/通配/弱别名/非法输入', () => {
  assert.equal(negotiateEncoding(undefined), 'identity');
  assert.equal(negotiateEncoding(''), 'identity');
  assert.equal(negotiateEncoding('gzip, deflate, br'), 'br');
  assert.equal(negotiateEncoding('gzip'), 'gzip');
  assert.equal(negotiateEncoding('identity'), 'identity');
  assert.equal(negotiateEncoding('br;q=0.4, gzip;q=0.9'), 'gzip');
  assert.equal(negotiateEncoding('br;q=0.8, gzip;q=0.7'), 'br');
  assert.equal(negotiateEncoding('br;q=0, gzip;q=0.5'), 'gzip');
  assert.equal(negotiateEncoding('br;q=0, gzip;q=0, *;q=1'), 'identity');
  assert.equal(negotiateEncoding('br;q=0, gzip;q=0'), 'identity');
  assert.equal(negotiateEncoding('x-gzip'), 'gzip');
  assert.equal(negotiateEncoding('GZIP'), 'gzip');
  assert.equal(negotiateEncoding('*'), 'br');
  assert.equal(negotiateEncoding('gzip;q=abc'), 'identity');
  assert.equal(negotiateEncoding(['gzip', 'br;q=0.2']), 'gzip');
});

test('fix-platform/static: etagMatches 纯函数 — 精确/弱比较/列表/*/不匹配', () => {
  const etag = '"abc123-br"';
  assert.equal(etagMatches(undefined, etag), false);
  assert.equal(etagMatches(etag, etag), true);
  assert.equal(etagMatches('W/"abc123-br"', etag), true);
  assert.equal(etagMatches('"other", "abc123-br"', etag), true);
  assert.equal(etagMatches('"other", W/"abc123-br"', etag), true);
  assert.equal(etagMatches('*', etag), true);
  assert.equal(etagMatches('"other"', etag), false);
  assert.equal(etagMatches('', etag), false);
  assert.equal(etagMatches(['"x"', etag], etag), true);
});

test('fix-platform/static: cacheControlFor 纯函数 — 仅 dist/assets immutable；HTML/未哈希/开发协商', () => {
  assert.equal(
    cacheControlFor({ useDist: true, relativePath: 'assets/game-ABCDEF12.js', ext: '.js' }),
    IMMUTABLE_CACHE_CONTROL
  );
  assert.equal(
    cacheControlFor({ useDist: true, relativePath: 'assets/nested/app-123.css', ext: '.css' }),
    IMMUTABLE_CACHE_CONTROL
  );
  assert.equal(cacheControlFor({ useDist: true, relativePath: 'game.html', ext: '.html' }), REVALIDATE_CACHE_CONTROL);
  assert.equal(
    cacheControlFor({ useDist: true, relativePath: 'assetsx/not-hashed.js', ext: '.js' }),
    REVALIDATE_CACHE_CONTROL
  );
  assert.equal(cacheControlFor({ useDist: false, relativePath: 'src/main.ts', ext: '.ts' }), 'no-cache');
  assert.equal(cacheControlFor({ useDist: false, relativePath: 'index.html', ext: '.html' }), REVALIDATE_CACHE_CONTROL);
});

test('fix-platform/static: dist/assets 内容哈希资源 — immutable + ETag/Last-Modified/Vary，gzip 真实压缩且可还原', async () => {
  const ident = await rawRequest(prod.port, '/assets/game-ABCDEF12.js');
  assert.equal(ident.status, 200);
  assert.equal(ident.headers['cache-control'], IMMUTABLE_CACHE_CONTROL);
  assert.equal(ident.headers['content-encoding'], undefined);
  assert.equal(ident.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(ident.headers['x-content-type-options'], 'nosniff');
  assert.equal(ident.headers['x-frame-options'], 'SAMEORIGIN');
  assert.equal(ident.headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.ok(
    String(ident.headers['vary'] || '')
      .toLowerCase()
      .includes('accept-encoding')
  );
  assert.match(String(ident.headers.etag), /^"[A-Za-z0-9_-]+"$/);
  assert.ok(Number.isFinite(Date.parse(String(ident.headers['last-modified']))), 'Last-Modified 必须是合法 HTTP 日期');
  assert.equal(Number(ident.headers['content-length']), ident.body.length);
  assert.equal(ident.body.toString('utf8'), LARGE_JS);

  const gz = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(gz.status, 200);
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.equal(gz.headers['cache-control'], IMMUTABLE_CACHE_CONTROL);
  assert.ok(gz.body.length < ident.body.length, `gzip ${gz.body.length} 应小于原文 ${ident.body.length}`);
  assert.equal(Number(gz.headers['content-length']), gz.body.length);
  assert.equal(zlib.gunzipSync(gz.body).toString('utf8'), LARGE_JS);
  assert.match(String(gz.headers.etag), /-gzip"$/);
  assert.notEqual(gz.headers.etag, ident.headers.etag, '压缩表示与 identity 的 ETag 必须不同');
  const gz2 = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(gz2.headers.etag, gz.headers.etag, '同一表示重复请求 ETag 必须稳定');

  const br = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', {
    headers: { 'Accept-Encoding': 'gzip, deflate, br' },
  });
  assert.equal(br.status, 200);
  assert.equal(br.headers['content-encoding'], 'br');
  assert.ok(br.body.length < gz.body.length, `br ${br.body.length} 应小于 gzip ${gz.body.length}`);
  assert.equal(zlib.brotliDecompressSync(br.body).toString('utf8'), LARGE_JS);
  assert.match(String(br.headers.etag), /-br"$/);
  assert.equal(Number(br.headers['content-length']), br.body.length);

  const qPrefersGzip = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', {
    headers: { 'Accept-Encoding': 'br;q=0.1, gzip;q=0.9' },
  });
  assert.equal(qPrefersGzip.headers['content-encoding'], 'gzip');

  const refuse = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', {
    headers: { 'Accept-Encoding': 'br;q=0, gzip;q=0' },
  });
  assert.equal(refuse.headers['content-encoding'], undefined);
  assert.equal(refuse.body.toString('utf8'), LARGE_JS);
});

test('fix-platform/static: 构建期预压缩 sibling 优先于运行时压缩；identity 仍返回原文', async () => {
  const br = await rawRequest(prod.port, '/assets/pre-ABC123.js', { headers: { 'Accept-Encoding': 'br, gzip' } });
  assert.equal(br.headers['content-encoding'], 'br');
  assert.equal(zlib.brotliDecompressSync(br.body).toString('utf8'), PRE_BR_SENTINEL);
  assert.equal(br.headers['cache-control'], IMMUTABLE_CACHE_CONTROL);
  assert.match(String(br.headers.etag), /-br"$/);

  const gz = await rawRequest(prod.port, '/assets/pre-ABC123.js', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.equal(zlib.gunzipSync(gz.body).toString('utf8'), PRE_GZ_SENTINEL);
  assert.match(String(gz.headers.etag), /-gzip"$/);

  const ident = await rawRequest(prod.port, '/assets/pre-ABC123.js');
  assert.equal(ident.headers['content-encoding'], undefined);
  assert.equal(ident.body.toString('utf8'), PRE_ORIGINAL);
  assert.match(String(ident.headers.etag), /^"[A-Za-z0-9_-]+"$/);
});

test('fix-platform/static: 已压缩 WebP 与 <1KB 小文件不压缩；Vary/Content-Length 正确', async () => {
  const webp = await rawRequest(prod.port, '/assets/tiles-atlas-XYZ789.webp', {
    headers: { 'Accept-Encoding': 'br, gzip' },
  });
  assert.equal(webp.status, 200);
  assert.equal(webp.headers['content-type'], 'image/webp');
  assert.equal(webp.headers['content-encoding'], undefined);
  assert.equal(webp.headers.vary, undefined);
  assert.deepEqual(webp.body, WEBP_BYTES);
  assert.equal(webp.headers['cache-control'], IMMUTABLE_CACHE_CONTROL);

  const small = await rawRequest(prod.port, '/assets/small.js', { headers: { 'Accept-Encoding': 'br, gzip' } });
  assert.equal(small.status, 200);
  assert.equal(small.headers['content-encoding'], undefined);
  assert.equal(small.body.toString('utf8'), SMALL_JS);
  assert.ok(SMALL_JS.length < COMPRESS_MIN_BYTES);
  assert.ok(
    String(small.headers.vary || '')
      .toLowerCase()
      .includes('accept-encoding')
  );
});

test('fix-platform/static: HTML no-cache + 每次 200 注入新 CSP nonce，压缩后仍一致；ETag 跨请求稳定', async () => {
  const a = await rawRequest(prod.port, '/game.html');
  assert.equal(a.status, 200);
  assert.equal(a.headers['cache-control'], REVALIDATE_CACHE_CONTROL);
  assert.equal(a.headers['content-type'], 'text/html; charset=utf-8');
  assert.ok(
    String(a.headers.vary || '')
      .toLowerCase()
      .includes('accept-encoding')
  );
  assert.match(String(a.headers.etag), /^"[A-Za-z0-9_-]+"$/);
  const nonceA = /'nonce-([^']+)'/.exec(String(a.headers['content-security-policy'] || ''))?.[1];
  assert.ok(nonceA && nonceA.length >= 8, '响应头 CSP 必须含非空 nonce');
  const htmlA = a.body.toString('utf8');
  assert.ok(
    htmlA.includes(`<script nonce="${nonceA}">window.__inlineBootstrap = true;</script>`),
    '内联 script 必须注入与头一致的 nonce'
  );
  assert.ok(
    htmlA.includes('src="/assets/game-ABCDEF12.js"') && htmlA.includes('type="module"'),
    '外链 script 的 src/type 不应被破坏'
  );

  const b = await rawRequest(prod.port, '/game.html');
  const nonceB = /'nonce-([^']+)'/.exec(String(b.headers['content-security-policy'] || ''))?.[1];
  assert.ok(nonceB && nonceB !== nonceA, '两次 200 的 CSP nonce 必须不同');
  assert.equal(a.headers.etag, b.headers.etag, 'HTML ETag 基于原文件内容，不应随 nonce 漂移');

  const gz = await rawRequest(prod.port, '/game.html', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.equal(gz.headers['cache-control'], REVALIDATE_CACHE_CONTROL);
  const nonceGz = /'nonce-([^']+)'/.exec(String(gz.headers['content-security-policy'] || ''))?.[1];
  const htmlGz = zlib.gunzipSync(gz.body).toString('utf8');
  assert.ok(nonceGz && htmlGz.includes(`<script nonce="${nonceGz}">`), 'gzip 解压后 nonce 仍与响应头一致');
  assert.equal(Number(gz.headers['content-length']), gz.body.length);

  const br = await rawRequest(prod.port, '/game.html', { headers: { 'Accept-Encoding': 'br' } });
  assert.equal(br.headers['content-encoding'], 'br');
  const nonceBr = /'nonce-([^']+)'/.exec(String(br.headers['content-security-policy'] || ''))?.[1];
  const htmlBr = zlib.brotliDecompressSync(br.body).toString('utf8');
  assert.ok(nonceBr && htmlBr.includes(`<script nonce="${nonceBr}">`));
  assert.match(String(br.headers.etag), /-br"$/);
  assert.notEqual(br.headers.etag, a.headers.etag);
});

test('fix-platform/static: 条件请求 304 — If-None-Match 列表/弱比较/优先级/表示隔离/HTML 不重发 CSP', async () => {
  const first = await rawRequest(prod.port, '/assets/game-ABCDEF12.js');
  const etag = String(first.headers.etag);
  const lastMod = String(first.headers['last-modified']);

  const hit = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', { headers: { 'If-None-Match': etag } });
  assert.equal(hit.status, 304);
  assert.equal(hit.body.length, 0);
  assert.equal(hit.headers.etag, etag);
  assert.equal(hit.headers['cache-control'], IMMUTABLE_CACHE_CONTROL);
  assert.ok(String(hit.headers['last-modified']).length > 0);
  assert.ok(
    String(hit.headers.vary || '')
      .toLowerCase()
      .includes('accept-encoding')
  );

  const weak = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', {
    headers: { 'If-None-Match': `"nope", W/${etag}` },
  });
  assert.equal(weak.status, 304);
  const star = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', { headers: { 'If-None-Match': '*' } });
  assert.equal(star.status, 304);

  // If-None-Match 不匹配时忽略 If-Modified-Since (RFC 优先级)
  const mismatch = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', {
    headers: { 'If-None-Match': '"definitely-not-it"', 'If-Modified-Since': lastMod },
  });
  assert.equal(mismatch.status, 200);
  assert.equal(mismatch.body.toString('utf8'), LARGE_JS);

  const imsHit = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', { headers: { 'If-Modified-Since': lastMod } });
  assert.equal(imsHit.status, 304);
  const imsFuture = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', {
    headers: { 'If-Modified-Since': 'Wed, 01 Jan 2031 00:00:00 GMT' },
  });
  assert.equal(imsFuture.status, 304);
  const imsOld = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', {
    headers: { 'If-Modified-Since': 'Sat, 01 Jan 2000 00:00:00 GMT' },
  });
  assert.equal(imsOld.status, 200);
  const imsInvalid = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', {
    headers: { 'If-Modified-Since': 'not-a-date' },
  });
  assert.equal(imsInvalid.status, 200);

  // 跨表示: identity 的 ETag 不能命中 br 请求 (避免把错编码缓存当同一表示)
  const br = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', { headers: { 'Accept-Encoding': 'br' } });
  const cross = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', {
    headers: { 'Accept-Encoding': 'br', 'If-None-Match': etag },
  });
  assert.equal(cross.status, 200);
  assert.equal(cross.headers['content-encoding'], 'br');
  assert.equal(zlib.brotliDecompressSync(cross.body).toString('utf8'), LARGE_JS);
  const brHit = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', {
    headers: { 'Accept-Encoding': 'br', 'If-None-Match': String(br.headers.etag) },
  });
  assert.equal(brHit.status, 304);
  assert.equal(brHit.body.length, 0);

  // HTML: 304 必须为空体且不发新 CSP nonce，沿用浏览器缓存中的旧 nonce 页面
  const html = await rawRequest(prod.port, '/game.html');
  const html304 = await rawRequest(prod.port, '/game.html', {
    headers: { 'If-None-Match': String(html.headers.etag) },
  });
  assert.equal(html304.status, 304);
  assert.equal(html304.body.length, 0);
  assert.equal(html304.headers.etag, html.headers.etag);
  assert.equal(html304.headers['content-security-policy'], undefined, '304 不应携带与缓存 body 不一致的新 nonce CSP');
  assert.equal(html304.headers['cache-control'], REVALIDATE_CACHE_CONTROL);
});

test('fix-platform/static: S-12 生产模式禁用 /lib/*.ts 路由 (不暴露服务端规则/引擎源码)', async () => {
  const r = await rawRequest(prod.port, '/lib/sample.ts');
  assert.equal(r.status, 404, '生产 dist 模式不应再下发 /lib/*.ts');
  const missing = await rawRequest(prod.port, '/lib/not-found.ts');
  assert.equal(missing.status, 404);
  const traversal = await rawRequest(prod.port, '/lib/..%2f..%2fpackage.json');
  assert.equal(traversal.status, 403);
});

test('fix-platform/static: HEAD 无响应体但头部/长度与 GET 一致；非 GET/HEAD 405；畸形 URI/穿越/404', async () => {
  const getBr = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', { headers: { 'Accept-Encoding': 'br' } });
  const headBr = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', {
    method: 'HEAD',
    headers: { 'Accept-Encoding': 'br' },
  });
  assert.equal(headBr.status, 200);
  assert.equal(headBr.body.length, 0);
  assert.equal(headBr.headers['content-encoding'], 'br');
  assert.equal(headBr.headers['content-length'], getBr.headers['content-length']);
  assert.equal(headBr.headers.etag, getBr.headers.etag);
  assert.equal(headBr.headers['cache-control'], IMMUTABLE_CACHE_CONTROL);

  const post = await rawRequest(prod.port, '/assets/game-ABCDEF12.js', { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, 'GET, HEAD');
  const del = await rawRequest(prod.port, '/game.html', { method: 'DELETE' });
  assert.equal(del.status, 405);

  const malformed = await rawRequest(prod.port, '/%');
  assert.equal(malformed.status, 400);
  const traversal = await rawRequest(prod.port, '/..%2f..%2fpackage.json');
  assert.equal(traversal.status, 403);
  const traversal2 = await rawRequest(prod.port, '/assets/%2e%2e/%2e%2e/package.json');
  assert.equal(traversal2.status, 403);
  const missing = await rawRequest(prod.port, '/assets/nope-123.js');
  assert.equal(missing.status, 404);
  const missingHead = await rawRequest(prod.port, '/assets/nope-123.js', { method: 'HEAD' });
  assert.equal(missingHead.status, 404);
  assert.equal(missingHead.body.length, 0);
});

test('fix-platform/static: HSTS 仅在 HTTPS/反代 https 时下发；开发模式 no-cache + public TS 转译，生产不暴露 node_modules/public 源码', async () => {
  const plain = await rawRequest(prod.port, '/game.html');
  assert.equal(plain.headers['strict-transport-security'], undefined);
  const https = await rawRequest(prod.port, '/game.html', { headers: { 'X-Forwarded-Proto': 'https' } });
  assert.equal(https.headers['strict-transport-security'], 'max-age=31536000; includeSubDomains; preload');

  const devHtml = await rawRequest(dev.port, '/');
  assert.equal(devHtml.status, 200);
  assert.equal(devHtml.headers['cache-control'], REVALIDATE_CACHE_CONTROL);
  const devNonce = /'nonce-([^']+)'/.exec(String(devHtml.headers['content-security-policy'] || ''))?.[1];
  assert.ok(devNonce && devHtml.body.toString('utf8').includes(`<script nonce="${devNonce}">`));
  assert.ok(String(devHtml.headers['content-security-policy']).includes("connect-src 'self' ws: wss:"));

  const devTs = await rawRequest(dev.port, '/src/dev-only.ts');
  assert.equal(devTs.status, 200);
  assert.equal(devTs.headers['cache-control'], 'no-cache');
  assert.ok(devTs.body.toString('utf8').includes('devValue'));
  assert.ok(!devTs.body.toString('utf8').includes(': number'));

  // 开发模式 /lib/*.ts: 转译 + ETag/Last-Modified/no-cache + gzip/br + 304 (S-06 错误收敛)
  const devLib = await rawRequest(dev.port, '/lib/sample.ts');
  assert.equal(devLib.status, 200);
  assert.equal(devLib.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(devLib.headers['cache-control'], 'no-cache');
  assert.match(String(devLib.headers.etag), /^"[A-Za-z0-9_-]+"$/);
  assert.ok(Number.isFinite(Date.parse(String(devLib.headers['last-modified']))));
  const libCode = devLib.body.toString('utf8');
  assert.ok(libCode.includes('lib-ts-marker-304'));
  assert.ok(!libCode.includes('export interface Thing'), 'TS 类型声明应已被转译剥离');
  assert.ok(
    String(devLib.headers.vary || '')
      .toLowerCase()
      .includes('accept-encoding')
  );

  const libGz = await rawRequest(dev.port, '/lib/sample.ts', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(libGz.headers['content-encoding'], 'gzip');
  assert.equal(zlib.gunzipSync(libGz.body).toString('utf8'), libCode);
  assert.match(String(libGz.headers.etag), /-gzip"$/);

  const libBr = await rawRequest(dev.port, '/lib/sample.ts', { headers: { 'Accept-Encoding': 'br' } });
  assert.equal(libBr.headers['content-encoding'], 'br');
  assert.equal(zlib.brotliDecompressSync(libBr.body).toString('utf8'), libCode);

  const libCached = await rawRequest(dev.port, '/lib/sample.ts', {
    headers: { 'Accept-Encoding': 'gzip', 'If-None-Match': String(libGz.headers.etag) },
  });
  assert.equal(libCached.status, 304);
  assert.equal(libCached.body.length, 0);

  // 转译失败: 500 + 响应体收敛为通用 internal error, 不外泄编译器报错/内部路径
  const libBroken = await rawRequest(dev.port, '/lib/broken.ts');
  assert.equal(libBroken.status, 500);
  assert.equal(libBroken.body.toString('utf8'), 'internal error');

  const devNm = await rawRequest(dev.port, '/node_modules/pkg/index.js');
  assert.equal(devNm.status, 200);
  assert.equal(devNm.headers['cache-control'], 'no-cache');
  assert.ok(devNm.body.toString('utf8').includes('pkgValue'));

  const prodNm = await rawRequest(prod.port, '/node_modules/pkg/index.js');
  assert.equal(prodNm.status, 404, '生产 dist 模式不应暴露 node_modules');
  const prodPublicTs = await rawRequest(prod.port, '/src/dev-only.ts');
  assert.equal(prodPublicTs.status, 404, '生产 dist 模式不应回退服务 public 源码');
});

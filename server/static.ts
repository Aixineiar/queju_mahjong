// ============================================================
// server/static.ts — HTTP 静态文件服务
// ============================================================
// 职责:
//   1. 提供 public/、node_modules/、dist/ 静态文件服务
//   2. 防路径穿越 (path.relative 检查目录逃逸)
//   3. CSP nonce 头部 + HSTS (HTTPS 部署时)
//   4. 开发模式即时转译 .ts 文件 (esbuild) 让浏览器直接加载
//   5. PERF-02 静态交付: 内容哈希资源 immutable 长缓存、HTML/TS no-cache 协商、
//      ETag/Last-Modified/304、br/gzip 协商压缩 (优先构建期预压缩 sibling，缺失时运行时压缩并缓存)
// 注: 测试发牌 UI (testDealGroup) 不再在服务端剔除 — 已改为运行时由
// constants.DBG (URL ?dbg=1 或 localStorage mj_dbg=1) 门控, 默认隐藏。
// 三方库统一走 npm 依赖 (node_modules/), 旧的 vendor/ 离线回退已移除。
// ------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { transform } from 'esbuild';
import { TS_TRANSFORM_OPTS, TS_TRANSPILE_CONTENT_TYPE, TS_TRANSPILE_CACHE_CONTROL } from '../lib/esbuild-opts.mjs';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.ts': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  // 构建产物 tiles-atlas-*.webp (每局必载) 必须按 image/webp 提供:
  // application/octet-stream 在 nosniff 头下不规范, 个别 CDN/中间件会拒绝缓存
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
};

/** 可压缩的文本类扩展名 (图片/字体等已压缩格式不在内) */
export const COMPRESSIBLE_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.svg',
  '.txt',
  '.xml',
  '.ts',
]);
/** 小于该字节数的文本不压缩 (压缩收益低于协商/解压开销) */
export const COMPRESS_MIN_BYTES = 1024;
/** 构建带内容哈希的 dist/assets/* 可永久缓存 */
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
/** HTML 与未带哈希的部署产物每次使用前协商 (可 304) */
export const REVALIDATE_CACHE_CONTROL = 'no-cache';

export type ContentEncoding = 'br' | 'gzip' | 'identity';

// CSP 模板: script-src nonce 占位符由 serveStatic 按请求动态填充。
// 不使用 'unsafe-inline'; Vite 生产构建产物已将 main.ts 等编译为 dist/assets/*.js 外链。
// connect-src: 游戏页与其 WebSocket 永远同源同端口 (network.ts 用 location.host),
// 故生产 (dist) 收紧为 'self'; 开发/测试模式保留 ws:/wss: 以兼容反代/隧道等非同源场景。
const CSP_TEMPLATE =
  "default-src 'self'; " +
  "script-src 'self' 'nonce-{{NONCE}}'; " +
  "style-src 'self' 'unsafe-inline'; " + // style 仍允许 inline (Three.js canvas 需要), 后续可改 hash
  "img-src 'self' data:; " +
  'connect-src {{CONNECT_SRC}}; ' +
  "font-src 'self'; " +
  "object-src 'none'; " +
  "base-uri 'self'; " +
  "frame-ancestors 'self'";

// HSTS 头部: 仅在 HTTPS 部署时启用, 强制浏览器后续使用 HTTPS
// max-age=31536000 (1年), includeSubDomains, preload (可申请加入浏览器 HSTS preload list)
const HSTS_HEADER = 'max-age=31536000; includeSubDomains; preload';

// CSP nonce 生成: 每请求生成 16 字节 (128 bit) 随机数, base64 编码,
// 满足 OWASP CSP nonce 推荐长度
function generateCspNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

// 构建 CSP 头部: 替换 nonce 与 connect-src 占位符
function buildCspHeader(nonce: string, connectSrc: string): string {
  return CSP_TEMPLATE.replace('{{NONCE}}', nonce).replace('{{CONNECT_SRC}}', connectSrc);
}

export interface ServeStaticOptions {
  publicDir: string;
  distDir: string;
  nodeModulesDir: string;
  libDir: string;
  testMode: boolean;
  manualTest?: boolean;
}

/**
 * 解析 Accept-Encoding，按 q 值选择 br / gzip / identity (br 优先)。
 * 规则: 显式编码 q 值优先于通配 *; q=0 表示拒绝; 无法解析的项忽略; 恒可回退 identity。
 */
export function negotiateEncoding(header: string | string[] | undefined): ContentEncoding {
  if (header === undefined) return 'identity';
  const raw = Array.isArray(header) ? header.join(',') : String(header || '');
  if (!raw.trim()) return 'identity';
  const qs = new Map<string, number>();
  for (const part of raw.split(',')) {
    const pieces = part.trim().split(';');
    const name = (pieces.shift() || '').trim().toLowerCase();
    if (!name) continue;
    let q = 1;
    for (const param of pieces) {
      const m = /^\s*q\s*=\s*(\S+)\s*$/i.exec(param);
      if (m) {
        const parsed = Number(m[1]);
        q = Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : 0;
      }
    }
    const canonical = name === 'x-gzip' ? 'gzip' : name;
    qs.set(canonical, q);
  }
  const wildcard = qs.get('*');
  const qOf = (name: string): number =>
    qs.has(name) ? (qs.get(name) as number) : wildcard !== undefined ? wildcard : 0;
  const brQ = qOf('br');
  const gzipQ = qOf('gzip');
  if (brQ > 0 && brQ >= gzipQ) return 'br';
  if (gzipQ > 0) return 'gzip';
  return 'identity';
}

/** 缓存策略: 仅生产 dist/assets/* (Vite 内容哈希) 永久 immutable；HTML/其他文件协商。 */
export function cacheControlFor(options: { useDist: boolean; relativePath: string; ext: string }): string {
  if (options.useDist) {
    const rel = options.relativePath.split(path.sep).join('/');
    if (rel.startsWith('assets/')) return IMMUTABLE_CACHE_CONTROL;
    return REVALIDATE_CACHE_CONTROL;
  }
  // 开发/测试模式: 源码热改频繁，一律协商，避免浏览器缓存旧模块/旧页面
  return options.ext === '.html' || options.ext === '.htm' ? REVALIDATE_CACHE_CONTROL : 'no-cache';
}

/** 判断 If-None-Match 是否命中当前 ETag (支持列表、* 与弱比较前缀 W/) */
export function etagMatches(ifNoneMatch: string | string[] | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const raw = Array.isArray(ifNoneMatch) ? ifNoneMatch.join(',') : ifNoneMatch;
  if (raw.trim() === '*') return true;
  return raw.split(',').some((part) => {
    let tag = part.trim();
    if (tag.startsWith('W/')) tag = tag.slice(2);
    return tag === etag;
  });
}

function digestBase64(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('base64url').slice(0, 22);
}

function encodingSuffix(encoding: ContentEncoding): string {
  return encoding === 'br' ? '-br' : encoding === 'gzip' ? '-gzip' : '';
}

const gzipAsync = promisify(zlib.gzip) as (buf: Buffer, opts?: zlib.ZlibOptions) => Promise<Buffer>;
const brotliAsync = promisify(zlib.brotliCompress) as (buf: Buffer, opts?: zlib.BrotliOptions) => Promise<Buffer>;

/** 运行时压缩 (br 质量 6 平衡 CPU/压缩率; gzip level 9) */
async function encodeBuffer(data: Buffer, encoding: Exclude<ContentEncoding, 'identity'>): Promise<Buffer> {
  if (encoding === 'br') {
    return brotliAsync(data, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 6,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length,
      },
    });
  }
  return gzipAsync(data, { level: 9 });
}

interface FileMeta {
  mtimeMs: number;
  size: number;
  mtimeSec: number;
  lastModifiedHttp: string;
  digest: string;
}

// 文件元信息/内容摘要缓存 (按路径 + mtime + size 失效; 避免每次请求重算哈希)
// S-06: 元信息缓存同样设容量上限, 避免静态资源集合无限增长时无界占用内存。
const fileMetaCache = new Map<string, FileMeta>();
export const MAX_FILE_META_ENTRIES = 128;
// 运行时压缩缓存 (仅在无预压缩 sibling 时使用; 按路径 + mtime + size 失效)
interface EncodedEntry {
  mtimeMs: number;
  size: number;
  br?: Buffer;
  gzip?: Buffer;
}
const encodedCache = new Map<string, EncodedEntry>();
const MAX_ENCODED_CACHE_ENTRIES = 128;

async function readFileMeta(filePath: string): Promise<FileMeta | null> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const cached = fileMetaCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached;
  let data: Buffer;
  try {
    data = await fs.promises.readFile(filePath);
  } catch {
    return null;
  }
  const mtimeSec = Math.floor(stat.mtimeMs / 1000);
  const meta: FileMeta = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    mtimeSec,
    lastModifiedHttp: new Date(mtimeSec * 1000).toUTCString(),
    digest: digestBase64(data),
  };
  fileMetaCache.set(filePath, meta);
  if (fileMetaCache.size > MAX_FILE_META_ENTRIES) {
    const oldest = fileMetaCache.keys().next().value;
    if (oldest !== undefined) fileMetaCache.delete(oldest);
  }
  return meta;
}

async function readRuntimeEncoded(
  cacheKey: string,
  filePath: string,
  meta: FileMeta,
  encoding: Exclude<ContentEncoding, 'identity'>,
  sourceLoader: () => Promise<Buffer>
): Promise<Buffer> {
  let entry = encodedCache.get(cacheKey);
  if (!entry || entry.mtimeMs !== meta.mtimeMs || entry.size !== meta.size) {
    entry = { mtimeMs: meta.mtimeMs, size: meta.size };
    encodedCache.set(cacheKey, entry);
    if (encodedCache.size > MAX_ENCODED_CACHE_ENTRIES) {
      const oldestKey = encodedCache.keys().next().value;
      if (oldestKey !== undefined) encodedCache.delete(oldestKey);
    }
  }
  const existing = entry[encoding];
  if (existing) return existing;
  const source = sourceLoader ? await sourceLoader() : await fs.promises.readFile(filePath);
  const encoded = await encodeBuffer(source, encoding);
  entry[encoding] = encoded;
  return encoded;
}

function isNotModified(req: IncomingMessage, etag: string, meta: Pick<FileMeta, 'mtimeSec'>): boolean {
  const inm = req.headers['if-none-match'];
  if (inm !== undefined) return etagMatches(inm, etag);
  const ims = req.headers['if-modified-since'];
  if (ims !== undefined) {
    const raw = Array.isArray(ims) ? ims[0] : ims;
    const since = Date.parse(raw);
    // HTTP 日期精度为秒: 文件 mtime 截断到秒后 <= If-Modified-Since 即未修改
    if (Number.isFinite(since) && meta.mtimeSec * 1000 <= since) return true;
  }
  return false;
}

// .ts 文件即时转译缓存 (避免每次请求都重新编译; 含内容摘要用于 ETag)
// S-06: 编译缓存设容量上限, 防止条目无界增长。
const tsTransformCache = new Map<string, { code: string; digest: string; mtimeMs: number }>();
export const MAX_TS_TRANSFORM_ENTRIES = 128;

async function transpileTs(
  filePath: string,
  source: Buffer
): Promise<{ code: string; digest: string; mtimeMs: number }> {
  const stat = await fs.promises.stat(filePath);
  const cached = tsTransformCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return cached;
  }
  const code = source.toString('utf8');
  // 转译参数唯一来源 lib/esbuild-opts.mjs (与 vite.config.mjs 的 dev 中间件共用)。
  // as const 断言: 展开后的 loader/target/format/sourcemap 需满足 esbuild 的字面量类型
  const result = await transform(code, {
    ...TS_TRANSFORM_OPTS,
    loader: TS_TRANSFORM_OPTS.loader as 'ts',
    target: TS_TRANSFORM_OPTS.target as 'es2022',
    format: TS_TRANSFORM_OPTS.format as 'esm',
    sourcemap: TS_TRANSFORM_OPTS.sourcemap as 'inline',
    sourcefile: filePath,
  });
  const entry = { code: result.code, digest: digestBase64(Buffer.from(result.code, 'utf8')), mtimeMs: stat.mtimeMs };
  tsTransformCache.set(filePath, entry);
  if (tsTransformCache.size > MAX_TS_TRANSFORM_ENTRIES) {
    const oldest = tsTransformCache.keys().next().value;
    if (oldest !== undefined) tsTransformCache.delete(oldest);
  }
  return entry;
}

// 创建静态文件服务函数
export function createServeStatic(options: ServeStaticOptions) {
  const { publicDir, distDir, nodeModulesDir, libDir } = options;
  const useDist = process.env.NODE_ENV === 'production' && fs.existsSync(distDir);

  const handleRequest = async function (req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: string;
    try {
      url = decodeURIComponent((req.url || '/').split('?')[0]);
    } catch {
      // 畸形 URI (如 GET /%) 会让 decodeURIComponent 抛 URIError。这里必须捕获:
      // serveStatic 是 async, 抛出的异常会变成 unhandled rejection, 被进程级 handler
      // 升级为 process.exit(1) —— 等于任何人一条请求就能打挂整个服务器。
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(req.method === 'HEAD' ? undefined : 'bad request');
      return;
    }
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    const isHead = method === 'HEAD';
    if (url === '/') url = '/index.html';

    const segments = url.split('/').filter(Boolean);
    let root: string, rest: string[];
    // /lib/*.ts 路由优先级最高 — 浏览器加载 engine.ts 时会 fetch
    // '/lib/mahjong.ts' (vite build 不打包跨 root 的 import)。这里从项目根 lib/
    // 读取并走 transpileTs。
    if (segments[0] === 'lib' && segments.length >= 2) {
      root = libDir;
      rest = segments.slice(1);
    } else if (useDist) {
      root = distDir;
      rest = segments;
    } else if (segments[0] === 'node_modules') {
      root = nodeModulesDir;
      rest = segments.slice(1);
    } else {
      root = publicDir;
      rest = segments;
    }
    const filePath = path.join(root, ...rest);
    // 防路径穿越: path.relative 检查目录逃逸 (不用 startsWith, 防止 dist-backup 等前缀绕过)
    const rel = path.relative(root, filePath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      res.writeHead(403);
      res.end(isHead ? undefined : 'forbidden');
      return;
    }

    // S-12: 生产模式 (useDist) 禁用 /lib/*.ts 路由, 不把服务端共享规则/引擎源码
    // 经 HTTP 下发; 生产构建产物已打包进 dist/assets, 浏览器不再跨 root 拉 /lib。
    // 置于路径穿越校验之后: 非法路径仍先按 403 拦截, 不泄露目录结构。
    if (useDist && segments[0] === 'lib') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(isHead ? undefined : 'Not Found');
      return;
    }

    // 安全头公共同步填充
    const buildSecurityHeaders = (): Record<string, string | number> => {
      const headers: Record<string, string | number> = {
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
      };
      // HTTPS 部署 (直连 https 或反代 X-Forwarded-Proto) 时启用 HSTS
      const isHttps = (req.socket as any)?.encrypted === true || req.headers['x-forwarded-proto'] === 'https';
      if (isHttps) headers['Strict-Transport-Security'] = HSTS_HEADER;
      return headers;
    };

    const send304 = (headers: Record<string, string | number>) => {
      res.writeHead(304, headers);
      res.end();
    };

    // .ts 文件即时转译: public/ 内的 .ts (npm start 开发模式) 或 lib/ 内的 .ts
    // (无论 dev/prod, 单人模式 engine.ts 都需要 fetch /lib/mahjong.ts)
    const isLibTs = filePath.startsWith(libDir) && filePath.endsWith('.ts');
    if (isLibTs || (!useDist && filePath.endsWith('.ts') && filePath.startsWith(publicDir))) {
      try {
        const source = await fs.promises.readFile(filePath);
        const stat = await fs.promises.stat(filePath);
        const translated = await transpileTs(filePath, source);
        const codeBuf = Buffer.from(translated.code, 'utf8');
        const mtimeSec = Math.floor(stat.mtimeMs / 1000);
        const meta: FileMeta = {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          mtimeSec,
          lastModifiedHttp: new Date(mtimeSec * 1000).toUTCString(),
          digest: translated.digest,
        };
        const canCompress = codeBuf.length >= COMPRESS_MIN_BYTES;
        const encoding: ContentEncoding = canCompress ? negotiateEncoding(req.headers['accept-encoding']) : 'identity';
        const etag = `"${translated.digest}${encodingSuffix(encoding)}"`;
        const headers: Record<string, string | number> = {
          ...buildSecurityHeaders(),
          'Content-Type': TS_TRANSPILE_CONTENT_TYPE,
          'Cache-Control': TS_TRANSPILE_CACHE_CONTROL,
          ETag: etag,
          'Last-Modified': meta.lastModifiedHttp,
        };
        if (canCompress) headers['Vary'] = 'Accept-Encoding';
        if (isNotModified(req, etag, meta)) {
          send304(headers);
          return;
        }
        let body: Buffer = codeBuf;
        if (encoding !== 'identity') {
          body = await readRuntimeEncoded(`ts:${filePath}`, filePath, meta, encoding, async () => codeBuf);
          headers['Content-Encoding'] = encoding;
        }
        headers['Content-Length'] = body.length;
        res.writeHead(200, headers);
        res.end(isHead ? undefined : body);
        return;
      } catch (err: any) {
        if (err && err.code === 'ENOENT') {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(isHead ? undefined : 'Not Found');
          return;
        }
        // 转译失败: 细节只写服务端日志, 响应体收敛为通用 500 (S-06),
        // 不把内部路径/编译器报错经 HTTP 外泄给客户端。
        console.error('[static] TS 转译失败:', filePath, err.message);
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(isHead ? undefined : 'internal error');
        return;
      }
    }

    const meta = await readFileMeta(filePath);
    if (!meta) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(isHead ? undefined : 'Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';
    const isHtml = ext === '.html' || ext === '.htm';
    const compressibleExt = COMPRESSIBLE_EXTENSIONS.has(ext);
    const canCompress = compressibleExt && meta.size >= COMPRESS_MIN_BYTES;
    const encoding: ContentEncoding = canCompress ? negotiateEncoding(req.headers['accept-encoding']) : 'identity';
    const cacheControl = cacheControlFor({ useDist, relativePath: rel, ext });
    const etag = `"${meta.digest}${encodingSuffix(encoding)}"`;
    const headers: Record<string, string | number> = {
      ...buildSecurityHeaders(),
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      ETag: etag,
      'Last-Modified': meta.lastModifiedHttp,
    };
    if (compressibleExt) headers['Vary'] = 'Accept-Encoding';

    // 304 校验必须在生成新 nonce / 读取压缩体之前:
    // HTML 200 响应的 CSP nonce 每请求随机，但 ETag 基于原文件内容与编码表示，
    // 条件命中时直接 304 让浏览器复用其缓存的 body+CSP (不发送新 nonce)。
    if (isNotModified(req, etag, meta)) {
      send304(headers);
      return;
    }

    let body: Buffer;
    if (isHtml) {
      body = await fs.promises.readFile(filePath);
      // HTML 响应注入 CSP nonce, 并把内联 <script> 标签加 nonce 属性
      // (CSP 要求内联 script 必须携带 nonce; Vite 生产构建已外链 .js, 仅开发模式下 game.html 有内联 script)
      const nonce = generateCspNonce();
      // 生产 (dist): 页面与 WS 同源, connect-src 收紧为 'self';
      // 开发/测试: 保留 ws:/wss: 兼容反代/隧道
      const connectSrc = useDist ? "'self'" : "'self' ws: wss:";
      headers['Content-Security-Policy'] = buildCspHeader(nonce, connectSrc);
      if (body.includes('<script')) {
        body = Buffer.from(
          body.toString('utf8').replace(/<script(?![^>]*nonce=)/g, `<script nonce="${nonce}"`),
          'utf8'
        );
      }
      if (encoding !== 'identity') {
        // HTML 含每请求 nonce，不能复用预压缩/缓存产物；体积小，直接运行时压缩
        body = await encodeBuffer(body, encoding);
        headers['Content-Encoding'] = encoding;
      }
    } else if (encoding !== 'identity') {
      // 优先构建期预压缩 sibling (仅生产 dist；由 vite.config.mjs precompressDist 生成)
      let precompressed: Buffer | null = null;
      if (useDist) {
        const sibling = `${filePath}.${encoding === 'br' ? 'br' : 'gz'}`;
        try {
          const st = await fs.promises.stat(sibling);
          if (st.isFile()) precompressed = await fs.promises.readFile(sibling);
        } catch {
          precompressed = null;
        }
      }
      if (precompressed) {
        body = precompressed;
      } else {
        body = await readRuntimeEncoded(filePath, filePath, meta, encoding, async () => fs.promises.readFile(filePath));
      }
      headers['Content-Encoding'] = encoding;
    } else {
      try {
        body = await fs.promises.readFile(filePath);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(isHead ? undefined : 'Not Found');
        return;
      }
    }
    // S-07: HTTP Range 支持 (206)。只在 identity 编码表示上切片 —— 压缩表示的
    // 字节区间与原始文件大小不一致, 强行切片会破坏压缩流。压缩响应回退全量。
    headers['Accept-Ranges'] = 'bytes';
    let status = 200;
    let contentRange: string | null = null;
    const rangeHeader = String(req.headers.range || '');
    const rangeMatch = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
    if (encoding === 'identity' && rangeMatch && body.length > 0) {
      let start = rangeMatch[1] === '' ? NaN : parseInt(rangeMatch[1], 10);
      let end = rangeMatch[2] === '' ? NaN : parseInt(rangeMatch[2], 10);
      if (!(Number.isNaN(start) && Number.isNaN(end))) {
        if (Number.isNaN(start)) {
          start = body.length - end;
          end = body.length - 1;
        } else if (Number.isNaN(end)) {
          end = body.length - 1;
        }
        if (start < 0 || start > end || start >= body.length) {
          res.writeHead(416, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Range': `bytes */${meta.size}`,
          });
          res.end();
          return;
        }
        end = Math.min(end, body.length - 1);
        body = body.slice(start, end + 1);
        status = 206;
        contentRange = `bytes ${start}-${end}/${meta.size}`;
      }
    }
    headers['Content-Length'] = body.length;
    if (contentRange) headers['Content-Range'] = contentRange;
    res.writeHead(status, headers);
    res.end(isHead ? undefined : body);
  };

  // 外层兜底: 任何未预期的异步异常只影响本次请求, 不再升级为进程退出。
  return async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      await handleRequest(req, res);
    } catch (err: any) {
      console.error('[static] 请求处理异常:', req.url, err?.message || err);
      if (!res.headersSent) res.writeHead(500);
      res.end('internal error');
    }
  };
}

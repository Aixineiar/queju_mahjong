// ============================================================
// server/static.ts — HTTP 静态文件服务
// ============================================================
// 职责:
//   1. 提供 public/、node_modules/、dist/ 静态文件服务
//   2. 防路径穿越 (path.relative 检查目录逃逸)
//   3. CSP nonce 头部 + HSTS (HTTPS 部署时)
//   4. 开发模式即时转译 .ts 文件 (esbuild) 让浏览器直接加载
// 注: 测试发牌 UI (testDealGroup) 不再在服务端剔除 — 已改为运行时由
// constants.DBG (URL ?dbg=1 或 localStorage mj_dbg=1) 门控, 默认隐藏。
// 三方库统一走 npm 依赖 (node_modules/), 旧的 vendor/ 离线回退已移除。
// ------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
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
};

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

// .ts 文件即时转译缓存 (避免每次请求都重新编译)
const tsTransformCache = new Map<string, { code: string; mtime: number }>();

async function transpileTs(filePath: string, source: Buffer): Promise<string> {
  const stat = fs.statSync(filePath);
  const cached = tsTransformCache.get(filePath);
  if (cached && cached.mtime === stat.mtimeMs) {
    return cached.code;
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
  tsTransformCache.set(filePath, { code: result.code, mtime: stat.mtimeMs });
  return result.code;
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
      res.end('bad request');
      return;
    }
    if (url === '/') url = '/index.html';

    const segments = url.split('/').filter(Boolean);
    let root: string, rest: string[];
    // /lib/*.ts 路由优先级最高 — 浏览器加载 engine.ts 时会 fetch
    // '/lib/mahjong.ts' (vite build 不打包跨 root 的 import)。这里从项目根 lib/
    // 读取并走 transpileTs。该路由必须独立于 useDist 判断 (prod 模式 useDist=true
    // 但 dist/ 下没有 lib/ 目录)。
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
      res.end('forbidden');
      return;
    }

    // .ts 文件即时转译: public/ 内的 .ts (npm start 开发模式) 或 lib/ 内的 .ts
    // (无论 dev/prod, 单人模式 engine.ts 都需要 fetch /lib/mahjong.ts)
    const isLibTs = filePath.startsWith(libDir) && filePath.endsWith('.ts');
    if (isLibTs || (!useDist && filePath.endsWith('.ts') && filePath.startsWith(publicDir))) {
      try {
        const source = await fs.promises.readFile(filePath);
        const code = await transpileTs(filePath, source);
        const headers: Record<string, string> = {
          'Content-Type': TS_TRANSPILE_CONTENT_TYPE,
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'SAMEORIGIN',
          'Referrer-Policy': 'strict-origin-when-cross-origin',
          'Cache-Control': TS_TRANSPILE_CACHE_CONTROL,
        };
        res.writeHead(200, headers);
        res.end(code);
        return;
      } catch (err: any) {
        // 转译失败: 返回错误 + 控制台输出 (开发模式)
        console.error('[static] TS 转译失败:', filePath, err.message);
        res.writeHead(500);
        res.end(`TS transpile error: ${err.message}`);
        return;
      }
    }

    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      // 测试发牌 UI (testDealGroup) 不再在此剔除 — 已改为运行时由 constants.DBG
      // (URL ?dbg=1 或 localStorage mj_dbg=1) 门控, 默认隐藏, 详见 main.ts 与 game.html。
      const headers: Record<string, string> = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
      };
      // HTTPS 部署 (直连 https 或反代 X-Forwarded-Proto) 时启用 HSTS
      const isHttps = (req.socket as any)?.encrypted === true || req.headers['x-forwarded-proto'] === 'https';
      if (isHttps) {
        headers['Strict-Transport-Security'] = HSTS_HEADER;
      }
      // HTML 响应注入 CSP nonce, 并把内联 <script> 标签加 nonce 属性
      // (CSP 要求内联 script 必须携带 nonce; Vite 生产构建已外链 .js, 仅开发模式下 game.html 有内联 script)
      if (ext === '.html') {
        const nonce = generateCspNonce();
        // 生产 (dist): 页面与 WS 同源, connect-src 收紧为 'self';
        // 开发/测试: 保留 ws:/wss: 兼容反代/隧道
        const connectSrc = useDist ? "'self'" : "'self' ws: wss:";
        headers['Content-Security-Policy'] = buildCspHeader(nonce, connectSrc);
        if (data.includes('<script')) {
          data = Buffer.from(
            data.toString('utf8').replace(/<script(?![^>]*nonce=)/g, `<script nonce="${nonce}"`),
            'utf8'
          );
        }
      }
      res.writeHead(200, headers);
      res.end(data);
    });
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

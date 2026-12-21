// Vite 配置 — 多页应用 (index.html + game.html)
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { transform as esbuildTransform } from 'esbuild';
import { TS_TRANSFORM_OPTS, TS_TRANSPILE_CONTENT_TYPE, TS_TRANSPILE_CACHE_CONTROL } from './lib/esbuild-opts.mjs';

// three 统一走 npm 依赖 (package.json)。旧的 vendor/ 离线回退只有 r160 且
// 缺 utils/postprocessing 等 addons, 启用即白屏, 已整体移除。
// 生产构建时 three 由 rollup 解析并拆成独立 chunk (见 build.rollupOptions.output.manualChunks)。

// Vite 插件: P3-fix — vite dev (5173) / vite preview (4173) 模式下 serve /lib/*.ts
// 背景: engine.ts import '/lib/mahjong.ts' 是绝对 URL, vite build 不打包跨 root
// 的 import。npm start 走 server.ts 已由 server/static.ts 的 /lib/ 路由处理, 但
// vite dev/preview 不会自动 serve 该路径。本插件在 vite dev/preview server 上
// 挂载同名 middleware, 从项目根 lib/ 读取 + esbuild 转译。
const LIB_DIR = fileURLToPath(new URL('./lib/', import.meta.url));
const tsCache = new Map();

async function serveLibTs(req, res, next) {
  const url = (req.url || '').split('?')[0];
  if (!url.startsWith('/lib/') || !url.endsWith('.ts')) return next();
  const rel = url.slice('/lib/'.length).split('/').filter(Boolean).join('/');
  const filePath = path.join(LIB_DIR, rel);
  // path traversal guard
  const rel2 = path.relative(LIB_DIR, filePath);
  if (rel2.startsWith('..') || path.isAbsolute(rel)) return next();
  try {
    const stat = fs.statSync(filePath);
    const cached = tsCache.get(filePath);
    if (cached && cached.mtime === stat.mtimeMs) {
      res.setHeader('Content-Type', TS_TRANSPILE_CONTENT_TYPE);
      res.setHeader('Cache-Control', TS_TRANSPILE_CACHE_CONTROL);
      res.end(cached.code);
      return;
    }
    const source = await fs.promises.readFile(filePath);
    // 转译参数唯一来源 lib/esbuild-opts.mjs (与 server/static.ts 共用)
    const result = await esbuildTransform(source.toString('utf8'), { ...TS_TRANSFORM_OPTS, sourcefile: filePath });
    tsCache.set(filePath, { code: result.code, mtime: stat.mtimeMs });
    res.setHeader('Content-Type', TS_TRANSPILE_CONTENT_TYPE);
    res.setHeader('Cache-Control', TS_TRANSPILE_CACHE_CONTROL);
    res.end(result.code);
  } catch (err) {
    res.statusCode = 500;
    res.end(`TS transpile error: ${err.message}`);
  }
}

function serveLibInDev() {
  return {
    name: 'serve-lib-in-dev',
    configureServer(server) {
      server.middlewares.use(serveLibTs);
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveLibTs);
    },
  };
}

// Vite 插件: 在 dev server 启动时同时启动 WebSocket 游戏服务器
// Origin 白名单必须在这里显式注入 (在 import('./server.ts') 之前):
// 5173 页面连 8080 的 WS, 浏览器 Origin 是 http://localhost:5173;
// 局域网队友用 http://<lan-ip>:5173 打开页面时 Origin 也随之变化。
function devAllowedOrigins() {
  const wsPort = process.env.PORT || '8080';
  const out = new Set([
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    `http://localhost:${wsPort}`,
    `http://127.0.0.1:${wsPort}`,
  ]);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const it of list ?? []) {
      if (it.family === 'IPv4' && !it.internal) {
        out.add(`http://${it.address}:5173`);
        out.add(`http://${it.address}:${wsPort}`);
      }
    }
  }
  return [...out].join(',');
}

function startGameServerInDev() {
  return {
    name: 'start-game-server-in-dev',
    configureServer(_server) {
      process.env.MANUAL_TEST = process.env.MANUAL_TEST || '1';
      process.env.START_SERVER = '1';
      process.env.ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS || devAllowedOrigins();
      import('./server.ts').catch((err) => {
        console.error('[vite-plugin] 启动游戏服务器失败:', err);
      });
      console.log('[vite-plugin] 游戏服务器 (WebSocket) 正在启动于 http://localhost:8080 ...');
    },
  };
}

// PERF-02: 构建时为 dist 文本产物生成 .br/.gz 预压缩 sibling (权限为 0600? 保持默认继承)。
// 运行时 server/static.ts 优先直接发送预压缩文件，避免首个访客承担压缩 CPU；
// HTML 不预压缩 (每次 200 响应需注入随机 CSP nonce，由服务端实时压缩)。
const PRECOMPRESS_EXTENSIONS = new Set(['.js', '.mjs', '.css', '.svg', '.json', '.txt']);
const PRECOMPRESS_MIN_BYTES = 1024;
function precompressDist() {
  let outDir = '';
  return {
    name: 'queju-precompress-dist',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      if (!outDir || !fs.existsSync(outDir)) return;
      let rawTotal = 0;
      let brTotal = 0;
      let gzTotal = 0;
      let files = 0;
      const walk = (dir) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, ent.name);
          if (ent.isDirectory()) {
            walk(p);
            continue;
          }
          if (!ent.isFile()) continue;
          const ext = path.extname(ent.name).toLowerCase();
          if (!PRECOMPRESS_EXTENSIONS.has(ext)) continue;
          const data = fs.readFileSync(p);
          if (data.length < PRECOMPRESS_MIN_BYTES) continue;
          const br = zlib.brotliCompressSync(data, {
            params: {
              [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
              [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length,
            },
          });
          const gz = zlib.gzipSync(data, { level: 9 });
          fs.writeFileSync(`${p}.br`, br);
          fs.writeFileSync(`${p}.gz`, gz);
          rawTotal += data.length;
          brTotal += br.length;
          gzTotal += gz.length;
          files++;
        }
      };
      walk(outDir);
      console.log(
        `[precompress] ${files} 个文本产物: 原始 ${rawTotal}B → br ${brTotal}B / gzip ${gzTotal}B (写入 .br/.gz sibling)`
      );
    },
  };
}

// Vite 插件: 生产构建时从 game.html 剔除 importmap 脚本
// (importmap 仅用于 npm start 非 Vite 模式, Vite 产物通过 alias 解析 three)
// 注: 测试发牌 UI (testDealGroup) 不再在构建期剔除 — 已改为运行时由
// constants.DBG (URL ?dbg=1) 门控, 默认隐藏, 详见 main.ts 与 game.html。
function stripTestUiInBuild() {
  return {
    name: 'strip-test-ui',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.bundle) return html; // 仅在 build 阶段处理
        return html.replace(/\s*<script\s+type="importmap"[^>]*>[\s\S]*?<\/script>\s*/g, '\n  ');
      },
    },
  };
}

export default defineConfig({
  root: 'public',
  publicDir: false,
  plugins: [serveLibInDev(), startGameServerInDev(), stripTestUiInBuild(), precompressDist()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: 'public/index.html',
        game: 'public/game.html',
        replay: 'public/replay.html',
      },
      // PERF-03: 单机引擎改用相对路径 import 项目根 lib/*.ts，Vite 正常打包进
      // 按需 chunk，不再列入 external，也不再在运行期请求 /lib/*.ts 在线转译。
      // (server/static.ts 的 /lib 路由与 serveLibInDev 保留作旧缓存/开发兼容。)
      output: {
        // 将 three 拆为独立 chunk, 便于浏览器缓存
        manualChunks: {
          three: ['three'],
        },
      },
    },
    chunkSizeWarningLimit: 1500,
    minify: 'esbuild',
  },
  server: {
    port: 5173,
    // 前端在 dev 模式下直接连 8080 端口 (判定收敛在 constants.ts 的 WS_HOST)
    // Vite 只负责静态文件 + HMR, WebSocket 由独立的 Node 服务器处理
  },
  resolve: {},
});

// Vite 配置 — 多页应用 (index.html + game.html)
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { transform as esbuildTransform } from 'esbuild';

// 默认用 npm 安装的 three, 设 USE_VENDOR=true 回退到 vendor/ 目录
const USE_NPM = process.env.USE_VENDOR !== 'true';

// __DEV__ 用于前端在生产模式下剔除测试按钮
const IS_DEV = process.env.NODE_ENV !== 'production';

const resolveAlias = USE_NPM
  ? [] // 使用 npm 安装的 three, 无需 alias
  : [
      // 回退模式: 使用 vendor/ 目录的本地化三方库
      {
        find: 'three/addons/',
        replacement: fileURLToPath(new URL('./vendor/three/addons/', import.meta.url)),
      },
      { find: 'three', replacement: fileURLToPath(new URL('./vendor/three/three.module.js', import.meta.url)) },
    ];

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
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.end(cached.code);
      return;
    }
    const source = await fs.promises.readFile(filePath);
    const result = await esbuildTransform(source.toString('utf8'), {
      loader: 'ts',
      target: 'es2022',
      format: 'esm',
      sourcemap: 'inline',
      sourcefile: filePath,
    });
    tsCache.set(filePath, { code: result.code, mtime: stat.mtimeMs });
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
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
function startGameServerInDev() {
  return {
    name: 'start-game-server-in-dev',
    configureServer(_server) {
      process.env.MANUAL_TEST = process.env.MANUAL_TEST || '1';
      process.env.START_SERVER = '1';
      import('./server.ts').catch((err) => {
        console.error('[vite-plugin] 启动游戏服务器失败:', err);
      });
      console.log('[vite-plugin] 游戏服务器 (WebSocket) 正在启动于 http://localhost:8080 ...');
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
  define: {
    __DEV__: JSON.stringify(IS_DEV),
  },
  plugins: [serveLibInDev(), startGameServerInDev(), stripTestUiInBuild()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: 'public/index.html',
        game: 'public/game.html',
      },
      // P3-fix: '/lib/*.ts' 是运行时由 server.ts /lib/ 路由或 vite
      // serveLibInDev 插件动态转译的模块, 不在 vite root (public/) 内,
      // 故 rollup 不打包, 运行时 fetch。
      // 注意: 新增从 public/ 内引用 lib/ 的模块时, 必须同步加到这里,
      // 否则 vite build 会报 "Rollup failed to resolve import"。
      external: [
        '/lib/mahjong.ts',
        '/lib/game-flow.ts',
        '/lib/self-options.ts', // 服务端与单机引擎共用 (computeSelfOptionsPure)
        '/lib/game-core.ts', // 服务端与单机引擎共用 (一局流程内核 GameCore)
        '/proto/protocol.mjs',
      ],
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
    // 前端在 dev 模式下直接连 8080 端口 (见 network.ts / lobby.ts 的 _WS_TARGET_ 注入)
    // Vite 只负责静态文件 + HMR, WebSocket 由独立的 Node 服务器处理
  },
  resolve: {
    alias: resolveAlias,
  },
});

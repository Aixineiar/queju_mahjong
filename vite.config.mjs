// Vite 配置 — 多页应用 (index.html + game.html)
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// 默认用 npm 安装的 three + cannon-es, 设 USE_VENDOR=true 回退到 vendor/ 目录
const USE_NPM = process.env.USE_VENDOR !== 'true';

// __DEV__ 用于前端在生产模式下剔除测试按钮
const IS_DEV = process.env.NODE_ENV !== 'production';

const resolveAlias = USE_NPM
  ? [] // 使用 npm 安装的 three + cannon-es, 无需 alias
  : [
      // 回退模式: 使用 vendor/ 目录的本地化三方库
      {
        find: 'three/addons/',
        replacement: fileURLToPath(new URL('./vendor/three/addons/', import.meta.url)),
      },
      { find: 'three', replacement: fileURLToPath(new URL('./vendor/three/three.module.js', import.meta.url)) },
      { find: 'cannon-es', replacement: fileURLToPath(new URL('./vendor/cannon-es/cannon-es.js', import.meta.url)) },
    ];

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

// Vite 插件: 生产构建时从 game.html 剔除 testDealBtn 按钮 + testScenarioSelect 下拉框 + importmap
// 防止生产 HTML 暴露测试 UI 给玩家
function stripTestUiInBuild() {
  return {
    name: 'strip-test-ui',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.bundle) return html; // 仅在 build 阶段处理
        return html
          .replace(/\s*<button[^>]*id="testDealBtn"[^>]*>[\s\S]*?<\/button>\s*/g, '\n  ')
          .replace(/\s*<select[^>]*id="testScenarioSelect"[^>]*>[\s\S]*?<\/select>\s*/g, '\n  ')
          .replace(/\s*<script\s+type="importmap"[^>]*>[\s\S]*?<\/script>\s*/g, '\n  ');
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
  plugins: [startGameServerInDev(), stripTestUiInBuild()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: 'public/index.html',
        game: 'public/game.html',
      },
      output: {
        // 将 three + cannon-es 拆为独立 chunk, 便于浏览器缓存
        manualChunks: {
          three: ['three'],
          'cannon-es': ['cannon-es'],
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

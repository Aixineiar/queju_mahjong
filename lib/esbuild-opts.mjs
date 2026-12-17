// ============================================================
// lib/esbuild-opts.mjs — /lib/*.ts 即时转译的共享 esbuild 参数
// ------------------------------------------------------------
// 同一套 .ts 转译参数被两个运行形态消费 (单一真相源):
//   1. server/static.ts  — node 进程内 /lib/ 路由 (npm start / 生产)
//   2. vite.config.mjs   — vite dev/preview middleware (serveLibInDev)
// 两处若参数漂移, dev 与 prod 转译行为会分叉。本模块是唯一参数源。
// 注: 放 lib/ (非 scripts/) 是因为它被服务端与构建配置共同 import;
//     纯数据无依赖, 浏览器 bundle 不会引入 (不在 external/ import 链上)。
// ------------------------------------------------------------

/** esbuild transform 参数 (TS 即时转译, ESM 输出, 内联 sourcemap)
 *  @type {import('esbuild').TransformOptions} — JS 侧是纯数据; TS 侧经
 *  checkJs=false 不校验, server/static.ts 消费时展开为字面量满足 esbuild 类型 */
export const TS_TRANSFORM_OPTS = {
  loader: 'ts',
  target: 'es2022',
  format: 'esm',
  sourcemap: 'inline',
};
/** 转译响应的统一 Cache-Control (内容随源文件 mtime 缓存失效, 不让浏览器缓存) */
export const TS_TRANSPILE_CACHE_CONTROL = 'no-cache';

/** 转译响应的统一 Content-Type */
export const TS_TRANSPILE_CONTENT_TYPE = 'text/javascript; charset=utf-8';

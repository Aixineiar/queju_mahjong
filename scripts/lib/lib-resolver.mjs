// ============================================================
// scripts/lib/lib-resolver.mjs — Node 侧的 '/lib/*.ts' 解析钩子
// ------------------------------------------------------------
// public/src/single-player/engine.ts 用 '/lib/mahjong.ts' 这类**绝对 URL**
// 导入共享模块: 浏览器里由 server/static.ts 的 /lib/ 路由提供, 但 Node 会把它
// 解析成所在盘符根目录下的 \lib\mahjong.ts 而失败。
//
// 没有这个钩子时单机引擎**完全无法在 Node 下被导入**, 它那份流程逻辑零自动化
// 覆盖 —— 而它正是最容易与 server.ts 漂移的一份 fork。挂上钩子后, 单机引擎可以
// 在 Node 下被冒烟测试直接驱动。
//
// 本文件会**自注册**为 loader hooks, 用法:
//   node --import ./scripts/lib/lib-resolver.mjs <入口>
// (只有 --import 不够: 它仅执行模块, 不会把本文件的 resolve 导出注册为钩子,
//  所以这里显式调用 module.register(import.meta.url)。)
// ------------------------------------------------------------
import { register } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

register(import.meta.url);

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '../..');

/** @type {(specifier: string, context: any, nextResolve: any) => Promise<any>} */
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('/lib/')) {
    const target = pathToFileURL(path.join(projectRoot, specifier)).href;
    return nextResolve(target, context);
  }
  return nextResolve(specifier, context);
}

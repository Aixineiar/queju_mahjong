# P1-PLATFORM 平台与交付线说明（PERF-02 / 03 / 04 / 06）

> 实现：repair-platform（task-15）｜范围：生产静态交付、单机引擎按需加载、覆盖率口径与网络/定时器/静态层测试、首次 3D 加载调度。README 与治理文档未由本包修改；本文件供 verifier 复核与 P1-DOCS 更新 README 引用。

## 1. 改动文件

- 生产/构建：`server/static.ts`（缓存/校验/压缩/条件请求/HEAD/405）、`vite.config.mjs`（构建期预压缩插件 + 移除 `/lib/*.ts` external）、`nginx.conf.example`（移除会覆写/重复后端 Cache-Control 的 expires/add_header，改为透传后端缓存/压缩头并补 X-Forwarded-Proto）。
- 客户端共享文件（经 lead 逐项放行）：`public/src/network.ts`（仅 startSinglePlayer 内动态 import 单机引擎 + type-only 引用）、`public/src/single-player/engine.ts`（仅 5 处 /lib 导入改相对路径 ../../../lib/，NEW-002 的 selfOptionsTimeFields 保留）、`public/src/main.ts`（首绘让出 rAF→setTimeout(0)→boot3d；initScene({precompile:false})→await warmupScene()→启动主循环/连接；4 个 debug 暴露与 renderPipelineInfo 等全部保留）、`public/src/scene/init.ts`（经 lead 追认：`initScene(opts:{precompile?:boolean})` 默认仍同步预编译；新增导出 async `warmupScene()` 用 Three compileAsync + 首帧 render；仅此）。
- 覆盖/脚本：`package.json`（新增 test:coverage:node / test:coverage:browser / test:coverage:all；c8 移除 exclude `public/**` 使纯函数客户端 allowlist 真正生效并加入 timing.ts；沿用单写者收口，bake:atlas/check:atlas 保持）、`.github/workflows/ci.yml`（Coverage 步骤移除 continue-on-error 并写明 Node 口径与浏览器覆盖不在托管 CI 运行）、`scripts/gates/fix-platform-browser-coverage.mjs`、`scripts/archive/fix-platform-cold-start.mjs`。
- 新增测试：`test/fix-platform-static-delivery.test.ts`（11）、`test/fix-platform-http-layer.test.ts`（6）、`test/fix-platform-connections.test.ts`（8）、`test/fix-platform-timers.test.ts`（6）、`test/fix-platform-client-loading.test.ts`（3 护栏）、`test/fix-platform-boot-order.test.ts`（3 护栏）。

## 2. PERF-02 静态交付（已实现/验证）

`server/static.ts`：

- `dist/assets/*`（Vite 内容哈希）→ `Cache-Control: public, max-age=31536000, immutable`；HTML 与非 assets 静态 → `no-cache`；开发/测试静态与 `/lib/*.ts` 转译响应 → `no-cache`。
- 强 ETag（sha256 base64url 截断，按表示区分：identity / `-br` / `-gzip`，避免编码串用）；`Last-Modified`；`If-None-Match`（列表、`*`、`W/` 弱比较，优先于 IMS）与 `If-Modified-Since` → 304 空体；HTML 200 每响应新随机 CSP nonce 但 ETag 基于原文件内容稳定，304 不重发新 nonce/CSP。
- 压缩：`Accept-Encoding` q 值协商，br 优先；文本类且 ≥1KB 才压缩（HTML/JS/MJS/CSS/JSON/SVG/TXT/XML/TS）；WebP/PNG 等已压缩与 <1KB 跳过；所有可压缩扩展带 `Vary: Accept-Encoding` 与 `Content-Length`；br 运行时 q6 / gzip level9；HTML 因每请求 nonce 运行时压缩，其余优先构建期预压缩 sibling（`*.br`/`*.gz`），缺失时运行时压缩并按路径+mtime+size 缓存（上限 128 项），失效自动重算。
- GET/HEAD 支持（HEAD 同样头/长度无体）；非 GET/HEAD 405 + Allow；原 400 畸形 URI、403 路径穿越、404 与 CSP nonce 注入保持一致。
- `vite.config.mjs` 插件 `queju-precompress-dist`：构建 closeBundle 为 dist 文本产物生成 `.br`(q11) 与 `.gz`(q9)；最终构建 9 个文本产物：原始 909,249B → br 212,975B / gzip 254,781B。
- 生产构建 + 隔离生产服务真实探测（`test-results/platform-gates/p1-evidence/prod-static-evidence.json`，探测时 game 资产为 PERF-03 前哈希）：`game-*.js` identity 261,841B → br 70,743B(-73.0%，且与磁盘 .br 字节一致) / gzip 83,472B(-68.1%)；`three-*.js` 531,912B → br 110,788B(-79.2%)；HTML identity `no-cache` 15,606B → br 4,337B，解压后 nonce 与 CSP 头一致，条件请求 304 空体且无 CSP；WebP 2400+ B 跳过压缩仅 immutable+ETag；`/lib/mahjong.ts` no-cache + ETag + gzip 可还原 + 304。
- 测试：`node --test test/fix-platform-static-delivery.test.ts` 11/11 通过（纯函数协商/ETag/缓存策略、真实临时 HTTP 服务的 identity/gzip/br/预压缩 sibling/304 各分支/HTML nonce/HEAD/405/400/403/404/HSTS/dev 模式）。

## 3. PERF-03 单机引擎按需加载（已实现/验证）

- `network.ts` 顶层不再静态值导入 `LocalEngine`（改 `import type`），`startSinglePlayer` 内动态 `import('./single-player/engine.ts')`，加载成功后才实例化并按 DBG 门控暴露 `__engine`；失败记录 error 并 toast 本地化 errorTitle。
- `engine.ts` 5 个共享内核改相对路径 `../../../lib/{mahjong,game-flow,claim-flow,self-options,game-core}.ts`（无规则/行为改动，保留 NEW-002 `selfOptionsTimeFields`）。
- `vite.config.mjs` 移除 5 条 `/lib/*.ts` external（serveLibInDev/server /lib 路由保留兼容旧缓存/开发）。
- 构建结果（`test-results/platform-gates/p1-evidence/build-after-perf03.log`）：100 modules；新增独立懒加载 chunk `assets/engine-*.js`（最终构建 41.58KB / gzip 13.12KB，文件名含构建哈希）；`game-*.js` 253,604B（PERF-03 前 261,841B，减少约 8.2KB 同步首载）；遍历全部 dist JS 无任何 `/lib/*.ts` URL/字符串。
- 真实 Edge 生产加载探测（`p1-evidence/client-loading-evidence.json`）：
  - 联机等待页 `game.html?seat=0&name=OnlineProbe&dbg=1&perf=1`：7 个请求；`/lib/*.ts` 0 个、engine chunk 0 个、`window.__engine` 不存在、phase waiting、renderFrame 46、0 控制台/页面错误 → **pass**。
  - 单机页 `game.html?mode=single&seat=0&name=SingleProbe&dbg=1&perf=1`：8 个请求；`/lib/*.ts` 0 个、engine chunk 恰 1 个、`window.__engine` 存在；探针真实点击「投骰子」（以及人类为庄时点「开始发牌」）后进入 phase **play**、手牌 14 张、renderFrame 7618、0 错误 → **pass**。
- 浏览器覆盖脚本 3 场景独立佐证：only-in-single 的 6 个脚本正是 `/src/single-player/engine.ts` + 5 个 `/lib/*.ts`；联机等待页不再加载/执行它们（online 67 个 app 脚本 vs single 73 个）。
- 回归护栏：`test/fix-platform-client-loading.test.ts` 3/3 通过（顶层静态导入禁止、相对导入与 NEW-002 保留、vite external 禁止、Node 可直接导入 LocalEngine）。

## 4. PERF-04 覆盖率口径透明与网络/定时器/静态层测试（已实现/验证）

- 核查发现：审计称 c8「纳入了 5 个纯函数客户端模块」并不成立——旧 `c8.exclude` 的 `public/**` 覆盖了 include，审计原始 `test-coverage.log` 的表格实际只有 server/lib 共 22 个文件（80.34% 仅描述服务端+内核）。本次移除 `public/**` 排除并使纯函数 allowlist 生效（constants、claim-text、wall-positions、wall-view、i18n/index、timing），Node 口径仍明确只是 Node 可执行模块 + 纯函数，不含场景/交互/渲染。
- 新增真实单测（全部通过）：http-api 6 条（/health、/metrics 四阶段、/api/rooms、/api/records limit 夹取、单条命中/404、next 回退）；connections 8 条（默认/房间绑定、非法消息与异常、总连接/Origin/per-IP 限制、速率限制、关闭清理与重连窗口清座、游戏中断线 5min 兜底、全员断线重置/重连取消、心跳 ping/pong/terminate 与空房清扫）；timers 6 条（摸切优先/随机回退/全部守卫、代投、代发、clear 失效）；static 11 条。connections/timers/静态/HTTP 均走真实 HTTP/WS 或可控假时钟，不伪造断言。
- Node 单测覆盖率（`npm run test:cov`，强制门禁 exit 0；383 tests / 383 pass / 0 fail；`test-results/platform-gates/p1-coverage-final.log`）：
  - All files：Lines 91.51% (6859/7495)，Branches 84.72%，Functions 82.42%，Statements 91.51%。
  - connections.ts 97.58%（审计基线 28.95%）；timers.ts 100%（51.78%）；http-api.ts 98.46%（55.89%）；static.ts 97.30%（69.5%，且含本次新增大量分支）。口径变化提示：现 Node 口径真实包含 6 个纯函数客户端模块（constants 92.44%、timing 100%、claim-text 91.66%、wall-positions 63.13%、wall-view 70%、i18n/index 95.16%），非与旧口径完全同集合，对比时应说明。
- 浏览器侧独立口径（`scripts/gates/fix-platform-browser-coverage.mjs` / `npm run test:coverage:browser`，Puppeteer CDP `Profiler.startPreciseCoverage({callCount:true,detailed:true})`）：真实 Edge 跑 3 个冒烟场景（lobby、联机等待页、单机开局至 play），对已加载的 app 脚本（/src、/lib、/proto）统计 V8 function/range 覆盖并保存每场景原始 scriptCoverage。最终实测（`test-results/platform-gates/browser-coverage/{summary.md,summary.json,raw/*.json}`）：lobby 6 脚本 fn 30/58、联机等待 67 脚本 fn 468/800、单机 73 脚本 fn 548/950；跨场景并集 74 个 app 模块，functions 560/970 = **57.73%**，ranges 1167/2007 = **58.15%**，耗时 16.2s，0 控制台/页面错误。明确限制：仅 3 场景粗粒度执行覆盖，非 TS 源行映射、非全客户端测试套件、依赖 node_modules 仅汇总不逐文件、无头 GPU 环境；不可与 c8 百分比相加或外推为整客户端覆盖率。
- CI：`ci.yml` 的 Code coverage 步骤移除 `continue-on-error: true`（`npm run test:cov` 未达阈值真实阻塞），注释说明 Node 口径与浏览器覆盖独立且托管 CI 不运行浏览器覆盖；未新增/夸大托管 CI 能力。

## 5. PERF-06 首次 3D 冷启动/首帧阻塞（已实现并独立验收，verifier v2.1 §23）

- **最终结论**：round2 修复后 verifier v2.1 §23 独立复验成立，原缺陷 38/38 达成；10 次有效新进程冷启动（1280×720，RTX 5090 headless Edge，production dist）全部 `loaderHidden < 2s`：中位 **loaderHidden 1892.5ms [1861.5..1993.9]**、**loopRendering 1873.4ms [1833.2..1976.6]**、FCP 598ms [576..640]、DCL 68.8ms、load 71.5ms、initScene 1154.1ms、compile+预热 622.3ms、longTask 2 次/合计中位 1299ms。修复前 verifier v1.0 独立 3 次：loaderHidden 8958ms、loopRendering 8935ms、compile+预编译 7029ms、FCP 816ms、longTask 3 次/7919ms。实现者 a16 三次 loaderHidden 1887.6ms [1862..1892.5]、loop 1858.8ms [1840..1871.4] 落在独立区间。
- **根因**：旧 `warmupScene` 在默认帧缓冲（null target → sRGB+ACES）下 `compileAsync`，而首帧经 composer HDR RT（LinearSRGB+NoToneMapping）渲染，程序 cacheKey 不匹配 → 首帧重新链接约 25 个 PBR 变体并同步等待 `getProgramInfoLog/LINK_STATUS`（GL 计时 3.72–3.91s，最大单次 327ms）。
- **最终机制**：`renderPipelineCompileTarget()` 返回 composer 真实 HDR RT，`warmupScene` 在其绑定下 `compileAsync` 并 `finally` 恢复；`scene/warmup-compile.ts` 用 1×1 HalfFloat 临时 target 提前并行编译主体材质、与 PMREM/环境几何重叠；占位环境贴图使用 `CubeUVReflectionMapping` + `image.height=512` + 提前相同 fog 对齐 program 口径，真实 PMREM（128 面）首帧前替换；内部 PMREM/warmup 首帧 render 期间临时关闭 `checkShaderErrors` 并恢复；桌面 `antialias:false`（MSAA 由 composer RT 承担）。main 的 rAF→setTimeout boot、`_warmupDone`、PERF-08 门控与 4 个 DBG 钩子未改，默认同步 precompile 路径保留。
- **限制/取舍**：最慢有效样本 1993.9ms，距 2s 余量仅 **6.1ms**（>1900ms 预警；新增启动工作可能破线）；PMREM 128 vs 256 **无专门 A/B 视觉对照**（visual gate 自洽通过不等于等价；环境光强 0.55，影响限金属/光滑面高光细节，verifier 判断本轮可接受，后续建议 A/B/配置开关，若反光变糊优先回退 256 并复测余量）；`antialias:false` 在 composer 构造失败走直出回退时会失去 canvas MSAA（罕见异常路径）；占位/真实 cacheKey 与程序数未独立重计数（由性能/日志佐证）；仅本机 RTX5090 headless 条件达标，无真机/移动端/低端 GPU/持久 profile/长时浸泡；1 次 harness 同服务端复用 seat0 异常样本 4887.9ms 已归因排除，不计产品回归。
- **历史阶段（task-15 部分改善）**：改前 `cold-start-before.json` 3 次 loaderHidden 7645ms、longTask 7447ms；task-15 after 5 次 loaderHidden 6852.5ms 但仍首帧阻塞 4.3–6s；这些旧数据仅作历史，不再作为当前验收口径。
- **护栏**：`test/fix-platform-boot-order.test.ts`（启动顺序/默认同步预编译，更新为等待全部编译批次后 render）3/3；新增 `test/fix-platform-perf06-warmup.test.ts` 4/4（HDR target/finally、占位 mapping/height/fog、诊断恢复/antialias、PERF-08/dbg/warmupDone 兼容）；总计 7/7。`npm test` 396/396、typecheck/build exit0、`test:cov` 396/396 Lines 91.48%、P0 平台门禁 40/40 + 浏览器 8/8（101.1s）、mobile 两视口 exit0（均由 verifier v2.1 §23.4 独立复跑）。证据：`cold-start-after-perf06-a16.json/log`、`perf06-link-times.*`、`perf06-gl-profile-*.log`、`perf06-browser-selftest.log`、`mobile-a16.log`（本机 test-results，且 verifier 报告 §23 原始数据在治理文档 verification/）。

## 6. 最终验证与证据索引

- `npm run test:cov`：383 tests / 383 pass / 0 fail，覆盖率门禁 exit 0（`p1-coverage-final.log`）。
- `npm run typecheck` exit 0；`npm run build` exit 0（100 modules，`engine-BrSdN5YZ.js` 独立懒加载，precompress 9 文件）；改动文件 Prettier check 与 ESLint exit 0。
- `npm run test:mobile`：最终代码两视口通过（cam 25.65/24.18，0 控制台错误；`p1-evidence/mobile-after.log`）。
- `node scripts/gates/fix-platform-browser-coverage.mjs`：exit 0，3 场景覆盖与 raw 汇总（见 §4）。
- `node scripts/archive/fix-platform-cold-start.mjs --label=after-perf06 --runs=5`：exit 0（见 §5）。
- `node scripts/gates/platform-gates-browser-selftest.ts`：P0 门禁回归（最终结果见 `p1-evidence/platform-gates-final.log` 与 `test-results/platform-gates/selftest/`；需在最终源码上复跑确认 8/8）。
- 证据目录：`test-results/platform-gates/p1-evidence/`（prod-static-evidence.json、client-loading-evidence.json、cold-start-before/after、build logs、coverage logs、mobile 输出、probe 脚本）；`test-results/platform-gates/browser-coverage/`；`test-results/platform-gates/selftest/`。以上均为 .gitignore 忽略的本机产物，基线/截图不入库。

## 7. 给 P1-DOCS 的 README 更新建议

> 2026-12-20 收口状态（task-18/19/22 P1-DOCS）：下方建议已按已验收结论落入 README 与 `docs/SCENE-CONTRACT.md`（Node 覆盖率 verifier v2.1 §23.4 独立运行 396/396、Lines 91.48%；浏览器覆盖 3 场景粗粒度；PERF-08 已由 v1.3 §21 验收；**PERF-06 round2 已由 v2.1 §23 独立复验成立 → 原缺陷 38/38**：10 次有效冷启动 10/10 loaderHidden<2s，中位 1892.5ms [1861.5..1993.9]，loopRendering 1873.4ms，余量最慢仅 6.1ms、PMREM128 无 A/B、antialias:false 回退限制与仅本机 RTX5090 等见 §5）。perf gate 的 FPS 是 rAF 帧间隔节拍而非 `renderer.render` 次数（空闲页实际约 18–20 renders/s）；最终冻结快照/最后全套回归/终稿（v3.0）由 verifier 随后确认，本补丁不宣称终稿已完成。

- 在「测试」命令表补：`npm run test:coverage:node`（=c8 Node 口径）、`npm run test:coverage:browser`（真实浏览器 3 场景 V8 覆盖，需 Edge/Chrome，不代替全客户端覆盖率）、`npm run test:coverage:all`（先 Node 门禁后浏览器粗粒度覆盖）。明确 c8 的 91.51% 只代表 Node 服务端/内核/纯函数模块（含 timing.ts 等 6 个纯函数客户端模块），不是全客户端覆盖率；旧文案若暗示覆盖客户端场景/交互应删除。
- README 的生产静态交付说明可补：dist/assets 内容哈希 immutable；HTML/lib no-cache + ETag/Last-Modified 支持 304；文本 ≥1KB 按 Accept-Encoding 输出 br(优先)/gzip，Vary、Content-Length，构建生成 .br/.gz sibling；WebP 等不再压缩。反向代理示例不再自定义 Cache-Control 覆写。
- 说明 `?mode=single` 引擎为按需 chunk：联机页不请求 engine chunk 也不请求 `/lib/*.ts`；单机首次进入才加载 `assets/engine-*.js`（内置共享内核代码）。
- PERF-06 文案应诚实：首屏/DCL 提前、loader 可在编译等待时动画，但首次 3D 可交互仍受同步首帧编译阻塞数秒（本机中位约 6.8s），不要宣称冷启动已 <2s 或完全修复。
- 覆盖率/CI 文案：`test:cov` 已为真实阻塞门禁（无 continue-on-error）；托管 CI 仍不跑真实 GPU 性能/像素视觉门禁与浏览器覆盖；`bake:atlas`/`check:atlas` 属 render 线。

# 更新日志

本文件记录雀局 · 联机麻将的发布版本。版本号以根目录 `package.json` 为准，运行时的 `/health` 版本来自 `server.ts` 的 `SERVER_VERSION`。

## [2.5.0] — 2026-12-22

全面质量修复与体验优化版本：完成审查发现的交付完整性、规则计分、服务端安全、前端健壮性、3D 场景资源与工程门禁修复，并更新碰杠操作反馈 UI 与结算面板 UI。

### 体验更新

- **结算 UI 升级**：结算面板改为印章式赢家揭示、点炮者→胡牌者指向、赢家手牌（含和牌张标记）、番型明细、各家总分与本局分差；取消 4 秒自动关闭，改为手动关闭并支持通过「上局结算」再次打开。
- **碰杠 UI 升级**：重构碰 / 明杠 / 暗杠 / 加杠操作按钮与题字反馈的动作族样式，长标签在手机端改为 2×2 排版；补齐无障碍属性与操作反馈提示；副露落位与手牌带几何收敛到绒布界内并保留净空。
- 新增 npm 发布包清单（`package.json#files`），npm 包包含运行时源码与构建产物 `dist/`，不含测试与脚本。

### 规则与计分

- 暗杠对非牌主视图统一以牌背脱敏，重连与广播均不泄露牌面，结算后再揭示。
- 流局听牌判定扣除弃牌 / 副露可见牌，并修复绝张数 0 被默认值重置的问题。
- 无番手牌拦截（庄家 / 连庄加成不计入起胡番）；四暗刻档位互斥；七对番型计分口径互斥；抢杠胡广播真实杠牌。

### 服务端与部署

- 战报按时间与条数留存清理，读取上限 2MB 并异步读取。
- 静态与 TS 转译缓存增加 128 条上限、错误收敛和 Range / 206 / 416 支持；生产模式禁用 `/lib/*.ts` 直读。
- 令牌比较改用 `timingSafeEqual`；`playerId` 服务端防重并与重连绑定；清理孤儿定时器；shutdown 关闭全部连接（含 pre-JOIN）。
- Dockerfile 改为非 root 并固定 `node:22.23-alpine`；compose 使用命名卷；nginx 透传 `X-Forwarded-Proto`；README 补全环境变量与安全常量表。

### 前端与 3D 场景

- 前端增加坏帧 `try/catch` 与重连、断线动作队列（容量 32，带可见提示）、handler 入口载荷守卫、`RESTART_PROGRESS` 兜底、分发层异常恢复、seq 重复 / 回退去重、回合计时单一锚点、Esc 互斥、回放深链 `hashchange` 与 URL 编码、中英文案补全、3D 初始化失败重试、Tab roving 与倒计时 ARIA 统一。
- 抽取 `public/src/core/net-guard.ts` 纯函数模块并新增 21 个单测。
- 场景修复共享牌墙几何守卫、骰子动画取消、牌墙前后记录轮换同步、resize 单注册与清理、`disposeScene` 全链路、占位 / PMREM 纹理释放、后期管线 DPR 重算与释放，并回写 `docs/SCENE-CONTRACT.md`。

### 工程质量

- 单测 511 项全部通过；typecheck、eslint、prettier、build、覆盖率阈值、许可证检查（生产依赖全部 MIT）与平台门禁 40/40 通过。
- CI 固定 action 40 位 SHA、最小权限、concurrency、健康轮询与端口错开，移除 `master` 触发；新增 commitlint + husky 钩子（兼容无 bash 的 Windows）。
- 目录整理：`test/` 拆分为 `unit/`、`harness/`、`probes/`；`scripts/` 拆分为 `gates/`、`e2e/`、`perf/`、`bake/`、`archive/`、`lib/`；前端纯逻辑与 UI 模块拆入 `core/`、`ui/`；补充 ISSUE / PR 模板、dependabot、CODEOWNERS、SECURITY、CONTRIBUTING；README 截图压缩为 WebP。

### 升级注意

- 仍需 **Node.js ≥ 22.18**；依赖与脚本未新增运行时依赖。
- 生产模式继续使用 `dist/` 与生产依赖；首次发布 npm 包 `queju-mahjong-online@2.5.0`，包含 `dist/` 与运行时源码。
- 战报 / 回放格式保持兼容，无破坏性协议变更。

## [2.4.3] — 2026-12-17

CI 性能/视觉测试工具修复版本；无应用代码改动与阈值变化。

- `scripts/perf/perf-bench.ts` 与 `scripts/e2e/visual-regression.ts` 的 Chromium 启动参数对齐同仓截图工具：`--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`，适配 CI Chrome 160 的软件 WebGL，修复性能基准采集到 0 帧（rAF 未运行）的问题。
- 修复 `perf-bench.ts` 把 Node 全局 `URL` 类误当成本地 `GAME_URL` 的日志/结果字段，改为输出实际测试 URL。
- 未更改性能阈值、`npm audit` 门禁、许可证门禁或应用功能。

## [2.4.2] — 2026-12-17

CI 工作流修复版本；无应用代码改动。

- 修复 Performance baseline 步骤中未加引号的性能测试 URL：URL 内的 `&` 被 bash 解释为命令分隔符，导致 `200: command not found` 并让 CI 失败；现在 URL 整体加单引号，帧数参数 `200` 可正常传入 `perf-bench.ts`。
- 2.4.1 已修复的 `npm audit --audit-level=moderate`（0 vulnerabilities）、许可证检查、依赖升级与测试结果不受影响。

## [2.4.1] — 2026-12-17

安全依赖与开发者工具链修复版本；无应用功能改动。

### 安全与依赖

- 升级 `ws` 到 `~8.23.3`，修复 8.0.0–8.22.2 的内存耗尽 DoS 公告。
- 升级 `vite` 到 `~6.4.6`，修复 6.4.5 及以下的多项 critical 公告。
- 升级仅用于开发/自动化的 `puppeteer` 到 `~26.3.0`（23→26）、`c8` 到 `~12.0.0`（10→12）、`typescript-eslint` 到 `~8.76.0`（8.61→8.76）；`npm audit fix` 同步更新其余兼容的传递依赖。
- 通过定向 `overrides` 固定 `test-exclude` 使用的 `glob@15.0.5` 与 `minimatch@11.0.13`，修复 c8 依赖链的中危公告。
- `npm audit --audit-level=moderate` 的结果由 33 个漏洞（14 moderate / 17 high / 2 critical）降为 **0**。

### CI 与工具链

- 移除停止维护的 `license-checker`（其旧依赖链带无法修复的中危漏洞）；新增无第三方依赖的 `scripts/gates/check-licenses.mjs` 检查 `package-lock.json` 的生产依赖许可证，CI 改用 `npm run license:check`，继续阻断 GPL / AGPL / Unlicense / WTFPL。
- 依赖安全审计仍为阻断门禁 `npm audit --audit-level=moderate`，未放宽等级。
- 升级后 `typecheck` / `lint` / `format:check` / `test:cov` / `build` 通过；`npm test` 270 pass；`npm run test:all` 全绿。

## [2.4.0] — 2026-12-17

### 新增

- 全新茶室场景与常驻式界面：左侧「对局」、右侧「场况」、左下战况记录、底部行动坞；窄屏三 Tab 上拉面板与横屏矮窗适配。
- 战报回放页 `replay.html`：查看番型明细、各家手牌与副露、总分，支持深链与下载 JSON。
- 多房间：4 位房间码隔离对局，支持 `?room=CODE` 直达，空房间自动回收。
- 对局战报 JSON 落盘（`game-records/`），并记录产生战报的版本号。
- 中文 / English 运行时切换（含动态文案）；WebAudio 现场合成音效；余牌统计（记牌器）。
- 键盘出牌、焦点可见样式、高对比度与动态效果偏好等无障碍增强。

### 修复

- 修复回放页 CSP nonce 不匹配，回放脚本改为外链模块。
- 修复开发 / 生产环境 Origin 白名单判定，补充对应单测。
- 修复运行时 i18n、认领/加杠守卫、分数台账、牌墙消耗等状态边界问题。
- 修复桌面阴影、桌面共面闪烁与牌墙重复重建；阴影改为按需更新。

### 变更

- 最低 Node.js 要求由 `>=22` 提升为 `>=22.18`（原生 TypeScript type stripping）。
- 移除 `vendor/` 的 Three.js r160 离线回退，Three.js 统一走 npm（`three ~0.180.0`）；`three` 从 `dependencies` 移至 `devDependencies`（构建阶段打包）。
- 场景、纹理、服务端模块与测试目录进一步拆分；`HANDOFF.md` 内部交接文档移除。
- 更新 `README.md` 的界面预览与使用说明，并新增 `docs/SCENE-CONTRACT.md` 场景实现说明。

### 升级注意

- 需要 **Node.js ≥ 22.18**。
- `vendor/` 离线回退已移除；开发和构建前需安装完整依赖（含 devDependencies），再执行 `npm run build`。生产运行使用 `dist/` 与生产依赖（如 `ws`），`three`、`vite` 等仅参与构建。
- 生产模式（`NODE_ENV=production`）请按部署文档显式配置 `ALLOWED_ORIGINS`，否则仅本机来源可连接 WebSocket。
- 战报 JSON 新增 `version` 字段；回放页将其视为可选字段，旧战报没有版本号时仍按原格式显示。

## 历史版本

- v2.2.0 — 公开仓首个版本（tag `v2.2.0-first-release`，2026-07-06）。

# 更新日志

本文件记录雀局 · 联机麻将的发布版本。版本号以根目录 `package.json` 为准，运行时的 `/health` 版本来自 `server.ts` 的 `SERVER_VERSION`。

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

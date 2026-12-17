# 更新日志

本文件记录雀局 · 联机麻将的发布版本。版本号以根目录 `package.json` 为准，运行时的 `/health` 版本来自 `server.ts` 的 `SERVER_VERSION`。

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

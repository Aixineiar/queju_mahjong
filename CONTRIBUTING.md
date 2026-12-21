# 参与贡献

感谢你对「雀局 · 联机麻将」的关注！本文档说明开发流程、提交信息规范与协作约定。

## 1. 环境准备

- Node.js ≥ 22.18（本地开发验证版本：Node 22.23.2）
- 安装依赖：`npm ci`
- 常用命令：

| 命令                    | 作用                       |
| ----------------------- | -------------------------- |
| `npm run dev`           | 本地启动服务端（开发模式） |
| `npm test`              | Node 单测                  |
| `npm run lint`          | ESLint                     |
| `npm run typecheck`     | TypeScript 类型检查        |
| `npm run format:check`  | Prettier 检查              |
| `npm run license:check` | 依赖许可证合规检查         |
| `npm run build`         | Vite 生产构建              |

## 2. 分支模型

- `main`：受保护主干，始终保持可构建、测试通过。
- 功能 / 修复从 `main` 切出专题分支，例如 `fix/room-reconnect`、`feat/scoreboard`。
- 不直接向 `main` 推送；通过 Pull Request 合并。

## 3. 提交信息规范（Conventional Commits）

所有提交信息必须符合 [Conventional Commits 1.0](https://www.conventionalcommits.org/)，
由 `commitlint`（`.husky/commit-msg` 钩子）在提交时校验。

### 格式

```
<type>(<scope>): <subject>

<正文，逐条说明动机与改动>

<footer>
```

### type（必选）

| type       | 用途                       |
| ---------- | -------------------------- |
| `feat`     | 新功能                     |
| `fix`      | 缺陷修复                   |
| `docs`     | 文档 / 注释                |
| `style`    | 代码格式（不影响逻辑）     |
| `refactor` | 重构（既非新功能也非修复） |
| `perf`     | 性能优化                   |
| `test`     | 测试补充 / 调整            |
| `build`    | 构建系统 / 依赖            |
| `ci`       | CI 配置                    |
| `chore`    | 杂项（不改动源码）         |
| `revert`   | 回滚提交                   |

### scope（可选）

标明改动所在区域，例如：`server`、`client`、`proto`、`scene`、`scripts`、`ci`、`docs`。
示例：`fix(server): 修复断线重连后座位状态未恢复`。

### subject 与正文

- subject：祈使句，小写开头，不加句号，长度 ≤ 72 字符；
- 正文说明 **为什么改**，而不是逐行复述 diff；每行建议 ≤ 100 字符；
- 正文与 footer 之间各留一个空行。

### footer（footer 规范）

- **关闭 Issue**：在 footer 写 `Closes #123`（或 `Fixes #123` / `Resolves #123`），
  合并后 Issue 自动关闭；一个 Issue 一行。
- **协作署名**：结对 / 多人协作时，在 footer 追加署名：
  `Co-authored-by: 姓名 <邮箱>`；多名协作者逐行列出。
- **评审署名**：如经评审，可写 `Reviewed-by: 姓名 <邮箱>`。
- **破坏性变更**：footer 以 `BREAKING CHANGE:` 开头，说明迁移影响。
- 维护者身份：Git 提交身份为 **Aixineiar**（noreply 邮箱见 GitHub 账号）；
  不要在提交信息中冒用其他身份。

### 示例

```
fix(server): 修复重连后手牌广播缺失

断线重连恢复座位时，reconnectState 已含手牌，但重连成功后的
首条广播未同步 handCounts，导致客户端短暂显示空手牌。

Closes #87
Co-authored-by: 张三 <zhangsan@example.com>
```

## 4. 提交前钩子

仓库已通过 husky 9 装配钩子：

- `pre-commit`：运行 `lint-staged`，仅检查暂存区文件；
- `commit-msg`：运行 `commitlint --edit` 校验提交信息。

首次克隆后执行 `npm run prepare`（即 `husky`）完成钩子装配。

## 5. 代码协作约定

- 不要提交 `node_modules/`、`dist/`、`coverage/`、`test-results/`、`tmp/` 等产物；
- 不引入未在 `NOTICE` / `package.json` 中登记的运行时依赖；
- 改动行为时，请在本机实际验证并在 PR 中说明验证方式；
- 测试优先覆盖真实路径，避免为刷覆盖率构造空局面。

## 6. 历史与推送约定

- **不要重写已推送的提交历史**（不 `rebase` 已合并到主干的提交、不 `push --force` 共享分支）；
- 专题分支如需同步主干，优先 merge `main`；确需 rebase 时，先与评审者确认；
- 撤销改动用新提交（或 `git revert`），不要删除历史提交。

## 7. 维护者

- 仓库所有者与默认评审：[@Aixineiar](https://github.com/Aixineiar)
- 安全漏洞请走私密报告渠道，见 [SECURITY.md](SECURITY.md)。

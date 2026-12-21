## 变更说明

<!-- 这次改了什么？为什么改？关联 Issue 写 `Closes #123`。 -->

## 变更类型

- [ ] 修复缺陷（fix）
- [ ] 新功能（feat）
- [ ] 文档 / 注释（docs）
- [ ] 重构 / 性能 / 样式（refactor / perf / style）
- [ ] 测试 / 构建 / CI（test / build / ci / chore）

## 测试与自检

- [ ] `npm test` 通过（Node 单测）
- [ ] `npm run lint`、`npm run typecheck` 通过
- [ ] `npm run license:check` 通过
- [ ] 涉及客户端 / 服务端行为时，已在本机实际验证
- [ ] 未引入未授权的第三方依赖，未提交构建产物 / 临时文件

## 提交信息规范

提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/)：

```
<type>(<scope>): <subject>

< body >

<footer>
```

- type：`feat` / `fix` / `docs` / `style` / `refactor` / `perf` / `test` / `build` / `ci` / `chore` / `revert`
- scope：`server` / `client` / `proto` / `scripts` / `ci` / `docs` 等，可省略
- 关闭 Issue：footer 写 `Closes #123`
- 协作署名：如适用，footer 写 `Co-authored-by: Name <email>`

详见 [CONTRIBUTING.md](../CONTRIBUTING.md)。

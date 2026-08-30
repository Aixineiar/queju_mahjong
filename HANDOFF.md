# 交手文档

当前状态：`npm run typecheck` / `eslint .` / `node --test`（120 用例）/ `npm run build` /
`test:e2e:fast`（40 用例）/ `test:multi-round`（3 局）全部通过，工作区干净。
基线于 commit `25376cd` 复验通过。

下面是**已知但尚未处理**的事项，按优先级排列。每项都写清了背景、影响面、建议步骤与验证方式。

> **文档可靠性说明（2026-08-31 全量核验）**：本文件原先的所有量化断言已逐条实测复核，
> 其中 7 处不准确，均已在本版修正，并以 ✅ 标注实测属实的结论。
> 详见文末「附录：文档准确性核验记录」。引用本文件的数字前请先扫一遍该附录。

---

## 1. 架构重构：抽取 `lib/game-core.ts`

**优先级：高 · 风险：高 · 建议单独一个分支做**

### 问题

单机引擎 `public/src/single-player/engine.ts`（✅ 实测 1179 行）是 `server.ts` 的一份 fork。
两个实现各自维护一份游戏流程，目前只有**规则类纯函数**是共享的。

- ✅ 共享：`lib/` 下**3 个文件**（`mahjong.ts` / `game-flow.ts` / `self-options.ts`），
  导出 9 个共享函数：`canWin` / `calcScore` / `tenpai` / `tileKey` / `validateDiscard` /
  `resolveClaim`（胜者选择）/ `calcNextDealer` / `calcClaimOptions` / `computeSelfOptionsPure`
- ✅ 复制粘贴：实测两端**同名流程函数 21 个**（原写"约 16 处"，漏计 `openClaimWindow` /
  `computeSelfOptions`）。清单如下，已按归属分组：
  - 牌堆与手牌：`buildDeck`、`wallRemaining`、`takeFromHand`、`drawForSeat`、
    `snapshotHandsOut`、`snapshotMeldsOut`
  - 回合与流程：`playerOrderOf`、`resetRoundState`、`startDicePhase`、`rollDiceFor`、
    `nextDice`、`runDealSequence`、`finishDeal`、`advanceTurn`、`handleDraw`
  - 动作与结算：`performDiscard`、`openClaimWindow`、`resolveClaims`、`doKong`、
    `doWin`、`computeSelfOptions`

**这种重复已经出过一次真实缺陷**：`computeSelfOptions` 曾被复制进 engine.ts，那份把
"胡牌手牌长度"写死成 `14 / 13`——只在零副露时成立。结果碰 / 杠之后单机模式永远判不出
自摸胡、也拿不到听牌提示。该 fork 已通过把它上移到 `lib/self-options.ts` 修掉，但其余
16 处仍是同一类隐患。

### 目标

把 `server.ts` 中约 800 行的纯流程逻辑抽成 `lib/game-core.ts`，以依赖注入的方式接收
`broadcast` / `send` / 定时器，然后让 `engine.ts` 瘦身为一层 AI 适配器。

### 难点

- ✅ `server.ts` 有 20+ 个模块级可变 `let`（`deck` / `hands` / `melds` / `dealCursor` /
  `backCursor` / `phase` / `currentTurn` / `lastDrawnTileId` / `pendingKong` …，见 174–212 行）。
  抽纯函数需要把它们收敛成一个可传递的状态对象，
  或者把 `server.ts` 改写成持有一个 `GameCore` 实例。
- ✅ `engine.ts` 是 class（实测 **42 个字段**，原写"约 60 个"），与函数式状态机形态不同，
  统一形态需要取舍。

### 建议步骤

1. 先抽最易漂移、最无争议的几个纯概念，验证两端行为一致：
   `buildDeck` / `drawForSeat` / `wallRemaining` / `takeFromHand` /
   `snapshotHandsOut` / `resetRoundState`
2. 再动 `advanceTurn` / `handleDraw` / `performDiscard`
3. 最后才是 `doWin` / `doKong` / `resolveClaims`（这三个涉及计分与副露，最复杂）
4. 每完成一个概念立刻跑一次验证，不要攒着

### 验证

```bash
npm run typecheck && npx eslint . && npm test
npm run build
npm run test:e2e:fast   # 40 用例，WebSocket 客户端直连
npm run test:multi-round # 3 局连续稳定性
```

> ⚠️ **不是 `npm run test:e2e`**。40 用例在 `scripts/e2e-accelerated.ts` 里，
> 只有 `test:e2e:fast` 会跑它。`npm run test:e2e` 指向的是旧的 `scripts/e2e-test.ts`，
> ✅ 实测该脚本会**挂起超过 5 分钟无输出**（tail 缓冲下全程无打印），必须手动 kill。
> 它已被 `e2e-accelerated.ts` 取代，见 3.6。

### 注意

往 `lib/` 加新文件并被 `public/` 引用时，**必须同步加进 `vite.config.mjs` 的
`rollupOptions.external`**，否则 `npm run build` 会报
`Rollup failed to resolve import`。这个坑踩过一次。

---

## 2. 动画编排：从 `setTimeout` 改为回调 / Promise 驱动

**优先级：中 · 风险：中**

### 问题

补间本身是健康的：`main.ts` 里单一 rAF ticker，用 `performance.now()` 绝对时间，
帧率无关；动画结束时显式写入精确终点，无累积漂移。

问题在**编排层**：多段动画的衔接大量依赖 `setTimeout`，而不是动画完成回调。
最典型的一处在 `public/src/handlers/play.ts`：

```ts
// 兜底 setTimeout (理论时长 2 倍 + 100ms), 防 onDone 因动画被取消而丢失
```

也就是说，代码自己承认是在"猜"时长。

### 根因

`animation/core.ts` 里 `onDone` 的设计是对的，但：

1. 动画被 `cancelAnimsFor` 取消时，`main.ts` 直接丢弃该动画，**不再触发 `onDone`**——
   于是等待它的编排逻辑永远不会继续；
2. `board.ts` 的 `_finalizeResetAnim` 会批量标记所有动画 dead，同样丢弃 `onDone`；
3. 因此调用方退回 `setTimeout`。✅ 实测 `handlers/play.ts` 共 6 处飞牌调用：
   `flyTileTo` 3 处（103/110 传 `onDone`，123 传 `null`）、
   `flyToFlat` 3 处（178 传 `onDone`，217/228 未传）。
   即 3 处未接 `onDone`，而非原写的"两处 flyTileTo、两处 flyToFlat 都不传"。

### 建议步骤

1. `main.ts` 丢弃 dead 动画前，先让它 `update()` 最后一次，或提供 `onCancel` 回调，
   保证 `onDone` 在取消路径上也一定被调用一次；
2. 把 `play.ts` 的 `CFG.anim.meld * 2 + 100` 兜底换成真正的 `onDone` 链；
3. 顺带处理 `board.ts` 牌墙重整动画——✅ 实测它用**约 274 个 `setTimeout`** 分波推进
   （原写"约 136 个"是误读：136 是 `FULL_WALL_COUNT` 牌数，`board.ts:513`）。
   实际构成：阶段 1 循环里约 136 个 + 阶段 2 循环里约 136 个 + 2 个阶段调度器；
   `board.ts` 里只有 6 处 `setTimeout` **书写点**，其余全在 `for` 循环内生成。
   而 `main.ts` 的后台标签页补偿只修正了补间的 `t0`（✅ 实测 `main.ts:316` 跳过 dead 动画），
   没修正这些 `setTimeout`。切回标签页时整段重整会挤在一帧里塌缩。
   建议改为由 ticker 按 `startAt` 驱动。

### 验证

需要在浏览器里人工确认：连续碰 / 杠 / 胡，以及切走标签页数秒再切回。
自动化用例覆盖不到观感，别只看 `npm test` 通过。

---

## 3. 其它待办

按投入产出排序，都是独立可做的。

### 3.1 `server.ts` 拆分（✅ 实测 1831 行，8 类职责）

✅ 实测这 8 类职责确实同居一室：房间状态机、协议分发（`handleMessage`，1344 行）、
连接生命周期、座位令牌鉴权（`seatTokenMatches`）、
HTTP 接口（`/health` `/metrics` `/api/rooms`，90–167 行）、
定时器（`scheduleActionTimer` / `scheduleDiceTimer` / `scheduleDealTimer`）、
静态服务接线（`serveStaticHandler`）、优雅退出（`SIGTERM`/`SIGINT`，1789–1790 行）。

建议拆成 `server/room.ts` / `protocol.ts` / `connections.ts` / `seat-auth.ts` /
`http-api.ts` / `timers.ts` / `bootstrap.ts`，`server.ts` 只做装配。

> ⚠️ 注意：`test/server.test.ts` 用 `await import('../server.ts')` 依赖
> `server.ts` 的**导出块（1820–1831 行）**，实测完整清单共 9 个：
> `buildDeck` / `buildTestDeck` / `buildReconnectState` / `sanitizeText` /
> `originAllowed` / `playerOrderOf` / `resetRoundState` / `getState` / `drawForSeat`。
> 拆分时这个文件必须继续 re-export 全部 9 个，否则测试直接挂掉。

### 3.2 未接单条消息的序号

✅ 实测属实：全仓仅 `server.ts:231` 一处注入 `seq`，位于 `broadcast()` 内，
`send()`（244 行）不注入。`WELCOME` / `DEAL` / `DRAW_BC` / `CLAIM_OFFER` /
`SELF_OPTIONS` / `RECONNECT_STATE` 这些点对点消息没有序号，客户端的跳号检测
发现不了它们丢失。建议在 `send()` 里也按连接维护一个序号。

### 3.3 UI 细节

- **30 处裸 `document.getElementById`**（`ui.ts` 倒计时、`win.ts` 再来一局浮层、
  `lobby.ts` 等），应统一收进 `main.ts` 的 `collectUIElements()`。
- **硬编码中文字面量**散落在 `public/src` 各模块，未走 `i18n/zh.ts` 字典。
  `claim-buttons.ts` 已经接好了，可以照它的模式推平其余文件。
  ⚠️ 原写"63 处"，实测**口径强相关、不可复现**：只算双引号内 CJK 是 45 处，
  算全部引号类型并排除注释是 88 处。数量级是"几十处"，但 63 这个数字不必当真。
- ✅ **15 个魔法 z-index**（0/1/2/9/10/11/12/20/30/35/40/50/55/60/9999）
  散在 `theme/`（原写"13 个"，漏计 `2` 与 `9999`），没有层级尺度，改动时容易踩。
  建议提为 token。其中 `9999` 属于 `perf.ts`，与下一条是同一件事。
- **缺圈风 / 局数 / 本场指示器**——顶栏只有方位、阶段、当前、余牌。对麻将来说是
  比较明显的缺失。
- **缺确认弹窗与 tooltip**：再来一局、出牌都是一次点击即生效，无二次确认；
  全站 0 个 `title` 属性。
- ✅ **`public/src/perf.ts`** 是一套平行的 UI（原写 `scripts/perf.ts`，路径错误；
  全仓仅此一处 `perf.ts`，`scripts/` 下只有 `perf-bench.ts`）：内联 style、
  自有调色板、`z-index:9999`（✅ 实测 203 行），完全绕开了 `theme/`。
  已用 `?perf=1` 门控，但样式仍应并回 token 体系。
  ⚠️ 原写"17 处内联 style"同样口径不可复现：只算 `style.` 属性赋值是 9 处，
  算上 `style=`/`cssText`/`setAttribute('style')` 是 26 处。

### 3.4 计分按玩家名聚合

✅ 实测属实：`server/stats.ts` 用 `Map<string, PlayerStats>` 以名字为 key
（`sessionStats`），同名玩家会共用一份累计计分。彻底解决需要稳定的
玩家身份（`seatToken` 每次占座都重新发放，不能用作持久 id）。
当前已加 `MAX_STATS_ENTRIES = 64` 上限防无界增长，语义问题仍在。

### 3.5 `public/src/animation.ts` 与 `animation/` 目录并存

✅ 根目录的 `animation.ts` 确实是 re-export 壳（`core.ts` / `tile-anims.ts` /
`wall-anims.ts` / `dice-anims.ts` 才是实现），调用方混用两条路径，建议统一到 `animation/`。

### 3.6 `npm run test:e2e` 指向一个会挂起的旧脚本

✅ 实测：`scripts/e2e-test.ts` 在 `NODE_ENV=test` 服务器下**运行 5 分 27 秒无任何输出**，
需手动 kill。`package.json` 的 `test:e2e` 仍指向它，而真正被维护的是
`scripts/e2e-accelerated.ts`（`test:e2e:fast`，40 用例全绿）。

建议二选一：删掉 `e2e-test.ts` 并把 `test:e2e` 指向 accelerated；
或直接废弃 `test:e2e` 脚本名，避免下一个人照着命令跑、白等 5 分钟。

### 3.7 本仓库仍有 3 处任务编号注释未清理

`npm run test:e2e` 之外最讽刺的一条：本文件结尾要求"注释里不要再留任务编号"，
但仓库里还有 3 处（均为 `P2`）：

- `public/src/board.ts:498` — `// P2 优化: 吸附到终末位姿 → 轻量替换 …`
- `public/src/wall-ops.ts:255` — `// ============ 飞行期间分帧预构建 (P2 优化: …) ============`
- `public/src/wall-ops.ts:374` — `// P2 优化: 传入 prebuild (飞行期间分帧预构建) …`

注：`P2` 在这里其实指的是"第二阶段动画"（phase 2），不是任务编号，
但字面上与"任务编号"规范冲突，建议改写为"阶段2"以消除歧义。

---

## 已知环境限制

- ✅ `npm run test:perf` 与 `test:visual` 走 Puppeteer，**本机没下载 Chrome**，跑不了：
  `Could not find Chrome (ver. 127.0.6533.99)`。需先 `npx puppeteer browsers install chrome`。
- ⚠️ 原写"CI 里这两步是带 Chrome 的环境"——**这是推断，非既定事实**。
  ✅ 实测 `.github/workflows/ci.yml` 里**没有任何 Chrome 安装步骤**，也没有 `PUPPETEER_*`
  环境变量或 `.npmrc`。CI 能跑通依赖的是 puppeteer 的**隐式 postinstall 自动下载**。
  风险点：`perf-bench` 那步（ci.yml 91–100 行）**没有** `continue-on-error`，
  一旦 postinstall 被跳过或下载失败，CI 会直接红；
  而 `visual-regression`（102–111 行）有 `continue-on-error: true`，不会阻塞。
  建议在 CI 里显式加一步 `npx puppeteer browsers install chrome`，别依赖隐式行为。
- 因此改动如果只影响渲染观感（不触及逻辑），本地无法自动验证，需要人工在浏览器里确认。

---

## 接手时的检查清单

```bash
npm run typecheck         # 类型
npx eslint .              # 静态检查
npm test                  # 120 单元用例
npm run build             # 构建（改过依赖结构就必须跑）
npm run test:e2e:fast     # 40 端到端用例（需先起测试服务器，见下）
npm run test:multi-round  # 连续多局稳定性
```

e2e 与多局回归都需要先起一台测试服务器（会用 `NODE_ENV=test` 压缩所有等待时长）：

```bash
npm run test:e2e:fast:server   # 等价于 NODE_ENV=test PORT=18080 node server.ts
```

改完记得：

- 新增 `lib/` 引用要同步 `vite.config.mjs` 的 `rollupOptions.external`
  （✅ 当前已有 3 项：`/lib/mahjong.ts`、`/lib/game-flow.ts`、`/lib/self-options.ts`）；
- 注释里不要再留任务编号和叙述改动历史的措辞
  （⚠️ 仓库里仍有 3 处 `P2` 未清理，见 3.7）；
- 别用 `npm run test:e2e`，它会挂起（见 3.6）。

---

## 附录：文档准确性核验记录

2026-08-31 对本文档的**每一条量化断言**做了实测复核（基线 commit `25376cd`）。

### 实测属实 ✅

| 断言                                                   | 实测结果                                                 |
| ------------------------------------------------------ | -------------------------------------------------------- |
| 工作区干净                                             | `git status --porcelain` 空                              |
| `typecheck` / `eslint` / 120 用例 / `build` / 多局回归 | 全部通过                                                 |
| e2e 40 用例                                            | 40 通过 / 0 失败                                         |
| `server.ts` 1831 行                                    | ✅                                                       |
| `engine.ts` 与 `server.ts` 存在 fork 重复              | ✅ 21 个同名流程函数                                     |
| `computeSelfOptions` 已上移 `lib/self-options.ts`      | ✅ `server.ts:559` 委托 `computeSelfOptionsPure`         |
| 30 处裸 `getElementById`                               | ✅ 精确 30（win 6 / lobby 11 / main 8 / scene 1 / ui 4） |
| 只有 `broadcast()` 注入 `seq`                          | ✅ 仅 `server.ts:231`                                    |
| `server/stats.ts` 按名聚合 + 64 上限                   | ✅                                                       |
| `animation.ts` 是 re-export 壳                         | ✅                                                       |
| 动画编排依赖 `setTimeout` 兜底                         | ✅ `play.ts:242` = `CFG.anim.meld * 2 + 100`             |
| dead 动画不触发 `onDone`                               | ✅ `main.ts:220`；`board.ts:510` 批量标记 dead           |
| 缺圈风 / 局数 / 本场指示器                             | ✅ 全仓 0 命中                                           |
| 缺确认弹窗、0 个 `title` 属性                          | ✅ 全仓 0 命中                                           |
| `perf.ts` 有 `z-index:9999`、已 `?perf=1` 门控         | ✅ 203 行 / perf.ts 内自门控                             |
| Puppeteer Chrome 未安装                                | ✅ `Could not find Chrome (ver. 127.0.6533.99)`          |

### 原文档不准确、已修正 ❌

| #   | 原断言                                | 实测                                        |
| --- | ------------------------------------- | ------------------------------------------- |
| 1   | 检查清单 `npm run test:e2e` = 40 用例 | 应为 `test:e2e:fast`；`test:e2e` 挂起 5m27s |
| 2   | 牌墙重整"约 136 个 `setTimeout`"      | 约 **274** 个（136 是牌数，非定时器数）     |
| 3   | "`lib/` 下 8 个左右"                  | `lib/` 只有 **3 个文件**（8 是共享函数数）  |
| 4   | "13 个魔法 z-index"                   | **15** 个（漏 `2`、`9999`）                 |
| 5   | "约 16 处复制粘贴"                    | **21** 个同名流程函数                       |
| 6   | `engine.ts` "约 60 个字段"            | **42** 个                                   |
| 7   | `perf.ts` 路径 `scripts/perf.ts`      | 实为 **`public/src/perf.ts`**               |

### 口径不可复现、已降级为定性描述 ⚠️

| 原断言                      | 实测区间                    | 说明                              |
| --------------------------- | --------------------------- | --------------------------------- |
| "63 处硬编码中文字面量"     | 45（双引号）/ 88（全引号）  | 数量级"几十处"成立，63 无对应口径 |
| "`perf.ts` 17 处内联 style" | 9（`style.`）/ 26（全口径） | 同上                              |

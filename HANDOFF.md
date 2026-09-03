# 交手文档

> **2026-09-03 交付更新**：下方全部待办（第 2 项 + 3.1–3.8 + CI Chrome 显式安装）已全部完成，
> 全套验证绿：`typecheck` / `eslint` / `format:check` / 120 单测 / `build` / `test:e2e:fast`(40) /
> `test:multi-round`(3 局) / `test:engine-smoke`。各项完成方式见各节内「本次交付」标注。
> `server.ts` 已拆为装配层(289 行) + `server/` 8 个模块; 单机与联机两端仍共用 `lib/game-core.ts`。

当前分支：`refactor/game-core`（第 1 项架构重构已完成）。
`npm run typecheck` / `eslint .` / `npm test`（120 用例）/ `npm run build` /
`test:e2e:fast`（40 用例）/ `test:multi-round`（3 局）/ `test:engine-smoke`
全部通过。重构前基线 `25376cd` 的验证结果见文末附录。

下面是**已知但尚未处理**的事项，按优先级排列。每项都写清了背景、影响面、建议步骤与验证方式。

> **文档可靠性说明（2026-08-31 全量核验）**：本文件原先的所有量化断言已逐条实测复核，
> 其中 7 处不准确，均已在本版修正，并以 ✅ 标注实测属实的结论。
> 详见文末「附录：文档准确性核验记录」。引用本文件的数字前请先扫一遍该附录。

---

## 1. ✅ 已完成：抽取 `lib/game-core.ts`

**状态：已在分支 `refactor/game-core` 完成**（基线 `25376cd`，备份标签 `backup/pre-refactor-20260831`，
文件快照在仓库外 `queju_backup_20260831/`）。下面保留问题背景与实现约定，供后续维护参考。

### 问题（重构前）

单机引擎 `public/src/single-player/engine.ts`（✅ 实测 1179 行）是 `server.ts` 的一份 fork。
两个实现各自维护一份游戏流程，只有**规则类纯函数**是共享的。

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
20 处仍是同一类隐患。

### 方案（已落地）

一局的**全部**流程状态机收敛进 `lib/game-core.ts` 的 `GameCore` 类，21 个同名函数
只剩一份实现；两端各自提供一个 `GameHost` 适配器，把 I/O 注进去。

```
lib/game-core.ts   GameCore  —— 一局状态机 (牌堆/手牌/副露/回合/认领/结算)
   ↑                            所有 I/O 走 GameHost 接口
   ├── server.ts                服务端适配器: WebSocket 广播、tick 定时器、
   │                            logger、座位计分、清座时持久化
   └── single-player/engine.ts  单机适配器: 本地回调派发、setTimeout、3 个 AI bot
```

`GameHost` 的关键方法（`lib/game-core.ts` 顶部有完整注释）：

- **消息**：`broadcast` / `broadcastRoom` / `sendToSeat` /
  `sendTileToAll(owner, build)`（发牌、摸牌按接收者过滤：自己看牌面、他人看背面）/
  `offerClaim`（服务端发 CLAIM_OFFER；单机只邀请人类、其余交给 AI）/
  `offerSelfOptions`
- **定时器**：`schedule` / `cancel` / `clearAutoTimers` / `scheduleActionTimer` /
  `scheduleDiceTimer` / `scheduleDealTimer`
- **座位与计分**：`isOccupied` / `seatName` / `getScore` / `addScore` /
  `getDealerWins` / `addDealerWin` / `clearDealerWins`
- **生命周期钩子**（单机靠它们驱动 AI）：`onRoundReset` / `onDiceTurn` / `onDealReady` /
  `onTurnReady` / `onRoundEnd` / `persistStats`

**依赖方向的硬约束**：`lib/` 不得反向 import `public/`。所以 `MSG` / `PHASE` /
`DICE_ORDER` 由 `host.proto` 注入，而不是直接 import `public/proto/protocol.mjs`
——后者在浏览器里是 `/proto/protocol.mjs`（由 `server/static.ts` 提供），
在 Node 下却会被解析成文件系统根路径而失败。

### 实测收益

| 文件                        | 重构前    | 重构后                     |
| --------------------------- | --------- | -------------------------- |
| `server.ts`                 | 1831      | **1165**                   |
| `single-player/engine.ts`   | 1179      | **533**（只剩适配器 + AI） |
| `lib/game-core.ts`          | —         | **1040**（新增，两端共用） |
| 打包产物 `assets/game-*.js` | 133.79 kB | **123.61 kB**              |

### 过程中修掉的两个真实缺陷

1. **`resetRoundState()` 不重置 `phase`**。原实现沿用调用方各自补一句 `phase = WAITING`，
   收敛时漏掉一处，导致全员断线兜底后服务器卡在非 WAITING 阶段、新玩家入座不再自动开局
   （e2e 场景 4 直接超时暴露）。现已把 `phase = WAITING` 收回 `resetRoundState()` 内部。
2. **`GameCore` 构造函数回调了 `host`**。构造函数里调 `resetRoundState()` →
   `host.clearAutoTimers()`，而此时 engine 的 `this.core` 还没被赋值，直接抛
   `Cannot read properties of undefined`。构造函数现只做纯字段初始化，
   需要 `host` 参与的清理留给调用方显式调用。**不要在构造函数里调用注入的回调。**

### 新增的测试覆盖

单机引擎此前**零自动化覆盖**——它 import `/lib/*.ts` 绝对 URL，Node 会解析到文件系统根
路径而失败，无法被测试导入。新增：

- `scripts/_lib-resolver.mjs` — Node 侧解析钩子，把 `/lib/*` 映射到项目 `lib/`。
  注意它**自注册**（内部调 `module.register(import.meta.url)`）；只加
  `--import` 是不够的，`--import` 仅执行模块，不会把 `resolve` 导出注册成钩子。
- `scripts/engine-smoke.ts` + `npm run test:engine-smoke` — 在 Node 下驱动
  `LocalEngine` 走完骰子 → 发牌 → 出牌 → 碰牌 → 胡牌结算，校验状态机不变量
  （含"手牌长度 = (4 − 副露数) × 3 + 1"这条正是当初出缺陷的不变式）。

### 验证

```bash
npm run typecheck && npx eslint . && npm test
npm run build
npm run test:e2e:fast       # 40 用例，WebSocket 客户端直连（需先起测试服务器）
npm run test:multi-round    # 3 局连续稳定性（同上）
npm run test:engine-smoke   # 单机引擎冒烟（约 3 分钟，不需要服务器）
```

> ⚠️ **不是 `npm run test:e2e`**。40 用例在 `scripts/e2e-accelerated.ts` 里，
> 只有 `test:e2e:fast` 会跑它。`npm run test:e2e` 指向的是旧的 `scripts/e2e-test.ts`，
> ✅ 实测该脚本会**挂起超过 5 分钟无输出**（tail 缓冲下全程无打印），必须手动 kill。
> 它已被 `e2e-accelerated.ts` 取代，见 3.6。

### 注意

往 `lib/` 加新文件并被 `public/` 引用时，**必须同步加进 `vite.config.mjs` 的
`rollupOptions.external`**，否则 `npm run build` 会报
`Rollup failed to resolve import`。这个坑踩过两次（本次加 `/lib/game-core.ts` 时又踩了）。

改 `GameCore` 时**两端都要跑**：联机走 `test:e2e:fast` + `test:multi-round`，
单机走 `test:engine-smoke`。只跑一边等于没验证——这正是 fork 时代出缺陷的原因。

---

## 2. ✅ 已完成：动画编排改为回调 / 调度器驱动

**优先级：中 · 风险：中 · 本次交付完成**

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

### 本次交付

- `animation/core.ts`：`tweenBody` 增加 `finish()` 收尾入口（幂等）——正常完成、
  被 `cancelAnimsFor` 取消、外部调 `finish` 三条路径都吸附终末位姿并触发一次 `onDone`；
- `main.ts`：主循环丢弃 dead 动画前先调 `a.finish()`，等待 `onDone` 的编排逻辑不再挂起；
- `handlers/play.ts`：`CFG.anim.meld * 2 + 100` 兜底 setTimeout 已删除，
  副露改为每张牌各自 `onDone` 吸附（`settle(obj, along)`）；
- `animation/scheduler.ts`（新增）：rAF 驱动的时间轴任务队列，`board.ts` 牌墙重整的
  ~274 个 `setTimeout` 全部改为 `scheduleAt` 任务；后台标签页冻结、恢复时
  `offsetScheduledTasks` 与补间 `t0` 同源无缝续播；任务异常被捕获不打断主循环。

### 验证

自动化全绿（engine-smoke / e2e / multi-round）。浏览器观感仍需人工确认：
连续碰 / 杠 / 胡，以及切走标签页数秒再切回。

---

## 3. 其它待办

按投入产出排序，都是独立可做的。

### 3.1 ✅ 已完成：`server.ts` 拆分

✅ 实测这 8 类职责确实同居一室：房间状态机、协议分发（`handleMessage`，1344 行）、
连接生命周期、座位令牌鉴权（`seatTokenMatches`）、
HTTP 接口（`/health` `/metrics` `/api/rooms`，90–167 行）、
定时器（`scheduleActionTimer` / `scheduleDiceTimer` / `scheduleDealTimer`）、
静态服务接线（`serveStaticHandler`）、优雅退出（`SIGTERM`/`SIGINT`，1789–1790 行）。

已完成拆分。`server.ts` 只做装配 + 进程生命周期 + re-export（1170 → 289 行）：

| 模块                    | 职责                                                                     |
| ----------------------- | ------------------------------------------------------------------------ |
| `server/room.ts`        | 座位表(唯一权威) / broadcast·send(连接级 seq) / 占座三分支 / 重连状态包  |
| `server/protocol.ts`    | C→S 协议分发 (JOIN/ROLL_DICE/START_DEAL/TEST_DEAL/RESTART/DISCARD/CLAIM) |
| `server/connections.ts` | WebSocketServer / 心跳 / 准入(上限·per-IP·Origin) / 断线清座与兜底       |
| `server/timers.ts`      | 防挂机自动代打 (getCore 晚绑定工厂)                                      |
| `server/http-api.ts`    | /health /metrics /api/rooms                                              |
| `server/seat-auth.ts`   | seatToken 校验 (3s 宽限)                                                 |
| `server/ws-ext.d.ts`    | ws 模块业务字段扩展 (原在 server.ts 内)                                  |
| 既有                    | scheduler / security / static / stats / logger / test-deck / types       |

装配顺序见 `server.ts`：`createRoom()` → `createAutoTimers(() => core)` →
`serverHost` → `new GameCore(host)` → `room.core` 晚绑定 →
`room.handleMessage = protocol.handleMessage` → `setupConnections` →
`room.onSeatResumed = checkAllDisconnected`。

> ✅ `test/server.test.ts` 依赖的 9 个导出（`buildDeck` / `buildTestDeck` /
> `buildReconnectState` / `sanitizeText` / `originAllowed` / `playerOrderOf` /
> `resetRoundState` / `getState` / `drawForSeat`）已全部继续从 `server.ts`
> re-export，且 `buildReconnectState` / `resetRoundState` / `getState` / `drawForSeat`
> 绑定到装配后的 room 实例方法，测试操作的状态与运行实例是同一份。

### 3.2 ✅ 已完成：单条消息序号

`send()`（现 `server/room.ts`）已按连接维护 `_outSeq`：每个连接看到的 S→C
消息序号严格连续递增，广播与点对点共用同一把连接级序号——客户端的跳号检测
因此覆盖"仅发给自己的消息丢失"（WELCOME / DEAL / DRAW_BC / CLAIM_OFFER /
SELF_OPTIONS / RECONNECT_STATE）。不能用全局序号：广播发给 A 的 seq 与仅发给
B 的 seq 会互相插空，A 会把 B 的专属序号当成自己的跳号。

### 3.3 ✅ 已完成：UI 细节（全部子项）

- ✅ **30 处裸 `document.getElementById` 已收敛**（`ui.ts` 倒计时、`win.ts` 再来一局浮层、
  `lobby.ts` 等），应统一收进 `main.ts` 的 `collectUIElements()`。
- **硬编码中文字面量**散落在 `public/src` 各模块，未走 `i18n/zh.ts` 字典。
  `claim-buttons.ts` 已经接好了，可以照它的模式推平其余文件。
  ⚠️ 原写"63 处"，实测**口径强相关、不可复现**：只算双引号内 CJK 是 45 处，
  算全部引号类型并排除注释是 88 处。数量级是"几十处"，但 63 这个数字不必当真。
  ✅ 本次交付：全部用户可见文案（toast/按钮/提示/aria-label，约 40 处）已走
  `i18n/zh.ts`（含 `fmtFill` 占位符填充）；console 调试日志与麻将牌字面
  （'東'/'萬'/'庄' 等游戏数据）按约定保留原文。
- ✅ **15 个魔法 z-index**（0/1/2/9/10/11/12/20/30/35/40/50/55/60/9999）
  散在 `theme/`（原写"13 个"，漏计 `2` 与 `9999`），没有层级尺度，改动时容易踩。
  建议提为 token。其中 `9999` 属于 `perf.ts`，与下一条是同一件事。
  ✅ 本次交付：`tokens.css` 新增 15 档 `--z-*` 层级尺度（bg→deco→hint→hud→
  bar→center→toast→win→loader→error→debug），全部 CSS 与 perf.ts 已引用 token，
  零裸数字残留。
- ✅ **圈风 / 局数 / 本场指示器已补齐**——顶栏新增「圈局」芯片，
  `GameCore.roundMeta()` 为数据源（圈风=每四局一圈，本场=庄家连庄次数），
  PHASE/RECONNECT_STATE 消息附带；开局自动理牌一并补上。
- ✅ **确认弹窗与 tooltip 已补**：再来一局按钮二次确认（首次点击进入 3s 确认态，
  防结算弹窗关闭瞬间误触；出牌是高频操作不加确认）；全站 15 个 `title`
  （`data-i18n-title` 机制，`applyI18n` 统一填充）。
- ✅ **`public/src/perf.ts`** 是一套平行的 UI（原写 `scripts/perf.ts`，路径错误；
  全仓仅此一处 `perf.ts`，`scripts/` 下只有 `perf-bench.ts`）：内联 style、
  自有调色板、`z-index:9999`（✅ 实测 203 行），完全绕开了 `theme/`。
  已用 `?perf=1` 门控，但样式仍应并回 token 体系。
  ⚠️ 原写"17 处内联 style"同样口径不可复现：只算 `style.` 属性赋值是 9 处，
  算上 `style=`/`cssText`/`setAttribute('style')` 是 26 处。
  ✅ 本次交付：静态样式收进 `theme/perf.css`（`.perf-hud` 系列 class，层级/字号
  引用 tokens.css，阈值色定义 `--perf-ok/warn/bad` 局部变量）；阈值配色改输出
  `var(--perf-*)`；剩余内联仅为运行时动态值（拖拽坐标/显隐/条宽百分比）。

### 3.4 ✅ 已完成：稳定玩家身份（playerId）

客户端 `network.ts` 生成 localStorage 持久 UUID（`mj_player_id`），JOIN 时携带；
服务端 `Seat.playerId` 存储，`stats.ts` 以 `id:<playerId>` 为聚合 key
（值内保留最近显示名），`name:` 前缀退回路径兼容不带 playerId 的旧客户端与
e2e 脚本。同名不同人不再共用计分，改名不丢分；重连时身份以连接携带为准刷新。
与 seatToken 的分工：token 是本次占座所有权凭证（sessionStorage，防踢人），
playerId 是跨会话身份（localStorage，计分聚合）。

### 3.5 ✅ 已完成：统一到 `animation/`

`public/src/animation.ts` re-export 壳已删除，6 个调用方（handlers×4 / board /
interaction）全部直连 `animation/tile-anims.ts`、`animation/wall-anims.ts`、
`animation/core.ts`。

### 3.6 ✅ 已完成：`test:e2e` 已指向加速脚本

`scripts/e2e-test.ts`（会挂起 5 分 27 秒的旧脚本）已删除，
`test:e2e` 与 `test:e2e:fast` 均指向 `scripts/e2e-accelerated.ts`（40 用例）。
`eslint.config.mjs` 的脚本豁免清单同步更新。

### 3.7 ✅ 已清理：3 处形似任务编号的 `P2` 注释

本文件结尾要求"注释里不要再留任务编号"，但仓库里曾有 3 处 `P2`：

- `public/src/board.ts:498`、`public/src/wall-ops.ts:255`、`public/src/wall-ops.ts:374`

`P2` 在这里其实指"第二阶段动画"（phase 2），不是任务编号 —— 同文件
`wall-ops.ts:256` 就写着"重整动画**阶段2** 期间"。但字面上与任务编号无法区分，
已统一改写为"阶段2 优化"消除歧义。

### 3.8 ✅ 已完成：全量格式化

`npm run format` 已全量执行（本次交付的改动 + 历史遗留 17 个文件），
`format:check` 全绿。

清单：`lib/self-options.ts`、`public/src/{ui,lobby,scene,main}.ts`、
`public/src/animation/wall-anims.ts`、`public/src/handlers/{dice-deal,play,reconnect,win}.ts`、
`public/src/i18n/zh.ts`、`public/src/theme/{game,lobby,tokens}.css`、`server.ts`、
`server/stats.ts`、`test/deal-idempotency.test.ts`、`README.md`、
`public/src/single-player/engine.ts`。

> 注：本次交付的格式化与逻辑改动在同一工作区内完成，未拆成独立提交——
> 若后续要回溯逻辑 diff，用 `git log -p` 按 hunk 阅读时注意区分纯格式化块。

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
  ✅ 本次交付：ci.yml 已显式加 `npx puppeteer browsers install chrome` 步骤
  （`if: matrix.node-version == 24`，恰好覆盖 perf-bench / visual-regression 两个 job）。
- 因此改动如果只影响渲染观感（不触及逻辑），本地无法自动验证，需要人工在浏览器里确认。

---

## 接手时的检查清单

```bash
npm run typecheck         # 类型
npx eslint .              # 静态检查
npm test                  # 120 单元用例
npm run build             # 构建（改过依赖结构就必须跑）
npm run test:e2e:fast     # 40 端到端用例（需先起测试服务器，见下）
npm run test:multi-round  # 连续多局稳定性（同上）
npm run test:engine-smoke # 单机引擎冒烟（约 3 分钟，不需要服务器）
```

e2e 与多局回归都需要先起一台测试服务器（会用 `NODE_ENV=test` 压缩所有等待时长）：

```bash
npm run test:e2e:fast:server   # 等价于 NODE_ENV=test PORT=18080 node server.ts
```

> ⚠️ **起服务器前先确认 18080 没被上一次的进程占着**。旧进程不会自己退出，
> 新实例会 `EADDRINUSE` 静默失败，于是你"测"的其实是上一版代码 —— 这个坑本次踩了两次。
> 检查：`curl -s http://localhost:18080/health`（看 `uptime` 字段是不是刚起的）。
> Windows 下按端口杀进程：
> `Get-NetTCPConnection -LocalPort 18080 -State Listen | %{ Stop-Process -Id $_.OwningProcess -Force }`

改完记得：

- 新增 `lib/` 引用要同步 `vite.config.mjs` 的 `rollupOptions.external`
  （✅ 当前已有 3 项：`/lib/mahjong.ts`、`/lib/game-flow.ts`、`/lib/self-options.ts`）；
- 注释里不要再留任务编号和叙述改动历史的措辞
  （✅ 3 处形似任务编号的 `P2` 注释已改写为"阶段2"，见 3.7；
  ⚠️ 但 `npm run format:check` 本身在 master 上就是红的，见 3.8）；
- 别用 `npm run test:e2e`，它会挂起（见 3.6）。

---

## 附录：文档准确性核验记录

2026-08-31 对本文档的**每一条量化断言**做了实测复核（基线 commit `25376cd`，
即**重构前**的状态；重构后的行数等见第 1 节表格）。

重构完成后在分支 `refactor/game-core` 上重跑了同一套验证，结果一致：
`typecheck` / `eslint .` / 120 单元用例 / `build` / 40 e2e / 3 局多局回归 /
单机引擎冒烟，全部通过。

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

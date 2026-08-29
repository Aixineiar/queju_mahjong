# 交手文档

当前状态：`npm run typecheck` / `eslint .` / `node --test`（120 用例）/ `npm run build` /
`e2e-accelerated`（40 用例）/ 多局回归 全部通过，工作区干净。

下面是**已知但尚未处理**的事项，按优先级排列。每项都写清了背景、影响面、建议步骤与验证方式。

---

## 1. 架构重构：抽取 `lib/game-core.ts`

**优先级：高 · 风险：高 · 建议单独一个分支做**

### 问题

单机引擎 `public/src/single-player/engine.ts`（约 1100 行）是 `server.ts` 的一份 fork。
两个实现各自维护一份游戏流程，目前只有**规则类纯函数**是共享的（`lib/` 下 8 个左右）：

- 共享：`canWin` / `calcScore` / `tenpai` / `tileKey` / `validateDiscard` /
  `resolveClaim`（胜者选择）/ `calcNextDealer` / `computeSelfOptionsPure`
- 复制粘贴（约 16 处）：`buildDeck`、`playerOrderOf`、`wallRemaining`、`takeFromHand`、
  `snapshotHandsOut`、`snapshotMeldsOut`、`resetRoundState`、`startDicePhase`、
  `rollDiceFor`、`nextDice`、`runDealSequence`、`finishDeal`、`drawForSeat`、
  `advanceTurn`、`handleDraw`、`performDiscard`、`doKong`、
  `doWin` 的结算部分、`resolveClaims` 的副露应用部分

**这种重复已经出过一次真实缺陷**：`computeSelfOptions` 曾被复制进 engine.ts，那份把
"胡牌手牌长度"写死成 `14 / 13`——只在零副露时成立。结果碰 / 杠之后单机模式永远判不出
自摸胡、也拿不到听牌提示。该 fork 已通过把它上移到 `lib/self-options.ts` 修掉，但其余
16 处仍是同一类隐患。

### 目标

把 `server.ts` 中约 800 行的纯流程逻辑抽成 `lib/game-core.ts`，以依赖注入的方式接收
`broadcast` / `send` / 定时器，然后让 `engine.ts` 瘦身为一层 AI 适配器。

### 难点

- `server.ts` 有 18 个模块级可变 `let`（`deck` / `hands` / `melds` / `dealCursor` /
  `phase` / `currentTurn` …）。抽纯函数需要把它们收敛成一个可传递的状态对象，
  或者把 `server.ts` 改写成持有一个 `GameCore` 实例。
- `engine.ts` 是 class（约 60 个字段），与函数式状态机形态不同，统一形态需要取舍。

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
npm run test:e2e        # 40 用例，WebSocket 客户端直连
npm run test:multi-round
```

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
3. 因此调用方（两处 `flyTileTo`、两处 `flyToFlat`）干脆都不传 `onDone`，退回 `setTimeout`。

### 建议步骤

1. `main.ts` 丢弃 dead 动画前，先让它 `update()` 最后一次，或提供 `onCancel` 回调，
   保证 `onDone` 在取消路径上也一定被调用一次；
2. 把 `play.ts` 的 `CFG.anim.meld * 2 + 100` 兜底换成真正的 `onDone` 链；
3. 顺带处理 `board.ts` 牌墙重整动画——它用约 136 个 `setTimeout` 分波推进，
   而 `main.ts` 的后台标签页补偿只修正了补间的 `t0`，没修正这些 `setTimeout`。
   切回标签页时整段重整会挤在一帧里塌缩。建议改为由 ticker 按 `startAt` 驱动。

### 验证

需要在浏览器里人工确认：连续碰 / 杠 / 胡，以及切走标签页数秒再切回。
自动化用例覆盖不到观感，别只看 `npm test` 通过。

---

## 3. 其它待办

按投入产出排序，都是独立可做的。

### 3.1 `server.ts` 拆分（1831 行，8 类职责）

目前一个文件里同时装着：房间状态机、协议分发、连接生命周期、座位令牌鉴权、
HTTP 接口（`/health` `/metrics` `/api/rooms`）、定时器、静态服务接线、优雅退出。

建议拆成 `server/room.ts` / `protocol.ts` / `connections.ts` / `seat-auth.ts` /
`http-api.ts` / `timers.ts` / `bootstrap.ts`，`server.ts` 只做装配。

> 注意：`test/server.test.ts` 依赖 `server.ts` 导出的若干内部函数
> （`resetRoundState` / `getState` / `drawForSeat` / `buildReconnectState` / …），
> 拆分时要一并调整导入来源，别让测试直接挂掉。

### 3.2 未接单条消息的序号

只有 `broadcast()` 注入 `seq`。`WELCOME` / `DEAL` / `DRAW_BC` / `CLAIM_OFFER` /
`SELF_OPTIONS` / `RECONNECT_STATE` 这些点对点消息没有序号，客户端的跳号检测
发现不了它们丢失。建议在 `send()` 里也按连接维护一个序号。

### 3.3 UI 细节

- **30 处裸 `document.getElementById`**（`ui.ts` 倒计时、`win.ts` 再来一局浮层、
  `lobby.ts` 等），应统一收进 `main.ts` 的 `collectUIElements()`。
- **63 处硬编码中文字面量**散落在 `public/src` 各模块，未走 `i18n/zh.ts` 字典。
  `claim-buttons.ts` 已经接好了，可以照它的模式推平其余文件。
- **13 个魔法 z-index**（0/1/9/10/11/12/20/30/35/40/50/55/60）散在
  `theme/game.css`，没有层级尺度，改动时容易踩。建议提为 token。
- **缺圈风 / 局数 / 本场指示器**——顶栏只有方位、阶段、当前、余牌。对麻将来说是
  比较明显的缺失。
- **缺确认弹窗与 tooltip**：再来一局、出牌都是一次点击即生效，无二次确认；
  全站 0 个 `title` 属性。
- `scripts/perf.ts` 是一套平行的 UI：17 处内联 style、自有调色板、`z-index:9999`，
  完全绕开了 `theme/`。已用 `?perf=1` 门控，但样式仍应并回 token 体系。

### 3.4 计分按玩家名聚合

`server/stats.ts` 以名字为 key，同名玩家会共用一份累计计分。彻底解决需要稳定的
玩家身份（`seatToken` 每次占座都重新发放，不能用作持久 id）。当前已加 64 条上限
防无界增长，语义问题仍在。

### 3.5 `public/src/animation.ts` 与 `animation/` 目录并存

根目录的 `animation.ts` 现在是 re-export 壳，`animation/` 下才是实现。
调用方混用两条路径，建议统一到 `animation/`。

---

## 已知环境限制

- `npm run test:perf` 与 `test:visual` 走 Puppeteer，**本机没下载 Chrome**，跑不了。
  需先 `npx puppeteer browsers install chrome`。CI 里这两步是带 Chrome 的环境。
- 因此改动如果只影响渲染观感（不触及逻辑），本地无法自动验证，需要人工在浏览器里确认。

---

## 接手时的检查清单

```bash
npm run typecheck        # 类型
npx eslint .             # 静态检查
npm test                 # 120 单元用例
npm run build            # 构建（改过依赖结构就必须跑）
npm run test:e2e         # 40 端到端用例
npm run test:multi-round # 连续多局稳定性
```

改完记得：新增 `lib/` 引用要同步 `vite.config.mjs` 的 `rollupOptions.external`；
注释里不要再留任务编号（P0-1 / P2-7 之类）和叙述改动历史的措辞。

# 雀局 · 联机麻将

> 四人局域网联机 3D 麻将 · 服务器权威架构 · Node.js + WebSocket + Three.js

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.18-brightgreen.svg)](./package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0%20strict-blue.svg)](./tsconfig.json)
[![CI](https://github.com/Aixineiar/queju_mahjong/actions/workflows/ci.yml/badge.svg)](https://github.com/Aixineiar/queju_mahjong/actions/workflows/ci.yml)

**当前版本：v2.4.0** · [更新日志](./CHANGELOG.md)

## 界面预览

### 雀局入口

![雀局入口界面](docs/images/lobby-v2.png)

输入名字，选择联机座位、创建或加入房间码，或开始单机训练。

### 对局界面

![雀局对局界面](docs/images/gameplay-v2.png)

对局界面：左侧「对局」面板、右侧「场况」面板、左下战况记录与底部行动坞。

### 历史界面存档（旧版 UI）

> 以下三张为旧版界面截图，仅作历史存档；当前界面见上方两张新图。

![旧版对局画面](docs/images/gameplay.png)

旧版 3D 对局画面（「雅座」茶室风界面：顶部状态胶囊 / 四角玩家小卡 / 右上工具弹卡 / 底部行动坞）

![旧版大厅选座](docs/images/lobby.png)

旧版大厅：输入名字、选择联机座位，或直接进入单机对战

![旧版等待开局](docs/images/table.png)

---

## 快速开始

```bash
npm install
npm start
```

打开 `http://localhost:8080` 进入大厅，输入名字后：

- **联机**：选一个座位 → 「进入牌桌」，把终端里打印的**局域网地址**发给其他三人
- **多房间**：在「房间码」模块创建一个 4 位码，牌友在大厅输入同一码即可同桌（互不干扰）
- **单机**：直接点「开始训练」，你固定坐南位（座位 0），与 3 个 AI 对局

> 需要 Node.js ≥ 22.18 (原生直跑 TypeScript 的 type-stripping 自 22.18 起默认开启)。

---

## 功能

|              |                                                                                                                                                                                                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **联机**     | 局域网 4 人实时对战，服务端权威判定，客户端不做任何规则决策                                                                                                                                                                                                                                                                                             |
| **单机**     | 3 个 AI 自动投骰 / 发牌 / 出牌 / 认领 / 自摸 / 续杠 / 再来一局                                                                                                                                                                                                                                                                                          |
| **3D 牌桌**  | 中式茶室厅堂（3780×3780×2940 mm，1 世界单位 = 35 mm）：截面扫掠线脚桌框 + 车削桌腿（真实 720 mm 桌高）+ 黄铜包角；4 梁 4×4 井口天花 + 850×1300 格栅窗 + 900 mm 起鼓墙裙 + 折叠屏风 + 盆景字画；单张绒布桌面（中挖骰盘孔）+ 12 骨旋转对称宫灯 + 四角宫灯；三段式布光 + 实时阴影 + 体积窗光 + 轻量后期。牌面来自矢量素材烘焙的 WebP 图集，单张图集 274 KB |
| **界面**     | 顶栏胶囊 + 左侧「对局」常驻面板（4 行玩家：分数/副露/弃牌/手牌/当前倒计时/听牌提示）+ 右侧「场况」常驻面板（余牌大进度、最近弃牌流、6 个平铺操作 + 余牌统计 Tab）+ 左下常驻战况日志 + 底部常驻行动坞；桌面 3D 全屏、窄屏上拉面板                                                                                                                        |
| **断线重连** | 大厅 30 秒重连窗口；游戏中座位保留 5 分钟，断线 30 秒后可由他人顶替，5 分钟清座后空位仍可补人接手手牌；重连后按服务端权威游标完整恢复牌墙 / 手牌 / 副露 / 认领窗口                                                                                                                                                                                      |
| **多房间**   | 房间码隔离的多个对局（单进程），`?room=CODE` 直达；空房间自动回收                                                                                                                                                                                                                                                                                       |
| **对局战报** | 每局结算自动落盘 JSON（手牌 / 副露 / 番型明细 / 各家总分），目录 `game-records/`                                                                                                                                                                                                                                                                        |
| **消息序号** | S→C 消息带 `seq`，客户端检测到跳号（丢消息）会主动断开重连，避免状态静默错位                                                                                                                                                                                                                                                                            |
| **座位令牌** | 服务端下发 `seatToken`，防止同名玩家互相踢座                                                                                                                                                                                                                                                                                                            |
| **听牌提示** | 自摸时提示「打 X 听 Y」，由服务端按真实牌型拆分计算；已扣除弃牌/副露中的可见牌（绝张不再提示）                                                                                                                                                                                                                                                          |
| **键盘操作** | 出牌阶段 `←/→` 选牌、`Enter/Space` 打出、`Esc` 取消；`H` 帮助、`M` 静音；HUD 有选中牌文字回显（`aria-live`）                                                                                                                                                                                                                                            |
| **音效**     | WebAudio 现场合成（落牌/摸牌/骰子/碰杠/胡牌/倒计时），设置面板可静音并持久化；不引入任何音频文件                                                                                                                                                                                                                                                        |
| **记牌器**   | 右侧「场况」面板的「余牌统计」Tab 按花色显示「已见 / 剩余」，只统计自己手牌 + 全部弃牌 + 全部副露，绝不读取他人暗手                                                                                                                                                                                                                                     |
| **动画速度** | 1× / 2× 切换；`prefers-reduced-motion` 自动关闭过渡                                                                                                                                                                                                                                                                                                     |
| **无障碍**   | `:focus-visible` 统一焦点环；`prefers-contrast: more` 高对比令牌；分数用 ▲/▼ + 符号双重编码；行动玩家有「当前」文字徽标                                                                                                                                                                                                                                 |
| **移动端**   | **实验性**：仅 DevTools 设备模拟（390×844 / 360×800 / 844×390 / 812×375）验证过，**未做真机验证**；竖屏专用 fov 74 / dist 27.5 / maxDistance 38，14 张手牌全在屏内；横屏矮窗 fov 60 / dist 22 / maxDistance 40 / targetY -3.5，同屏可见骰盘 + 四个弃牌区 + 14 张手牌，左侧单行玩家条（点击展开）、战况一行 ticker、右侧贴边图标抽屉                     |
| **多语言**   | 设置面板一键切换 中文 / English（`localStorage.mj_locale`，默认跟随浏览器语言）；动态文案（toast/按钮/日志/结算/倒计时/玩家标签）同样走运行时字典                                                                                                                                                                                                       |
| **战报回放** | 每局战报可在 `replay.html` 浏览：番型明细 / 各家手牌与副露 / 总分；支持复制深链（`#record=…`）与下载 JSON                                                                                                                                                                                                                                               |

---

## 操作

| 操作        | 效果                       |
| ----------- | -------------------------- |
| 左键点手牌  | 选中高亮                   |
| 右键        | 打出已选中的牌             |
| ← / →       | 键盘移动选中（出牌阶段）   |
| Enter/Space | 打出选中的牌（键盘）       |
| Esc         | 取消选中 / 收起弹卡        |
| 左键拖手牌  | 整理手牌（插入到目标位置） |
| 左键拖空白  | 旋转视角                   |
| 滚轮 / 双指 | 缩放                       |
| H           | 打开 / 关闭帮助            |
| M           | 静音切换                   |

出牌有 60 秒倒计时，超时由服务端自动代打（优先打出刚摸到的那张）。

### 界面结构

| 区域         | 内容                                                                                                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 顶栏         | 雀印 · 房间码 · 圈局 · 余牌（数字 + 进度条）· 方位 · 阶段 · 当前行动者，始终可见                                                                    |
| 左侧「对局」 | 4 行玩家：方位字 + 名字 + 标签（你/庄/离线/AI）、累计分（▲/▼）、副露/弃牌/手牌数、当前行动者高亮 + 剩余秒数、自己一行额外显示听牌提示               |
| 右侧「场况」 | 余牌大进度、庄家/当前/阶段/房间、最近 6 条弃牌流、整理/自动理牌/速度/音效/帮助/设置（全部平铺）；「余牌统计」为第二个 Tab                           |
| 左下战况     | 常驻日志（最近 8 条可视，可滚动），底边距手牌 ≥20px；1280×800 与 1400×900 均不压牌                                                                  |
| 底部行动坞   | 当前主行动（投骰/发牌/打出/碰/杠/胡/过/再来一局）常驻；无行动时显示「等待其他玩家 / 等待 X 行动」                                                   |
| 窄屏 <768    | 顶部压缩为余牌/阶段/当前；底部「对局 / 场况 / 战况」三 Tab 上拉面板；面板展开时 3D 上移缩小；面板折叠状态存 `localStorage.mj_ui_left / mj_ui_right` |
| 横屏矮窗     | 高度≤520：左侧 4 方位单行条（点击展开 200px 浮层）、战况一行 ticker、右侧贴边图标抽屉；骰盘与四个弃牌区同屏，行动坞压扁固定在 14 张手牌下方         |

---

## 玩法与规则

### 基本流程

会话首局投骰定庄 → 数点数定开牌位置 → 跳牌发牌（庄家 14 张，闲家 13 张）→ 轮流摸打 → 碰 / 杠 / 胡 → 结算或流局。

- **杠后补牌**：从牌墙尾摸，头尾游标相遇即流局
- **抢杠**：续杠时其他家可胡该牌
- **连庄**：庄家胡牌或流局时连庄，否则下家做庄（此后每局不再重投骰选庄，客户端结算弹窗展示的「下局庄家」即实际庄家；`RULE_DEALER_CONTINUE=0` 可关闭回到每局投骰定庄）
- **本场**：庄家每连庄一局 +1，顶栏「圈局」指示器跨局累计

### 番型

番数由 `lib/mahjong.ts` 按真实牌型拆分计算——同一手牌会枚举所有可能拆分并取最高番：

| 番型     | 番  | 番型       | 番  |
| -------- | --- | ---------- | --- |
| 自摸     | 1   | 清一色     | 4   |
| 平和     | 1   | 混一色     | 3   |
| 断幺     | 1   | 字一色     | 4   |
| 缺一门   | 1   | 五门齐     | 3   |
| 无字     | 1   | 三色三同顺 | 2   |
| 门前清   | 1   | 一气通贯   | 2   |
| 不求人   | 1   | 三色三节高 | 2   |
| 庄家加成 | 1   | 全求人     | 2   |
| 七对     | 2   | 三暗刻     | 2   |
| 碰碰胡   | 2   | 双暗刻     | 1   |
| 抢杠胡   | 1   | 杠上开花   | 1   |
| 海底捞月 | 1   |            |     |

另有边张 / 坎张 / 单钓将等听牌型加番，只在胡牌张确实承担该角色时才计。暗杠按国标口径计入暗刻数（三暗刻/双暗刻）。

计分约定（严格零和，服务端有台账守恒测试保障）：

- **点炮**：点炮者付全额番数，胡牌者收入等额
- **自摸**：其他三家各付全额番数，胡牌者收三倍（`RULE_SELF_DRAW_PAY=split` 可改为三家共付总额）
- **流局**：不听者各付 1 番，听牌者平分罚分总额；除不尽的余数按国标惯例从庄家起顺时针分给听牌者（`RULE_DRAW_PENALTY=round` 可改四舍五入）
- **门前清**：按国标定义「无吃碰明杠」，**暗杠不破门前清**（暗杠后点炮仍计门前清、自摸仍计不求人）

---

## 架构

```
浏览器 (Three.js)                     Node 服务端 (ws)
┌──────────────────────┐             ┌──────────────────────┐
│ scene / board        │  WebSocket   │ room 状态机           │
│ animation / physics  │ ◄──────────► │ 权威 hands / wall     │
│ handlers (消息分发)   │   JSON + seq │ 计时器 / 断线兜底      │
│ ui / theme (CSS)     │             │ 静态文件 + /lib 路由   │
└──────────────────────┘             └──────────────────────┘
        │ 纯函数                              │
        └──────────► lib/*.ts ◄──────────────┘
              (共享规则：canWin / calcScore / tenpai /
               resolveClaim / validateDiscard / selfOptions)
```

三条设计约束值得留意：

1. **规则只在服务端判定。** 客户端的 `lib/` 调用仅用于本地提示（听牌、可否自摸），任何状态变更都必须经服务端广播。
2. **布局单一来源。** 弃牌落点由服务端下发 `idx`，客户端用 `discardCell()` 换算坐标，双方不再各存一份布局常量。
3. **`lib/` 被两端共享**，故浏览器以绝对 URL `/lib/*.ts` 引入，由 `server/static.ts` 的 `/lib/` 路由实时转译提供；`vite.config.mjs` 里同名的 `serveLibInDev` 插件让 `npm run dev` 也能取到。

> 新增从 `public/` 引用 `lib/` 的模块时，记得把它加进 `vite.config.mjs` 的 `rollupOptions.external`，否则 `npm run build` 会解析失败。

### 目录

```
lib/              共享规则（服务端 + 浏览器共用，无 DOM 依赖）
  mahjong.ts        牌型拆分、胡牌判定、番数计算、听牌
  game-flow.ts      认领裁决、下一庄、出牌校验、认领选项
  claim-flow.ts     CLAIM/DISCARD 消息入口统一守卫（联机/单机共用）
  self-options.ts   自摸可操作项（自摸胡 / 暗杠 / 续杠 + 听牌提示）
server/           服务端模块（调度、安全、静态、统计、日志、测试牌堆、房间注册表、战报落盘）
server.ts         入口：房间状态机、协议分发、连接生命周期
public/
  index.html        大厅（选座 / 单机入口）
  game.html         牌桌
  proto/            消息协议定义
  src/
    scene.ts           Three.js 场景门面（re-export）
    scene/             场景子模块：几何工具箱 / 灯光 / 牌桌 / 牌材质 / 俯视硬隐藏
      env/             环境：布局锚点 / 材质库 / 房间建筑 / 家具道具 / 灯笼 / 植物 / 字画 / 体积窗光
    board.ts           牌实例管理、副露渲染、牌桌重置
    animation/         补间核心 + 牌 / 骰子 / 牌墙动画
    handlers/          按消息类型分发的处理逻辑
    state/             模块间共享的可变引用
    theme/             tokens / base / game / lobby 四层 CSS
    i18n/zh.ts         中文文案字典
    single-player/     本地引擎（替代 WebSocket，驱动 3 个 AI）
```

---

## 开发

```bash
npm run dev            # Vite 开发服务器 (5173)，同时拉起游戏服务端 (8080)
npm run typecheck      # tsc --noEmit
npm run lint           # eslint
npm run format         # prettier
npm run build          # 产物输出到 dist/
```

### 测试

```bash
npm test               # 单元测试（node --test）
npm run test:cov       # 覆盖率（设了门禁：行 ≥50%、函数 ≥45%；统计含 lib/server 与客户端纯函数模块）
npm run test:all       # 一键全量: 单测 → 起测试服务端 → e2e → multi-round → anomaly

# 下面这些需要先起服务端，CI 里是分步跑的
npm run test:e2e       # 端到端（WebSocket 客户端直连，不需要浏览器）
npm run test:multi-round
npm run test:anomaly   # 异常注入
npm run test:perf      # 性能基线（需要 Chrome，FPS < 50 即失败；无 Chrome 时打印跳过原因并退出 0）
npm run test:visual    # 视觉回归截图（需要 Chrome；无 Chrome 时同样跳过）
npm run test:mobile    # 移动端设备模拟冒烟（375×667 / 812×375，需要 Chrome + 服务端）
```

端口可配置：`TEST_PORT=18082 npm run test:all`（e2e / multi-round / anomaly / mobile-smoke
统一读 `TEST_PORT`，其次 `PORT`，最后用默认值）。

`perf-bench.ts`、`visual-regression.ts`、`mobile-smoke.mjs` 走 Puppeteer，本地跑之前需先
`npx puppeteer browsers install chrome`（或设置 `CHROME_PATH`）。找不到 Chrome 时这些
脚本会打印明确的跳过原因并以 0 退出；CI 里设 `REQUIRE_CHROME=1` 则视为失败。

### 环境变量

| 变量                   | 默认               | 说明                                                                          |
| ---------------------- | ------------------ | ----------------------------------------------------------------------------- |
| `PORT`                 | `8080`             | 监听端口                                                                      |
| `NODE_ENV`             | —                  | 设为 `production` 时只服务 `dist/`，且不再暴露 `node_modules/`                |
| `ALLOWED_ORIGINS`      | 见下               | WebSocket Origin 白名单，逗号分隔；配置后为**封闭集合**（不再叠加开发期放宽） |
| `MAX_CONNECTIONS`      | `100`              | WebSocket 总连接数上限（非数字时安全回退默认值）                              |
| `GAME_RECORDS`         | 开启               | 设为 `0` 关闭对局战报落盘；`GAME_RECORDS_DIR` 自定义目录                      |
| `RULE_SELF_DRAW_PAY`   | `all`              | 自摸结算：`all`=三家各付全额（传统）；`split`=三家共付总额                    |
| `RULE_DEALER_CONTINUE` | 开启               | 设为 `0` 关闭连庄（每局重投骰定庄，连庄加番/本场一并停用）                    |
| `RULE_DRAW_PENALTY`    | `remainder-dealer` | 流局罚分取整：`remainder-dealer`=余数归庄家起顺时针；`round`=四舍五入         |
| `ROOMS_API_TOKEN`      | —                  | 设置后 `/api/rooms` 与 `/api/records*` 要求 `Authorization: Bearer <token>`   |

`ALLOWED_ORIGINS` 的默认值按运行模式区分（`npm start` / `npm run dev` 开箱即用）：

- **开发/测试**（`NODE_ENV !== 'production'`）：本机任意端口（含 Vite `:5173` / `:4173`）
  - 本机全部局域网 IPv4 的 `:PORT`。`npm run dev` 会在启动游戏服务器前显式注入同一份白名单。
- **生产**（`NODE_ENV=production`）：只含 `http://localhost:$PORT` / `http://127.0.0.1:$PORT`；
  跨机部署必须显式配置，否则局域网玩家的 WebSocket 会被拒绝（客户端表现为无限重连）。

> `USE_VENDOR` 与 `vendor/` 离线回退已移除：三方库统一走 npm 依赖（`three ~0.180.0`）。
> 旧回退目录只有 r160 且缺 `utils/BufferGeometryUtils.js`、`postprocessing/*` 等 addons，
> 启用即白屏。

### 调试

在 URL 上加参数即可开启：

- `?dbg=1`（或 `localStorage.mj_dbg=1`）— 打开调试日志与测试发牌按钮
- `?perf=1` — 打开帧率浮层（可拖拽、双击折叠、右键导出 CSV）

### 运维端点

| 端点           | 说明                                                                                   |
| -------------- | -------------------------------------------------------------------------------------- |
| `/health`      | 存活探针（阶段 / 在座数 / 连接数 / uptime / 版本），Docker HEALTHCHECK 与 e2e 均依赖它 |
| `/metrics`     | Prometheus 文本格式（连接数 / 在座数 / 阶段 / 内存 / uptime）                          |
| `/api/rooms`   | 多房间监控（各房间阶段 / 占座 / 分数快照）                                             |
| `/api/records` | 战报列表（`?limit=`）与 `/api/records/<id>.json` 单条全文，`replay.html` 的数据源      |
| `/replay.html` | 战报回放页（番型明细 / 各家手牌 / 总分）                                               |

> `/api/rooms` 与 `/api/records*` 默认无鉴权（局域网定位）；公网部署请设置
> `ROOMS_API_TOKEN`，设置后这两个端点要求 Bearer token（见环境变量表）。

---

## 部署

### Docker

```bash
# 跨机访问必须先放行来源白名单（compose 已透传该变量），例如:
ALLOWED_ORIGINS="http://192.168.1.10:8080,http://10.0.0.5:8080" docker compose up -d
```

> 容器里 `NODE_ENV=production`，不设置 `ALLOWED_ORIGINS` 时白名单只含容器内本机来源，
> 局域网玩家的 WebSocket 会被拒绝（客户端表现为无限重连）。

### 直接运行

```bash
npm ci --omit=dev
npm run build
NODE_ENV=production ALLOWED_ORIGINS="https://your.domain" npm run start:prod
```

生产模式下务必设置 `ALLOWED_ORIGINS`，否则只有本机来源能连上 WebSocket。

### 反向代理

参考 `nginx.conf.example`，关键是放行 WebSocket 升级头：

```nginx
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
```

进程守护见 `ecosystem.config.cjs`（PM2）。注意：房间状态是**进程内存态**，
PM2 必须单实例运行（配置已固定 `instances: 1` / `fork`）；多 worker 会让不同
玩家落进互不相识的房间，永远凑不齐一桌。nginx 反代配置同样只挂一个上游。

---

## 技术栈

Three.js 0.180 · TypeScript 6 · Vite 6 · ws 8 · Node.js ≥ 22

物理层没有引入 cannon-es：牌与骰子的位姿全部由动画驱动，只配了一套同名兼容的轻量 transform 容器（`public/src/physics.ts`），省下约 200 KB。

---

## 许可

MIT，见 [LICENSE](LICENSE)。

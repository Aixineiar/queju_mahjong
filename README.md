# 雀局 · 联机麻将

> 四人局域网联机 3D 麻将 · 服务器权威架构 · Node.js + WebSocket + Three.js

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2022-brightgreen.svg)](./package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0%20strict-blue.svg)](./tsconfig.json)
[![CI](https://github.com/Aixineiar/queju_mahjong/actions/workflows/ci.yml/badge.svg)](https://github.com/Aixineiar/queju_mahjong/actions/workflows/ci.yml)

## 界面预览

![雀局对局画面](docs/images/gameplay.png)

3D 对局画面：手牌正面排列、出牌动画、副露、弃牌区、玩家面板、桌台控制台

![大厅选座](docs/images/lobby.png)

大厅：输入名字、选择联机座位，或直接进入单机对战

![等待开局](docs/images/table.png)

---

## 快速开始

```bash
npm install
npm start
```

打开 `http://localhost:8080` 进入大厅，输入名字后：

- **联机**：选一个座位 → 「进入牌桌」，把终端里打印的**局域网地址**发给其他三人
- **单机**：直接点「单人对战 · 与 3 AI 对局」，你固定坐南位（座位 0）

> 需要 Node.js ≥ 22。

---

## 功能

|              |                                                                              |
| ------------ | ---------------------------------------------------------------------------- |
| **联机**     | 局域网 4 人实时对战，服务端权威判定，客户端不做任何规则决策                  |
| **单机**     | 3 个 AI 自动投骰 / 发牌 / 出牌 / 认领 / 自摸 / 续杠 / 再来一局               |
| **3D 牌桌**  | 暖色茶室场景；牌面来自矢量素材烘焙的 WebP 图集，单张图集 274 KB              |
| **断线重连** | 30 秒重连窗口，重连后按服务端权威游标完整恢复牌墙 / 手牌 / 副露 / 认领窗口   |
| **消息序号** | S→C 消息带 `seq`，客户端检测到跳号（丢消息）会主动断开重连，避免状态静默错位 |
| **座位令牌** | 服务端下发 `seatToken`，防止同名玩家互相踢座                                 |
| **听牌提示** | 自摸时提示「打 X 听 Y」，由服务端按真实牌型拆分计算                          |
| **动画速度** | 1× / 2× 切换；`prefers-reduced-motion` 自动关闭过渡                          |
| **移动端**   | 触摸拖拽旋转、双指捏合缩放、安全区适配                                       |

---

## 操作

| 操作        | 效果                       |
| ----------- | -------------------------- |
| 左键点手牌  | 选中高亮                   |
| 右键        | 打出已选中的牌             |
| 左键拖手牌  | 整理手牌（插入到目标位置） |
| 左键拖空白  | 旋转视角                   |
| 滚轮 / 双指 | 缩放                       |

出牌有 60 秒倒计时，超时由服务端自动代打（优先打出刚摸到的那张）。

---

## 玩法与规则

### 基本流程

投骰定庄 → 数点数定开牌位置 → 跳牌发牌（庄家 14 张，闲家 13 张）→ 轮流摸打 → 碰 / 杠 / 胡 → 结算或流局。

- **杠后补牌**：从牌墙尾摸，头尾游标相遇即流局
- **抢杠**：续杠时其他家可胡该牌
- **连庄**：庄家胡牌或流局时连庄，否则下家做庄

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

另有边张 / 坎张 / 单钓将等听牌型加番，只在胡牌张确实承担该角色时才计。**流局时听牌者平分不听者的罚分。**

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
  self-options.ts   自摸可操作项（自摸胡 / 暗杠 / 续杠 + 听牌提示）
server/           服务端模块（调度、安全、静态、统计、日志、测试牌堆）
server.ts         入口：房间状态机、协议分发、连接生命周期
public/
  index.html        大厅（选座 / 单机入口）
  game.html         牌桌
  proto/            消息协议定义
  src/
    scene.ts           Three.js 场景、灯光、牌墙、骰子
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
npm run test:cov       # 覆盖率（设了门禁：行 ≥50%、函数 ≥45%）

# 下面这些需要先起服务端，CI 里是分步跑的
npm run test:e2e       # 端到端（WebSocket 客户端直连，不需要浏览器）
npm run test:multi-round
npm run test:anomaly   # 异常注入
npm run test:perf      # 性能基线（需要 Chrome，FPS < 50 即失败）
npm run test:visual    # 视觉回归截图（需要 Chrome）
```

`perf-bench.ts` 与 `visual-regression.ts` 走 Puppeteer，本地跑之前需先
`npx puppeteer browsers install chrome`。

### 环境变量

| 变量              | 默认                                            | 说明                                                                                        |
| ----------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `PORT`            | `8080`                                          | 监听端口                                                                                    |
| `NODE_ENV`        | —                                               | 设为 `production` 时只服务 `dist/`，且不再暴露 `node_modules/`、`vendor/`                   |
| `ALLOWED_ORIGINS` | `http://localhost:$PORT,http://127.0.0.1:$PORT` | WebSocket Origin 白名单，逗号分隔。**跨机部署必须显式配置**，否则非本机的浏览器来源会被拒绝 |
| `USE_VENDOR`      | `false`                                         | 设为 `true` 时用 `vendor/` 下的 three 而非 npm 包                                           |

### 调试

在 URL 上加参数即可开启：

- `?dbg=1`（或 `localStorage.mj_dbg=1`）— 打开调试日志与测试发牌按钮
- `?perf=1` — 打开帧率浮层（可拖拽、双击折叠、右键导出 CSV）

---

## 部署

### Docker

```bash
docker compose up -d
```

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

进程守护见 `ecosystem.config.cjs`（PM2）。

---

## 技术栈

Three.js 0.180 · TypeScript 6 · Vite 6 · ws 8 · Node.js ≥ 22

物理层没有引入 cannon-es：牌与骰子的位姿全部由动画驱动，只配了一套同名兼容的轻量 transform 容器（`public/src/physics.ts`），省下约 200 KB。

---

## 未完成的工作

见 [HANDOFF.md](HANDOFF.md)。

---

## 许可

MIT，见 [LICENSE](LICENSE)。

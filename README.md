# 雀局 · 联机麻将

> 四人局域网联机 3D 麻将游戏 · 服务器权威架构 · Node.js + WebSocket + Three.js

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2022-brightgreen.svg)](./package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0%20strict-blue.svg)](./tsconfig.json)
[![CI](https://github.com/Aixineiar/queju_mahjong/actions/workflows/ci.yml/badge.svg)](https://github.com/Aixineiar/queju_mahjong/actions/workflows/ci.yml)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/Aixineiar/queju_mahjong/pulls)

![雀局对局画面](docs/images/gameplay.png)
_3D 对局画面：手牌正面排列、出牌动画、副露、弃牌区、玩家面板、桌台控制台_

---

## 界面预览

### 大厅选座

![大厅选座](docs/images/lobby.png)

深色背景配合金色「雀局」标题与 MAHJONG LAN LOBBY 副标题，输入名字后在南 / 西 / 北 / 东四个方位中选择座位（空位按钮显示「空位」，已占座位显示玩家名），点击「进入牌桌」即可加入。底部状态栏实时显示当前连接的服务器地址。

### 等待开局

![等待开局](docs/images/table.png)

进入牌桌后四面牌墙自动码齐，中心方形金色边框骰子盅内可见两枚白色骰子。右上角玩家列表面板实时更新入座状态：已入座玩家高亮显示编号（如「南 1(你)」），空位标记「空位」并显示连接阶段（连接中 / 骰子 / 出牌）。左下角「桌·台·控·制」面板提供台面色与灯光亮度滑杆、以及整理 / 打出按钮；右下角常驻鼠标操作提示（左键拖空白旋转视角、左键点手牌选中、右键打出、滚轮缩放）。

### 出牌对局

上图即出牌阶段对局画面：自己的 13 张手牌（万 / 筒 / 条 / 字牌）正面排列在屏幕下方，三副牌墙及对手副露（图左侧可见暗杠后的绿色牌背堆叠）以 3D 形式呈现于桌面，各家弃牌（白板 / 東 / 北）散落在牌桌中央。图中一张「發」字牌正处于出牌下落动画中（白色向下箭头指示落牌位置）。右上角玩家面板显示四家骰子点数及总和（3+4=7 / 5+6=11 / 3+2=5 / 6+1=7）、当前方位（南）与阶段（出牌），轮到自己的玩家行高亮。

## 特性

- **完整麻将玩法**：碰 / 明杠 / 暗杠 / 续杠 / 抢杠胡 / 自摸 / 点炮 / 七对 / 番数计算 / 重连 / 再来一局
- **番数与计分**：番型基于真实牌型拆分判定；杠上开花 / 海底捞月 / 抢杠胡加番；累计计分与流局听牌罚分；听牌提示
- **防挂机**：投骰子 / 发牌 / 出牌超时后服务器自动代打，单玩家挂机不会卡死整局
- **雀局特有番型**：缺一门（三色数子缺一种加 1 番）
- **服务器权威架构**：客户端只渲染、发请求，防作弊
- **3D 表现**：Three.js 渲染，牌墙、骰子、副露、出牌抛物线动画全 3D
- **重连与容错**：seatToken 鉴权、断线重连、心跳保活、消息序号检测（丢消息自动重连恢复）
- **生产级运维**：结构化日志、Prometheus 指标、健康检查、Docker 多阶段构建
- **完备测试**：单元 / e2e / 异常注入 / 多局稳定性 / 性能基线 / 视觉回归
- **协议单一真相源**：前后端共享 `protocol.mjs`，7 个 C→S + 22 个 S→C 消息

## 快速开始

### 安装与启动

```bash
npm install
npm start
```

服务器启动后会打印局域网 IP，其他玩家用该 IP 在浏览器打开：

```
  本机:   http://localhost:8080
  局域网: http://192.168.x.x:8080
```

### 玩法

1. 主机玩家在浏览器打开 `http://localhost:8080/`
2. 输入名字、选座位、进入牌桌
3. 其他玩家用 `http://<主机局域网IP>:8080/` 加入
4. 4 人到齐后自动进入骰子阶段
5. 骰子点数最高者为庄家，庄家点击「发牌」开始
6. 庄家 14 张牌起手，闲家 13 张
7. 轮到自己摸牌 → 选牌 → 出牌（左键选中 / 右键打出 / 拖拽整理）
8. 别人出牌时若可碰/杠/胡，8 秒认领窗口自动弹出
9. 流局连庄；胡牌后 4 人点「再来一局」可继续

### 操作

| 操作       | 效果                         |
| ---------- | ---------------------------- |
| 左键点手牌 | 选中高亮                     |
| 左键拖手牌 | 整理顺序（6px 阈值避免误触） |
| 右键       | 打出已选中的牌               |
| 左键拖空白 | 旋转视角（OrbitControls）    |
| 滚轮       | 缩放                         |

## 技术栈

| 层级     | 技术                              | 说明                                                          |
| -------- | --------------------------------- | ------------------------------------------------------------- |
| 前端     | 原生 TypeScript + Three.js        | 无 React/Vue，直接 DOM + Three.js                             |
| 物理层   | 自研轻量 transform 容器           | cannon-es 兼容 API，body 全为 KINEMATIC，按需可换回 cannon-es |
| 服务器   | Node.js 22+ + ws 8.18             | 原生 `--experimental-strip-types` 支持 .ts                    |
| 构建     | Vite 6 + esbuild 0.28             | 生产构建 + 开发模式即时 TS 转译                               |
| 类型     | TypeScript 6.0 strict             | 服务端 strict:true，客户端渐进迁移中                          |
| 代码质量 | ESLint 9 flat config + Prettier 3 | typescript-eslint 推荐规则                                    |
| 测试     | node:test + puppeteer             | 单元 + e2e + 性能基线                                         |

## 架构

![C/S 架构图](docs/images/architecture.png)
_C/S 权威架构：服务器掌握全部状态，客户端只渲染_

**C/S 权威架构**：服务器掌握 `hands[4]`、`melds[4]`、`deck`、`dealer`、`currentTurn`、`claim` 等全部权威状态，客户端只渲染、发送动作请求。DEAL/DRAW_BC 消息按接收者过滤（对手只收 `{id, isBack:true}`，防作弊）。每条 S→C 广播带递增 `seq`，客户端检测到跳号即断开重连，通过重连状态包恢复完整局面。

**协议单一真相源**：`public/proto/protocol.mjs` 前后端共享，定义 7 个 C→S + 22 个 S→C 消息常量、座位约定、阶段枚举。

**状态域拆分**：客户端 5 个语义域（sceneRefs / handState / gameState / interactionState / networkRefs），handlers 按 6 个文件拆分（lobby / dice-deal / play / win / reconnect / index）。

**事件总线**：events.ts 提供 emit/on + 3 个事件常量（HAND_CHANGED / BOARD_RESET / DISCARD_DONE），打破 board↔interaction↔scene 循环依赖。

## 游戏规则

### 牌型

136 张牌：万/筒/条各 9 种（1-9）+ 字牌 7 种（东南西北中發白），每种 4 张。

### 座位

绝对世界方向：南(0) / 西(1) / 北(2) / 东(3)。东先投骰子，骰子点数最高者为庄家。

### 发牌

3 轮×16 张（每家 12 张）+ 第 4 轮跳牌 5 张（庄 2/闲 1/闲 1/闲 1）。庄家 14 张，闲家 13 张。根据庄家 + 骰子点数（数人 + 数列）确定发牌起点，跳过 diceMin\*2 张为牌尾；杠后摸牌从牌墙尾（backCursor）取。

### 副露

- **碰 (pong)**：他人打出某张牌，你手里有 2 张同牌
- **明杠 (kong)**：他人打出某张牌，你手里有 3 张同牌
- **暗杠 (ckong)**：轮到自己摸牌后，手里有 4 张同牌
- **续杠 (addKong)**：已碰的牌，再摸到第 4 张可补杠（其他玩家可抢杠胡）

### 胡牌

- **标准型**：4 面子（顺子/刻子）+ 1 对
- **七对**：无副露 14 张，7 组对子（允许 4 张同牌作 2 对）

### 认领优先级

胡 > 杠 > 碰。多家可胡取顺时针最近。8 秒认领窗口超时自动 pass。

### 番型

| 番型             | 番数 | 说明                                            |
| ---------------- | ---- | ----------------------------------------------- |
| 自摸             | 1    | 自己摸牌胡                                      |
| 七对             | 2    | 7 组对子（不叠加平和/碰碰胡）                   |
| 平和             | 1    | 4 顺子 + 非字牌对，无副露                       |
| 碰碰胡           | 2    | 4 刻子 + 1 对                                   |
| 断幺             | 1    | 无 1/9/字牌                                     |
| 缺一门           | 1    | 三色数子缺一种（雀局特有）                      |
| 清一色           | 4    | 仅一色数子                                      |
| 混一色           | 3    | 一色数子 + 字牌                                 |
| 字一色           | 4    | 仅字牌（不叠加缺一门）                          |
| 庄家             | 1    | 庄家胡牌加成                                    |
| 门前清           | 1    | 无副露点炮胡                                    |
| 不求人           | 1    | 门前清自摸                                      |
| 无字             | 1    | 无字牌（有 1/9，与断幺互斥）                    |
| 边张/坎张/单钓将 | 各 1 | 基于真实牌型拆分判定，三者互斥                  |
| 三色三同顺       | 2    | 万筒条各一组同数顺子                            |
| 一气通贯         | 2    | 同色 123+456+789                                |
| 三暗刻           | 2    | 3 组暗刻（拆分判定）                            |
| 三色三节高       | 2    | 万筒条各一组同数刻子                            |
| 双暗刻           | 1    | 2 组暗刻（与三暗刻互斥）                        |
| 五门齐           | 3    | 万筒条风箭齐全                                  |
| 全求人           | 2    | 4 副露 + 点炮单钓                               |
| 杠上开花         | 1    | 杠后补牌自摸                                    |
| 海底捞月         | 1    | 自摸牌墙最后一张                                |
| 抢杠胡           | 1    | 他人续杠时抢杠和牌                              |
| 连庄加成         | N    | 庄家连续第 N+1 次胡牌额外 +N 番（雀局自创规则） |

### 流局

牌墙空时流局连庄。流局时进行听牌罚分：不听者各 -1 番，听牌者平分罚分（取整）。

### 超时自动代打

- 投骰子 30s 未操作 → 服务器自动代投
- 庄家 30s 未点发牌 → 服务器自动开始发牌
- 出牌 60s 未操作 → 服务器随机代打一张（客户端同步移除手牌并提示）
- 认领窗口 8s 未响应 → 自动视为过

## 安全机制

- **seatToken 鉴权**：crypto.randomUUID 生成，重连校验，防同名踢人
- **sanitizeText**：HTML 转义 5 个关键字符 + 控制字符过滤 + 长度截断
- **Origin 白名单**：同源 http/https 校验
- **速率限制**：每连接每秒 20 条消息上限 + per-IP 聚合
- **MAX_PAYLOAD**：64KB 消息大小限制
- **心跳**：15s ping + 30s 无 pong 强制断开
- **路径穿越防护**：path.relative 检查目录逃逸
- **生产模式测试 UI 剔除**：构建时 HTML 处理器剔除 testDealBtn + select
- **全局连接数上限**：默认 100，防 DoS

## 命令

| 命令                           | 说明                                       |
| ------------------------------ | ------------------------------------------ |
| `npm start`                    | 启动开发服务器（:8080）                    |
| `npm run dev`                  | Vite HMR（:5173）+ 自动启动 WS（:8080）    |
| `npm run build`                | Vite 生产构建                              |
| `npm run start:prod`           | 生产模式启动（要求先 npm run build）       |
| `npm run test:manual`          | 手动测试模式（保留测试发牌按钮，真实时间） |
| `npm test`                     | 单元测试                                   |
| `npm run test:e2e:fast`        | 加速 e2e（需先启动 test:e2e:fast:server）  |
| `npm run test:e2e:fast:server` | 启动独立测试服务器（:18080）               |
| `npm run test:multi-round`     | 多局稳定性测试（3 局）                     |
| `npm run test:anomaly`         | 异常注入测试（12 项）                      |
| `npm run test:perf`            | 性能基线（需 puppeteer + Chrome）          |
| `npm run typecheck`            | TypeScript 类型检查                        |
| `npm run lint`                 | ESLint 检查                                |
| `npm run format`               | Prettier 格式化                            |

## 环境变量

| 变量              | 默认 | 说明                                                                     |
| ----------------- | ---- | ------------------------------------------------------------------------ |
| `PORT`            | 8080 | 服务器端口                                                               |
| `LOG_LEVEL`       | info | 日志级别（error/warn/info/debug）                                        |
| `LOG_FORMAT`      | json | 日志格式（json 生产/text 开发人类可读）                                  |
| `NODE_ENV`        | -    | `production` 启用生产模式（要求 dist/）；`test` 启用测试模式（时间压缩） |
| `MANUAL_TEST`     | -    | `1` 启用手动测试模式（保留测试发牌）                                     |
| `USE_VENDOR`      | -    | `1` 强制使用 vendor/ 三方库（默认用 node_modules）                       |
| `MAX_CONNECTIONS` | 100  | 最大 WebSocket 连接数                                                    |
| `TEST_PORT`       | -    | 测试脚本使用的端口（避免与开发服务器冲突）                               |

## 监控端点

| 端点             | 说明                                               |
| ---------------- | -------------------------------------------------- |
| `GET /health`    | 健康检查 JSON（ok/phase/seats/connections/uptime） |
| `GET /metrics`   | Prometheus 指标（连接数/座位数/内存/uptime）       |
| `GET /api/rooms` | 房间状态 JSON（phase/座位/庄家/牌墙余量/各家总分） |

## 测试

```bash
# 单元测试（含和牌判定/番数计算/听牌/核心函数单测）
npm test

# 加速 e2e（11 个游戏场景，时间压缩）
npm run test:e2e:fast:server &
sleep 2
npm run test:e2e:fast

# 多局稳定性（连续 3 局验证牌墙顺序）
npm run test:multi-round

# 异常注入（心跳超时/半开连接/重连竞态/速率限制/超大 payload/Origin 校验等 12 项）
npm run test:anomaly
```

测试覆盖：

- **单元测试**：和牌判定（canWin/canMelds）、番数计算（calcScore，基于真实拆分）、听牌（tenpai）、核心函数（resolveClaim/calcNextDealer/validateDiscard）、严重缺陷回归（牌墙游标交叉 / 听牌型番误判）
- **加速 e2e**：11 个游戏场景（self-win / ckong-win / pong / kong / point-win / seven-pairs / priority / multi-win / timeout / addkong / robkong）
- **多局稳定性**：连续 3 局验证牌墙顺序、每局牌堆随机
- **异常注入**：12 项（心跳超时 / 半开连接 / 重连竞态 / 速率限制 / 超大 payload / Origin 校验 / 非法 JSON / 未知消息 / 缺失 token 等）
- **全量回归**：`npm run test:regression` 跑 8 步骤（语法/lint/format/单元/构建/HTTP/WS/XSS）

## Docker 部署

```bash
# 单容器部署
docker build -t queju-mahjong .
docker run -p 8080:8080 queju-mahjong

# 或用 docker-compose
docker-compose up -d
```

容器特性：

- 多阶段构建（builder + runtime），最终镜像仅含运行时依赖
- 内置 `/health` 健康检查，配合 `HEALTHCHECK` 指令
- JSON 结构化日志输出到 stdout，便于接入 ELK/Loki
- 环境变量可通过 `docker-compose.yml` 或 `-e` 注入

## 项目结构

```
queju_mahjong/
├── server.ts                    # WebSocket 服务器 + 权威状态机（含超时自动代打）
├── lib/
│   ├── mahjong.ts               # 和牌判定 + 拆分枚举 + 番数计算（纯函数）
│   └── game-flow.ts             # 核心游戏流程纯函数（resolveClaim 等，可单测）
├── server/
│   ├── logger.ts                # 结构化 JSON 日志
│   ├── scheduler.ts             # 时间常量 + 测试模式时间压缩
│   ├── security.ts              # sanitizeText / Origin 校验 / 速率限制
│   ├── static.ts                # HTTP 静态服务 + .ts 即时转译
│   ├── test-deck.ts             # 测试场景牌堆生成
│   └── types.ts                 # 服务端共享类型
├── public/
│   ├── index.html               # 大厅页
│   ├── game.html                # 游戏页
│   ├── proto/protocol.mjs       # 前后端共享协议（单一真相源）
│   └── src/
│       ├── main.ts              # 主入口 + 主循环
│       ├── scene.ts             # Three.js 场景（桌/牌墙/骰子/灯光）
│       ├── board.ts             # 牌实例管理（创建/高亮/出牌/副露/重置）
│       ├── claim-buttons.ts     # 认领/自摸操作按钮构建（实时 + 重连共用）
│       ├── wall-positions.ts    # 牌墙位置生成（纯函数）
│       ├── animation/           # 动画系统（core/tile-anims/wall-anims/dice-anims）
│       ├── handlers/            # 消息处理（lobby/dice-deal/play/win/reconnect/index）
│       ├── state/               # 5 个状态域对象
│       ├── interaction.ts       # 鼠标/触摸交互
│       ├── network.ts           # WebSocket 客户端 + 重连 + seatToken + seq 检测
│       ├── tile-factory.ts      # 牌 mesh 工厂（Texture Atlas）
│       ├── tex.ts               # 牌面/牌背/骰子面纹理
│       └── perf.ts              # 性能监控 HUD
├── test/                        # 单元测试
├── scripts/                     # e2e/多局/异常/性能脚本
└── dist/                        # 生产构建产物（npm run build 生成）
```

## 浏览器要求

- 现代浏览器（Chrome 90+ / Firefox 88+ / Safari 14+）
- 启用 JavaScript + WebGL
- 推荐桌面端（移动端未优化）

## License

[MIT](./LICENSE) © 2024-2026 Aixineiar

第三方库许可证详见 [NOTICE](./NOTICE)。

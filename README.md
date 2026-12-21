# 雀局 · 联机麻将

> 四人局域网联机 3D 麻将 · 服务器权威架构 · Node.js + WebSocket + Three.js

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.18-brightgreen.svg)](./package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0%20strict-blue.svg)](./tsconfig.json)
[![CI](https://github.com/Aixineiar/queju_mahjong/actions/workflows/ci.yml/badge.svg)](https://github.com/Aixineiar/queju_mahjong/actions/workflows/ci.yml)

**当前版本：v2.4.3** · [更新日志](./CHANGELOG.md)

## 界面预览

### 雀局入口

![雀局入口界面](docs/images/lobby-v2.png)

输入名字，选择联机座位、创建或加入房间码，或开始单机训练。

### 对局界面

![雀局对局界面（第二轮优化后：战况记录贴底、右侧场况去重、镜头抬高）](docs/images/gameplay-v3.webp)

对局界面：左侧「对局」面板、右侧「场况」面板、贴屏幕底边的战况记录与底部行动坞。第二轮优化后，结算关闭时左栏仍以文字明示本局赢家，碰/杠有独立题字反馈。

### 历史界面存档（旧版 UI）

> 以下三张为旧版界面截图，仅作历史存档；当前界面见上方两张新图。

![旧版对局画面](docs/images/gameplay.webp)

旧版 3D 对局画面（「雅座」茶室风界面：顶部状态胶囊 / 四角玩家小卡 / 右上工具弹卡 / 底部行动坞）

![旧版大厅选座](docs/images/lobby.png)

旧版大厅：输入名字、选择联机座位，或直接进入单机对战

![旧版等待开局](docs/images/table.webp)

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

|              |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **联机**     | 局域网 4 人实时对战，服务端权威判定，客户端不做任何规则决策                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **单机**     | 3 个 AI 自动投骰 / 发牌 / 出牌 / 认领 / 自摸 / 续杠 / 再来一局；人类玩家轮到时操作行动坞（倒计时到点服务端/本地引擎自动代打）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **3D 牌桌**  | 中式茶室厅堂（3780×3780×2940 mm，1 世界单位 = 35 mm）：截面扫掠线脚桌框 + 车削桌腿（真实 720 mm 桌高）+ 黄铜包角；4 梁 4×4 井口天花 + 850×1300 格栅窗 + 900 mm 墙裙（深色枨条分格、无浅色板心）+ 折叠屏风 + 盆景字画；单张 22×22 绒布桌面（中挖骰盘孔）+ 12 骨旋转对称宫灯 + 四角宫灯；三段式布光 + 按需更新阴影（2 张阴影贴图）+ 体积窗光 + 限预算轻量后期（内部 RT 像素比 ≤1.0；DPR≥1.5 时 MSAA 2×，否则 4×）。牌面由 34 张 256×384 派生母版（自交付 WebP 图集解码派生，非原始矢量源）重烘为 2304×1536 WebP（约 330 KB，`scripts/bake/bake-manifest.json`）；运行时按需使用 256×384 独立 mipmap/各向异性贴图，不再整张 2304×1536 上传 |
| **界面**     | 桌面：顶栏胶囊 + 左侧「对局」面板（4 行玩家：分数/副露/弃牌/手牌/当前倒计时/听牌提示）+ 右侧「场况」面板（余牌大进度、庄家/当前/阶段/房间、6 个平铺操作 + 余牌统计 Tab；原重复的最近弃牌已并入战况）+ 贴屏幕底边的战况记录（收起态显示最新一条，可展开最多 40 条）+ 底部行动坞；结算关闭后左栏赢家横幅/玩家行「赢家」文字持续可见，新局清除，3D 全屏；窄屏改为底部「对局/场况/战况」三 Tab 上拉面板（非全部常驻），矮横屏压缩为单行条/ticker/图标抽屉                                                                                                                                                                                   |
| **断线重连** | 大厅 30 秒重连窗口；游戏中座位保留 5 分钟，断线 30 秒后可由他人顶替，5 分钟清座后空位仍可补人接手手牌；重连后按服务端权威游标完整恢复牌墙 / 手牌 / 副露 / 认领窗口                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **多房间**   | 房间码隔离的多个对局（单进程），`?room=CODE` 直达；空房间自动回收                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **对局战报** | 每局结算自动落盘 JSON（手牌 / 副露 / 番型明细 / 各家总分），目录 `game-records/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **消息序号** | S→C 消息带 `seq`，客户端检测到跳号（丢消息）会主动断开重连，避免状态静默错位                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **座位令牌** | 服务端下发 `seatToken`，防止同名玩家互相踢座                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **听牌提示** | 自摸时提示「打 X 听 Y」，由服务端按真实牌型拆分计算；已扣除弃牌/副露中的可见牌（绝张不再提示）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **键盘操作** | 出牌阶段 `←/→` 选牌、`Enter/Space` 打出、`Esc` 取消；`H` 帮助、`M` 静音；限时认领条支持数字 `1..n` 快捷选择、`Esc` 收起；HUD 有选中牌文字回显（`aria-live`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **音效**     | WebAudio 现场合成（落牌/摸牌/骰子/碰杠/胡牌/倒计时）；「音效」开关位于右侧「场况」操作网格（`aria-pressed` 状态，静音偏好写入 `localStorage.mj_sound`，`M` 键同效）；设置弹卡只提供语言切换与操作说明；不引入任何音频文件                                                                                                                                                                                                                                                                                                                                                                                                               |
| **记牌器**   | 右侧「场况」→「余牌统计」Tab 按花色显示每张牌的剩余枚数（数字；绝张以删除线/弱化色标识，不再整体降透明度），每格 `aria-label` 含“已见/剩余”，底部汇总“已见 N 张”；只统计自己手牌 + 全部弃牌 + 全部副露，绝不读取他人暗手                                                                                                                                                                                                                                                                                                                                                                                                                |
| **动画速度** | 1× / 2× 切换（影响发牌/出牌动画）；`prefers-reduced-motion: reduce` 仅压缩 CSS 过渡/动画（约 0.01ms），不改变 3D 牌/骰子动画                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **无障碍**   | `:focus-visible` 统一焦点环；`prefers-contrast: more` 高对比令牌；分数用 ▲/▼ + 符号双重编码；行动玩家有「当前」文字徽标                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **移动端**   | **实验性**：仅 DevTools 设备模拟，**未做真机验证**；自动化冒烟覆盖 375×667 / 812×375（`mobile-smoke`，硬件 GPU 无头 Edge），P1-UI 独立复验覆盖 390×844 / 360×800 的大厅与上拉面板交互。竖屏档 fov 74 / dist 30.5 / polar 53 / maxDistance 38 / targetY 5.2，矮横屏档 fov 60 / dist 24 / polar 47 / maxDistance 40 / targetY -3.5（相机三档参数以 `public/src/scene/env/layout.ts` 的 `CAMERA` 为唯一数值源）；左侧单行玩家条（点击展开）、战况 ticker、右侧贴边图标抽屉。「14 张手牌全在屏内、横屏同屏可见骰盘+四区+手牌」等整屏视觉结论未获真机或全视口独立复核                                                                        |
| **多语言**   | 设置面板一键切换 中文 / English（`localStorage.mj_locale`，默认跟随浏览器语言）；静态 `title`/`aria-label` 与动态文案（toast/按钮/日志/结算/倒计时/玩家标签/牌面简称）及回放页均走运行时字典（英文牌面如 `1W/1D/1B`、`E/S/W/N`、`Red/Green/White`）                                                                                                                                                                                                                                                                                                                                                                                     |
| **战报回放** | 每局战报可在 `replay.html` 浏览：番型明细 / 各家手牌与副露 / 总分；支持复制深链（`#record=…`）与下载 JSON；回放列表/详情支持键盘 Tab/Enter 打开与返回                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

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

| 区域             | 内容                                                                                                                                                                                                                                                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 顶栏             | 雀印 · 房间码 · 圈局 · 余牌（数字 + 进度条）· 方位 · 阶段 · 当前行动者。桌面（≥1024）全项可见；768–1023 隐藏品牌名；<768 或高度 ≤520 隐藏品牌名/实时/圈局/方位/房间码，保留雀印 + 余牌/阶段/当前等关键项                                                                                                                                             |
| 左侧「对局」     | 4 行玩家：方位字 + 名字 + 标签（你/庄/离线/AI）、累计分（▲/▼）、副露/弃牌/手牌数、当前行动者高亮 + 剩余秒数、自己一行额外显示听牌提示；结算后此栏以「本局赢家 + 名字 + 方位 + 自摸/点炮」横幅及玩家行文字「赢家」持续明示（流局为「本局流局/无人胡牌」），新局清除                                                                                   |
| 右侧「场况」     | 余牌大进度、庄家/当前/阶段/房间、整理/自动理牌/速度/音效/帮助/设置（全部平铺，6 入口）；「余牌统计」为第二个 Tab。原「最近弃牌」与战况重复，已删除，出牌流只在战况记录中出现（花色圆点仅作装饰）                                                                                                                                                     |
| 战况记录（贴底） | 桌面贴屏幕底边（bottom 6px+safe），收起态为 57px 的「标题 + 实时 + 展开 + 最新一条」条；点「展开」后看最多 40 条历史（body 最高 180px/30vh），再收起还原；1280×800 / 1440×900 / 1920×1080 默认收起与手牌、行动坞不遮挡。矮横屏为一行 ticker；触屏/窄屏走底部 sheet 的「战况」Tab；展开历史为主动浮层，可能覆盖画面但可一键收起                       |
| 底部行动坞       | 当前主行动（投骰/发牌/打出/碰/杠/胡/过/再来一局）常驻；无行动时显示「等待其他玩家 / 等待 X 行动」。桌面认领条为单行 .claim（宽 ≥768 且高 >520）；.claim.show 时 body.claim-open 令 #playRow 让位，认领期间不把行动坞顶进手牌区；隐藏后恢复。胡牌/碰杠按压与入场反馈在独立 feedback.css（callout aria-hidden、pointer-events:none、约 1.5s 自动清理） |
| 窄屏 <768        | 顶部保留雀印与余牌/阶段/当前（隐藏品牌名/实时/圈局/方位/房间码）；底部「对局 / 场况 / 战况」三 Tab 上拉面板（打开焦点入面板，Esc/遮罩关闭并归还焦点；开合为临时状态不写入存储）；面板展开时 3D 上移缩小；仅桌面左右面板折叠状态持久化到 `localStorage.mj_ui_left / mj_ui_right`（窄屏不持久化）                                                      |
| 横屏矮窗         | 高度≤520：顶部隐藏品牌名/实时/房间码/圈局/方位；左侧 4 方位单行条（点击展开 200px 浮层）、战况一行 ticker、右侧贴边图标抽屉；行动坞压扁贴底。骰盘与四个弃牌区/手牌同屏为布局目标，未做真机或全视口独立视觉复核                                                                                                                                       |

---

## 玩法与规则

### 基本流程

会话首局投骰定庄 → 数点数定开牌位置 → 跳牌发牌（庄家 14 张，闲家 13 张）→ 轮流摸打 → 碰 / 杠 / 胡 → 结算或流局。

- **杠后补牌**：从牌墙尾摸，头尾游标相遇即流局
- **抢杠**：续杠时其他家可胡该牌
- **连庄**：庄家胡牌或流局时连庄，否则下家做庄（此后每局不再重投骰选庄，客户端结算弹窗展示的「下局庄家」即实际庄家；`RULE_DEALER_CONTINUE=0` 可关闭回到每局投骰定庄）
- **本场计数**：庄家每连庄一局 +1，顶栏「圈局」指示器跨局累计；本场只计数不计分（面板文案「本场只计数不计分 · 连庄加番另计」），连庄加番另计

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
│ ui / theme (CSS)     │             │ 静态文件（缓存/压缩/304）│
└──────────────────────┘             └──────────────────────┘
        │ 纯函数 + Vite 打包                    │ 原生 TS 导入
        └──────────► lib/*.ts ◄──────────────┘
              (共享规则：canWin / calcScore / tenpai /
               resolveClaim / validateDiscard / selfOptions)
```

三条设计约束值得留意：

1. **规则只在服务端判定。** 客户端的 `lib/` 调用仅用于本地提示（听牌、可否自摸），任何状态变更都必须经服务端广播。
2. **布局单一来源。** 弃牌落点由服务端下发 `idx`，客户端用 `discardCell()` 换算坐标，双方不再各存一份布局常量。
3. **`lib/` 被两端共享，但加载方式不同（PERF-03）。** Node 服务端直接原生运行 TypeScript 并相对导入 `lib/*.ts`；浏览器侧由 Vite 把 `lib/*.ts` 相对导入打包进主 chunk 与**单机引擎按需 chunk**（`public/src/network.ts` 仅在 `startSinglePlayer` 动态 `import('./single-player/engine.ts')`）。联机页不请求 `/lib/*.ts`，也不下载单机 engine chunk；只有进入 `?mode=single` 才加载 `assets/engine-*.js`。`server/static.ts` 的 `/lib/*.ts` 即时转译（ETag/304/压缩）与 `vite.config.mjs` 的 `serveLibInDev` 仅保留作旧缓存与开发兼容；`vite.config.mjs` 不再将 `/lib/*.ts` 列为 `rollupOptions.external`。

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
  game.html         牌桌（?mode=single 为单机训练）
  replay.html       战报回放页
  assets/           tiles-atlas.webp（运行时牌面图集；派生母版在 scripts/assets/tiles-source/）
  proto/            消息协议定义（protocol.mjs；protocol.d.ts 为类型声明）
  src/
    core/              纯逻辑模块：audio / claim-text / events / geo / net-guard / perf / physics / timing / visible-stats / wall-positions
    ui/                UI 表现模块：claim-buttons / feedback-ui
    scene.ts           Three.js 场景门面（re-export）
    scene/             场景子模块：几何工具箱 / 灯光 / 牌桌 / 牌材质 / 俯视硬隐藏
      env/             环境：布局锚点 / 材质库 / 房间建筑 (room-building.ts) / 家具道具 / 灯笼 / 植物 / 字画 / 体积窗光
    board.ts           牌实例管理、副露渲染、牌桌重置
    animation/         补间核心 + 牌 / 骰子 / 牌墙动画
    handlers/          按消息类型分发的处理逻辑
    state/             模块间共享的可变引用
    theme/             tokens / base / game / lobby 四层 CSS
    i18n/zh.ts         中文文案字典
    single-player/     本地引擎（替代 WebSocket，驱动 3 个 AI）
scripts/
  gates/               CI 门禁与校验（platform-gates / license / syntax / regression）
  e2e/                 端到端与稳定性（e2e-accelerated / multi-round / anomaly / smoke）
  perf/                性能与场景度量（perf-bench / audit-scene-metrics / shots）
  bake/                图集烘焙脚本与 manifest（assets 母版仍在 scripts/assets/）
  archive/             已归档的一次性辅助脚本与说明
  lib/                 脚本共用库（lib-resolver / chrome-launcher）
test/
  unit/                Node 单元测试（npm test = node --test test/unit/*.test.ts）
  harness/             测试装配与夹具（core-harness / env / test-deck / engine 探针）
  probes/              浏览器 / 几何 / 性能人工探针（非 npm test 入口）
```

---

## 开发

```bash
npm run dev            # Vite 开发服务器 (5173)，同时拉起游戏服务端 (8080)
npm run typecheck      # tsc --noEmit
npm run lint           # eslint
npm run format         # prettier
npm run build          # Vite 生产构建输出到 dist/（同时生成 .br/.gz 预压缩 sibling）
npm run bake:atlas     # 由 34 张派生母版重烘 public/assets/tiles-atlas.webp 与 scripts/bake/bake-manifest.json
npm run check:atlas    # 重烘到临时目录并与交付物/manifest 逐字节+像素校验（不改文件）
```

### 测试

```bash
npm test               # 单元测试（node --test）
npm run test:cov       # Node 覆盖率门禁（c8：行/语句 ≥50%、分支 ≥50%、函数 ≥45%；CI 已移除 continue-on-error，真实阻塞）
npm run test:coverage:node     # 仅输出 Node 口径覆盖率（不设阈值；= c8 node --test）
npm run test:coverage:browser  # 真实浏览器 3 场景 V8 function/range 粗粒度执行覆盖（需 Edge/Chrome，不是 TS 行覆盖率）
npm run test:coverage:all      # 先 Node 口径后浏览器口径（两份报告独立，不可相加）
npm run test:all       # Node 侧聚合: 单测 → 起测试服务端 → e2e → multi-round → anomaly（不含浏览器门禁/覆盖率）

# 下面这些需要先起服务端（NODE_ENV=test PORT=18080 node server.ts；CI 里是分步跑的）
npm run test:e2e       # 端到端（WebSocket 客户端直连，不需要浏览器）
npm run test:multi-round
npm run test:anomaly   # 异常注入
npm run test:mobile    # 移动端设备模拟冒烟（375×667 / 812×375；需服务端 + Edge/Chrome）
npm run test:platform-gates          # P0 门禁纯逻辑自测 40 项（无浏览器/无服务端）
npm run test:platform-gates:browser  # P0 门禁正/反例端到端 8 项（真实浏览器 + 硬件 GPU，自起隔离服务端，约 2 分钟）
```

**浏览器门禁（PERF-01/07/02/03/04 修复后口径）**

- `npm run test:perf -- [url] [frames] [--update-baseline]`：真实 rAF 帧间隔采样（预热 30 帧后固定收齐请求帧数）。默认要求**硬件 GPU**与**已存在基线**；缺基线 `exit 2`，只有显式 `--update-baseline` 才建立基线（结果标记 `baseline-updated` / `gate.evaluated=false`，不构成通过）。硬门禁：平均 FPS ≥ 50、P95 帧间隔 ≤ 50ms、采样完整、硬件 GPU；相对同机基线：典型 FPS（1000/P50）回退 ≤20%，P90 回退 ≤ max(基线×20%, +5ms)。P99/max/Long Task 仅记录作诊断（对共享机瞬时抖动敏感）。比基线更快不失败；`PERF_SOFTWARE=1` 仅显式软件对照且永不能通过。基线/结果写 `test-results/platform-gates/`（默认不入库）。**（PERF-08 后口径）FPS 是 rAF 帧间隔节拍，不等于 `renderer.render` 次数**：空闲降帧后门禁仍可显示约 144fps，但硬件空闲页实际约 18–20 renders/s；渲染预算请看 `window.__renderStats()`/探针 renders 与 calls。
- `npm run test:visual -- [--update-baseline]`：逐像素（单通道容差 8/255、差异像素占比 ≤0.1%）+ 8×8 分块 SSIM（≥0.995）门禁；尺寸不一致失败。默认必须已有基线，显式 `--update-baseline` 仅建立/更新基线，不构成通过。为消除程序化纹理/战况时间/CSS 动画/3D 光照相位造成的非确定性，视觉 harness 仅在采集页面注入固定随机种子、固定显示时钟、暂停 CSS 动画与虚拟单调时钟（冻结在 8000ms）；不改生产代码，性能/移动端不注入。
- `npm run test:mobile`：服务端不可达 `exit 2`；要求场景/相机/controls/renderer 就绪与真实渲染帧；仍为 DevTools 设备模拟、真机未验证。
- 产物不写仓库根：默认在 `test-results/platform-gates/**`（可用 `PERF_BASELINE` / `PERF_OUT_DIR` / `VISUAL_BASELINE_DIR` / `VISUAL_OUT_DIR` / `MOBILE_OUT_DIR` 覆盖）；基线是机器/GPU 相关本地产物，跨 GPU 或软件渲染不得复用。
- 浏览器解析顺序：`CHROME_PATH` / `PUPPETEER_EXECUTABLE_PATH` 显式指定（路径不存在直接报错，不回退）→ Puppeteer 缓存 → 系统已安装 Chrome/Edge/Chromium（含 Windows Edge x64/x86/用户级）。三个门禁脚本**默认严格**：无可用浏览器 `exit 1`「门禁未运行」；只有显式 `REQUIRE_CHROME=0` 或 `ALLOW_MISSING_BROWSER=1` 才打印「未运行」并 `exit 0`（不构成通过）。不再要求必须执行 `npx puppeteer browsers install chrome`。
- 托管 CI（GitHub 托管 ubuntu runner）只运行 `npm run test:platform-gates`（纯逻辑）与真实阻塞的 `npm run test:cov`（Node 口径），**不运行**硬件 GPU 性能、像素视觉、移动端或浏览器侧覆盖率门禁；这些需在硬件 GPU 机器/自托管 runner 上执行。详见 `scripts/gates/platform-gates-README.md` 与 `scripts/archive/fix-platform-P1-README.md`。
- 覆盖率口径：**当前基线：`npm test` 462/462（Node 单测）**；下文 396/396、91.48% 等数字为历史快照口径，仅作回溯参考，不代表当前工作区。`test:cov` 的 c8 仅统计 Node 可执行模块（`lib/**/*.ts`、`server/**/*.ts`、`server.ts` 与 6 个被单测覆盖的纯函数客户端模块 constants / claim-text / wall-positions / wall-view / i18n index / timing；历史快照：verifier v2.1 §23.4 独立运行 396/396 通过，Lines 91.48%（6857/7495）、Branches 84.94%、Functions 82.42%；早先 v1.0 平台复验口径为 91.54%/383 项），**不是全客户端覆盖率**；`test:coverage:browser` 另以真实浏览器采 3 个冒烟场景（lobby/联机等待/单机开局）已加载脚本的 V8 function/range 覆盖（跨场景 74 个 app 模块，functions 57.73%、ranges 58.15%），粗粒度、非 TS 源行映射，两者不可相加或外推为完整客户端测试覆盖率。

端口可配置：`TEST_PORT=18082 npm run test:all`（`test:all` / e2e / multi-round / anomaly 及 mobile-smoke 读 `TEST_PORT`，其次 `PORT`；`test:perf` 默认 URL 为 `http://localhost:8080/game.html?seat=0&name=PerfTest`，`test:visual` 默认 `TEST_PORT || PORT || 18081`，`test:mobile` 默认 18080）。完整环境变量表见 `scripts/gates/platform-gates-README.md`。

### 环境变量

| 变量                        | 默认                  | 说明                                                                                      |
| --------------------------- | --------------------- | ----------------------------------------------------------------------------------------- |
| `PORT`                      | `8080`                | 监听端口                                                                                  |
| `NODE_ENV`                  | —                     | 设为 `production` 时只服务 `dist/`，且不再暴露 `node_modules/`；`test` 时调度器定时器压缩 |
| `ALLOWED_ORIGINS`           | 见下                  | WebSocket Origin 白名单，逗号分隔；配置后为**封闭集合**（不再叠加开发期放宽）             |
| `MAX_CONNECTIONS`           | `100`                 | WebSocket 总连接数上限（非数字时安全回退默认值）                                          |
| `GAME_RECORDS`              | 开启                  | 设为 `0` 关闭对局战报落盘                                                                 |
| `GAME_RECORDS_DIR`          | `<repo>/game-records` | 战报落盘目录（`GAME_RECORDS=0` 时不生效）                                                 |
| `GAME_RECORDS_MAX`          | `5000`                | 战报目录单目录保留条数上限，超出后最旧记录清理                                            |
| `GAME_RECORDS_MAX_AGE_DAYS` | `30`                  | 战报保留天数，超期记录清理                                                                |
| `RULE_SELF_DRAW_PAY`        | `all`                 | 自摸结算：`all`=三家各付全额（传统）；`split`=三家共付总额                                |
| `RULE_DEALER_CONTINUE`      | 开启                  | 设为 `0` 关闭连庄（每局重投骰定庄，连庄加番/本场一并停用）                                |
| `RULE_DRAW_PENALTY`         | `remainder-dealer`    | 流局罚分取整：`remainder-dealer`=余数归庄家起顺时针；`round`=四舍五入                     |
| `ROOMS_API_TOKEN`           | —                     | 设置后 `/api/rooms` 与 `/api/records*` 要求 `Authorization: Bearer <token>`               |
| `LOG_LEVEL`                 | `info`                | 日志级别：`debug` / `info` / `warn` / `error`                                             |
| `LOG_FORMAT`                | `json`                | 日志格式；设为 `text` 输出可读文本（开发用）                                              |
| `LOG_DEBUG_SAMPLE_RATE`     | `0.1`                 | debug 日志采样率（0–1），避免高频调试日志刷屏                                             |
| `MANUAL_TEST`               | 关闭                  | `1` / `true` 启用 `TEST_DEAL` 测试发牌但保持真实节奏（人工测试用，勿用于生产）            |
| `START_SERVER`              | 关闭                  | `1` 强制启动监听（脚本/调试用；正常启动由服务端自行监听）                                 |

### 安全与连接常量（`server/security.ts`，当前为代码内固定值，无环境变量覆盖）

| 常量                     | 默认值          | 说明                                                          |
| ------------------------ | --------------- | ------------------------------------------------------------- |
| `MAX_MSG_PER_SEC`        | `20` 条/秒/连接 | 单连接消息速率上限，滑动窗口限流                              |
| `RATE_WINDOW_MS`         | `1000` ms       | 限流滑动窗口时长                                              |
| `MAX_PAYLOAD`            | `64` KiB        | 单条 WebSocket 消息体大小上限（64 × 1024 字节）               |
| `MAX_CONNECTIONS_PER_IP` | `20`            | 单 IP 连接数上限                                              |
| `MAX_CONNECTIONS`        | `100`           | 全局连接数上限（唯一可由环境变量 `MAX_CONNECTIONS` 调整的项） |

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

### 验证状态与已知限制

#### 第四轮令台收紧与“过”牌重绘（当前工作区，2026-12-21 清晨；独立终验 R4-1–R4-9 全部 PASS）

以 [第四轮独立验证报告](docs/fix-2026-12-21-round4/02-verification-report.md) 为准（验收口径/基线见 [00 基线](docs/fix-2026-12-21-round4/00-baseline-and-acceptance.md)）：

- **用户新反馈（“ui太大了，而且这个‘过’不好看”）已独立复验并修复**：决策令台改为内容自适应（`.action-stage` fit-content + max-width，按钮 `flex:0 1 auto` + 动作 min-width，不再 `flex:1 1 0` 分食 660/760 固定宽）。标准四按钮 offer 2040×1020@1.25 由 **760×147.4 → 556×109.8**（宽 −26.8%/高 −25.5%/面积 −45.5%），1280×640@2 由 **660×132.8 → 492×99.3**（−25.5%/−25.2%/−44.3%）；两按钮（碰/过）不再撑满：2040 **760→274**、1280 **660→240**，同视口两/四宽比 **0.488–0.594**（before 全 1.00）；桌面主按钮 2040 126×70@28、1280 114×66@26，过 106×60@24 / 92×58@22。375×667 四按钮仍满宽 359（仅高度 −7.5%）；812×375 six 宽 −6.6%；小屏 5/6 字 18–22（已知限制）。
- **“过”重绘为“素玉退让签”**：999px 深灰胶囊 + 93–105px 大箭头 →/PASS 改为 12px 牙白温玉底 + 墨字 #33291a + 描金双线 + 朱砂 ESC 小印 + 空心圆；正常态清楚可点（active meanLum 43.8–45.1→182.1–187.5），0s 过期态改低饱和霜化（opacity .78、saturate(.62) brightness(.86)，无 grayscale），不再像脏灰禁用块，仍可读、disabled、点击 no-op、不缩跳；hover/focus-visible/pressed/reduced 保留。active/expired 两态独立审图 PASS。
- **红线零回退**：六视口 × 七状态 42 组：手牌投影/关键 HUD 0 交叠、0 横向溢出、全部中心命中自身/标签未裁切/全在视口；bottomGap 109.7–191.4 不变；旧 playRow 安全带逐值同 before（1280×640 gap 7.8px、1280×800/1440/2040 7.9px，不压手牌/HUD）；键盘/ARIA/点击/hintOnly/disabled/reduced 六视口全保留；第三轮摆牌 after 与 before 几何逐值一致（9/9 checks、scenariosEqual=true）。
- **质量门**：`npx tsc --noEmit` exit 0；`npm test` **457/457**（before 452 + 新增 r4-action.test.ts 5；旧 .test.ts 0 改动）；`npm run build` exit 0（105 modules / 1.81s），dist 31 文件由验收员唯一重建（摘要 `19b07b90…`）；`test:all`（e2e 40/0、异常 5/0、多局稳定）；`test:mobile` 两视口；`platform-gates` 40/40；feedback 79/79；sort 55/55；新 r4 browser 664/664；r3 action 868/868；boundary 33/33；旧 HUD 96 checks 93 PASS / 3 FAIL 为 375×667 sheet 的 450ms 过渡采样工件（独立时序复测 0.8–1.2s 后 3/3 在屏）。旧 `r3-action-browser/boundary` 仅改被新要求取代的尺寸门槛（72→64、44→52、28→24/5·6≥20），功能/a11y 断言 0 删除；产品仅改 `public/src/theme/{tokens,feedback}.css`。
- **限制**：self 长标签四按钮宽缩幅 21.7–24.2% 落在 25% 初稿线下（补充口径≥20% 判合理偏差）；两按钮在 375/812 为 0.591/0.594（接近 0.60）；5/6 为 builder 合法入参合成；单机受控注入未走多人网络认领链；未做真机/读屏器/forced-colors/200% zoom/低端 GPU，未跑 `test:platform-gates:browser` / `test:visual`；构建后未另做 production 浏览器冒烟；审美为独立验收员判断（详见 02 §7）。

#### 第三轮体验优化（历史，2026-12-21 凌晨；独立终验 G1–G8 / A1–A9 全部 PASS）

以 [第三轮独立验证报告](docs/fix-2026-12-21-round3/03-verification-report.md) 为准（验收口径见 [00 基线](docs/fix-2026-12-21-round3/00-baseline-and-acceptance.md)）：

- **用户两条反馈均独立复验成立**：① 摆牌「四方归序」：弃牌单一源 `discardCell(seat,index,total=42)` 按实际张数逐行严格居中（2 参默认=满载 42 旧布局，旧测试 0 改动）；用户张数 `[12,10,11,10]` 四座行心抖动 1.215→**0**、单张首弃牌 −2.025→**0**、填充率 .752/.627/.689/.627→**.941/.784/.862/.784**；42/座容量安全 0 重叠/0 越界、52 兜底安全；六视口 user 态弃牌 43/43 在屏、HUD 命中 0、手牌-HUD 重叠 0（旧 `#playRow` 压手牌 1280×640 16.4px / 1280×800 2.8px 已修）；② 决策按钮「金漆令台」：`#claimBar` 移入 body 级 `#actionStage`，1280×640/1280×800 offer 胡/杠/碰/过 60×34@14px→**159–170×88@30.08px**，self 168.5/162.1/158.1/111.4×88、继续 320×88；bottomGap 14→**109.7–135.2**；375×667/812×375 全部 ≥56×56 无溢出；动作专属形色/纹饰/键帽/扫光、hover/pressed/focus-visible、reduced-motion 关闭动效；键盘/ARIA/hintOnly/expired 六视口全部保持。
- **质量门**：`npx tsc --noEmit` exit 0；`npm test` **452/452**（旧测试 0 改动，+15 layout +5 action）；`npm run build` 105 modules / 1.93s，dist 31 文件由独立验收员统一重建（集合摘要 `425b8691…`）；`test:all`（e2e 40/0、多局、异常 5/0）、`test:mobile` 两视口、`platform-gates` 40/40 通过；旧 HUD 浏览器 95/96（1 项为 450ms 采样在 ≈2fps 下的过渡中间态，独立时序复测约 0.8s 后正常在屏，非回归）、feedback 79/79、sort run2 55/55（run1 因 6 次随机庄家均非人类庄而 1 项抽样失败，重跑即过）。
- **已知限制**：16–27 张时副露架近侧受南墙遮下半（28+ 回退旧外沿带）；决策令台是 decision-only 临时浮层，可短时盖南家牌河/南墙/副露（375×667/812×375 与南家弃牌 y 重叠 31px），手牌/HUD 不盖；200ms 居中补间最大半格 .405；1024–1175 宽兜底字号 21px、1024×600 playRow 底距 4px（非冻结 A1 视口）；5/6 按钮为 builder 合法入参合成；无真机/读屏器/低端 GPU；未跑 `platform-gates:browser` 与第一轮全部浏览器套件。

#### 第二轮体验优化（历史，2026-12-20 晚；独立复验 A–H 8/8）

以 [第二轮独立验证报告](docs/fix-2026-12-20-round2/verification-report.md) 为准：

- **用户反馈 A–H 八项全部独立验收成立（8/8，无 fail 项）**：A 发完牌即自动排序并保持（DEAL_END 当场与 +30/120/620/1500ms 均有序；SYNC 后 len14 仍有序且 id 集合不变；根因是旧 `setTimeout(600)` 与在途发牌补间）；B 战况记录贴屏幕底边（桌面收起 57px、距底 6px，不压手牌与行动坞；Enter/点击可展开最多 40 条，再收起；矮横屏 ticker、窄屏战况 Tab）；C 相机抬高（`layout.ts`：桌面 `dist 21.5 / polarDeg 44`，竖屏 `dist 30.5 / polarDeg 56`，矮横屏 `dist 24 / polarDeg 51`；实测等效极角 38.97°/64.88°/45.07°，桌面相机高度 12.86→15.47，min/maxDist/极角约束未动）；D 盆景与大盆栽开腔露出深褐土面 `#241a12`（盆景同机位采样亮度均值 53 vs 基线 184.6；盆沿仍青瓷）；E 自摸/点炮结算升级（印章 + 赢家座位/名字 + 自摸/点炮方式 + 点炮者→胡牌者文字/箭头双编码 + 和牌张 + 赢家手牌 + 番型明细 + 各家累计总分与经零和校验的本局分差）；碰/明杠/暗杠/续杠有独立 callout（`aria-hidden`、`pointer-events:none`、约 1.5s 自动清理），`prefers-reduced-motion` 关闭关键帧，375×667/812×375 可滚可关；F 弃牌改为四行 `[6,9,12,15]` 对角扇区（列距 .81、行距 1.215；容量 42 张/家；内沿 2.505、外沿 7.25 vs 牌墙内沿 7.35，留 .10；超过 42 张在末行中央格 9 个微偏移叠放；四家各 24/30/40/42/52 张 wallHits=0，出桌=0）；G 结算关闭后左栏 `#winnerBanner` 持续写「本局赢家 + 玩家名 + 方位 + 自摸/点炮（来源方位）」，玩家行加文字徽标「赢家」，手机顶部同文胶囊；新局清除。流局显示「本局流局/无人胡牌」；H 删除右侧重复「最近弃牌」，出牌流只在战况记录中保留一条（花色圆点仅装饰），右栏保留余牌大数/庄/当前/阶段/房间/6 个操作入口，手机默认折叠态点开余牌统计 Tab 正常显示 34 格并可切回。
- **本轮全套回归**：`npm test` **432/432**（旧 396 测试文件哈希 0 改动且全过；新增 36 全过）；`npx tsc --noEmit` exit 0；`npm run build` exit 0（104 modules，dist 于 20:31:56 重建）；`TEST_PORT=18352 npm run test:all` exit 0（unit 432、e2e 40 通过/0 失败、多局稳定、异常注入 5 通过/0 失败）；`TEST_PORT=18354 npm run test:mobile` exit 0（375×667、812×375）；`npm run test:platform-gates` 40/40；`test/fix-hud-browser.mjs` 布局段完整复跑 **96/96 PASS**；证据 `final-snapshot.json`、`final-dist-manifest.json`、`final-evidence-manifest.json` 及 final 日志（见第二轮报告 §2/§6）。
- **第二轮限制/观察（非 fail）**：无头 SwiftShader ≈2fps，时序取证等状态稳定，截图 10–18s；A 的 autoSort=关闭路径与更广联机重连仅单测/实现者浏览器覆盖；E 的 callout 截图在测试端临时延长 `holdMs` 到 60s（真实 1.5s 自动消失已另测），流局及二次结算重看部分为 UI 状态注入/合成；D 未另拍大盆栽像素；F 超 42 张为叠放兜底不声明不重叠，42 张以内才断言两两不交；G 流局为 UI 状态注入而非真实打空；左栏听牌提示行出现时底注可能被 max-height 裁切（既有观察）；未跑 `test:platform-gates:browser`（旧视觉/性能基线基于第一轮画面，本轮为有意视觉/镜头改动）及第一轮全部浏览器套件；未做真机/低端 GPU/读屏器/长时浸泡。
- **构建与冻结**：第一轮报告 `docs/fix-2026-12-20-round1/verification-report.md` 的 155 文件快照是 2026-12-20 04:26 的历史冻结；第二轮最终快照为 248 文件（`docs/fix-2026-12-20-round2/verification/final-snapshot.json`），构建后验证全程只读生产源码。

#### 第一轮 38 条缺陷修复（历史，本轮未回退）

以 [第一轮独立验证报告](docs/fix-2026-12-20-round1/verification-report.md) 的复验结论为准（原缺陷 38/38 于 verifier v3.0 最终冻结通过；旧快照不再代表第二轮后的当前工作区）：

- **原缺陷 38/38 已独立验收成立（verifier v2.1 §23）**：P0 9/9（RULE-01..04、UI-01/02/05、PERF-01/07）；P1-RULES（RULE-05..08/NEW-002，RULE-01..08 全通过）；P1-UI（UI-03/04/06–15、NEW-001 客户端防御、NEW-003）；P2-UI 的 **UI-16**（1280×800 左面板底注完整、1024×768 整条隐藏无半行裁切、1400×900 不回归）；P1-PLATFORM 的 **PERF-02/03/04** 与 **PERF-06**；R-FIX-01 的 MOD-01/02/03/05/06、Phase 0 与后续 **PERF-08 / NEW-004 专门回归**。
- **PERF-06 已实现并独立验收（verifier v2.1 §23）**：10 次有效新进程冷启动（RTX 5090 headless Edge，1280×720，production dist）**10/10 `loaderHidden < 2000ms`**——loaderHidden 中位 **1892.5ms [1861.5..1993.9]**、loopRendering 中位 **1873.4ms [1833.2..1976.6]**、FCP 中位 598ms [576..640]、DCL 68.8ms、load 71.5ms、initScene 1154.1ms、compile+预热 622.3ms、longTask 2 次/合计中位 1299ms；修复前 verifier v1.0 独立 3 次为 loaderHidden 8958ms / loopRendering 8935ms / compile+预编译 7029ms / longTask 3 次 7919ms。实现者 a16 3 次（loaderHidden 1862–1892.5ms、loop 1840–1871.4ms）落在独立区间内。机制：warmup 改为在 composer 的 HDR RT 下 `compileAsync`（与非空 target 的 `LinearSRGB + NoToneMapping` 程序变体一致，`finally` 恢复 target）；新增 `scene/warmup-compile.ts` 以 1×1 HalfFloat 临时 target 提前并行编译主体材质，与真实 PMREM/环境几何重叠；占位环境贴图采用相同 `CubeUV` mapping 与 `image.height=512` 且提前设置同参数雾，真实 PMREM（128 面）在首帧前替换；内部 PMREM/warmup 预渲染期间临时关闭 `checkShaderErrors` 并恢复；桌面 `antialias:false`，抗锯齿由 composer HDR RT MSAA（4×/2×）承担；`main.ts` 的 PERF-08 门控/rAF 节拍、`warmupDone`、4 个 `?dbg=1` 钩子未改，默认同步预编译兼容路径保留。**限制/取舍**：最慢有效样本 1993.9ms，距 2s 余量仅 **6.1ms**（后续新增启动工作可能破线，建议以 >1900ms 预警）；PMREM 256→128 面未做专门 A/B 视觉等价量化，仅由自洽 visual gate 与后续截图确认，建议后续 A/B 或配置回退；`antialias:false` 在 composer 构造失败走直出回退时会失去桌面 canvas MSAA（罕见异常路径）；程序 cacheKey 对齐未独立重计数（由性能与日志佐证）；**仅本机 RTX 5090 headless Edge 条件达标，无真机/移动端/低端 GPU/持久 profile/长时浸泡实测**；verifier 另有 1 次同服务端复用 seat0 的 harness 异常样本（4887.9ms）已归因并排除，不计产品回归。
- **PERF-08 已实现并独立验收（verifier v1.3 §21，原缺陷已并入 38/38）**：空闲按需渲染/降帧门控 (`scene/render-clock.ts` + `main.ts`) 在硬件 GPU 下生效——空闲等待页 3s 内 rAF 帧数保持 433，但实际 `renderer.render` **433→54 次（−87.5%）**、main calls 41,568→5,184（−87.5%）、render 耗时 526.2→122.3ms（−76.8%）；单机 play 空闲 **433→54 次**（calls 98,291→11,934，−87.9%，耗时 897.0→112.1ms）；reset 动画期间 162/162 全速未冻结、结束后回到低频，选牌/拖拽/输入 450ms/强制帧正常。**NEW-004 专门竞态回归已补并独立验证成立（`test/fix-render-new004.test.ts` 3/3）**。限制：SW 软渲染空闲仍约 20fps 氛围重绘（无收益，仅正确性）；仅 3s 空闲窗、无长时浸泡；`visibilitychange` 为 synthetic；无真机/60Hz/集显/移动端实测。
- **FPS 读数口径（PERF-08 后必须区分）**：`test:perf` 的 FPS/P95 来自 rAF 回调帧间隔（主循环节拍），**不是 `renderer.render` 次数**。PERF-08 保留每帧 rAF 主循环、仅降低空闲 `renderer.render`；因此门禁可显示约 144fps，而硬件空闲页实际仅约 **18–20 renders/s**。评估渲染预算/回归请结合 `?dbg=1` 的 `window.__renderStats()` 或渲染探针的 renders/calls，不可把 perf gate FPS 当作渲染次数。
- **仍未完成 / 部分达标 / 未验证**：
  - **MO-02 / R-FIX-01 剩余未达**：对局 main calls ≤250（独立 220）与 shadow delta ≤350（独立 334）达标，但材质 groups 139 > 120 未达（未做牌体单材质/InstancedMesh/MO-18）；PERF-06/PERF-08 的修复不改变该项结论，不能写成 R-FIX-01 全部可选目标达成。
  - **其他未验证/限制**：MOD-02 未做拖影/抖动 A/B 量化；MOD-03/显存数据为 GL 分配/公式估算（无 GPU 显存分析器）；无真机/移动端/低端 GPU/持久 profile/长时浸泡实测；无读屏器实测；浏览器覆盖仅 3 场景粗粒度（非 TS 行映射、非全客户端）；SW 空闲约 20fps 氛围重绘。
- **P1-DOCS 文档状态（第一轮）**：verifier v3.0 §24 已抽查 task-22 最终文档补丁成立并确认第一轮冻结快照 155/155 哈希未变；该冻结已被第二轮改动取代，当前状态以本轮报告与工作区为准。
- **验证边界**：PERF/冷启动/覆盖率数据来自本机 Windows headless Edge（RTX 5090 硬件 ANGLE D3D11 或标注的 SwiftShader 结构口径），均非真机/低端 GPU 结论。其余未关闭/未验证项以验证报告与补充清单为准。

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

静态资源缓存、校验与压缩由后端统一下发（`dist/assets/*` immutable；HTML/未哈希 no-cache + ETag/Last-Modified + 304；文本 br/gzip + `Vary: Accept-Encoding`）；`nginx.conf.example` 已移除会覆写/重复后端 `Cache-Control` 的 `expires`/`add_header`，由反代透传。

进程守护见 `ecosystem.config.cjs`（PM2）。注意：房间状态是**进程内存态**，
PM2 必须单实例运行（配置已固定 `instances: 1` / `fork`）；多 worker 会让不同
玩家落进互不相识的房间，永远凑不齐一桌。nginx 反代配置同样只挂一个上游。

---

## 技术栈

Three.js 0.180 · TypeScript 6 · Vite 6 · ws 8 · Node.js ≥ 22.18

物理层没有引入 cannon-es：牌与骰子的位姿全部由动画驱动，只配了一套同名兼容的轻量 transform 容器（`public/src/core/physics.ts`），省下约 200 KB。

---

## 许可

MIT，见 [LICENSE](LICENSE)。

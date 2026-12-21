# 平台验证门禁说明（PERF-01 / PERF-07 修复）

> 维护：repair-platform（P0-FIX-03 / task-9）｜适用基线：v2.4.3（`b9324d5` 之后工作区）｜面向：验证员、P1-DOCS、后续维护者。

本文件说明官方浏览器验证脚本（性能 / 视觉 / 移动端）在本次修复后的真实口径、命令、阈值、产物位置与限制，并给出 README 需要同步更新的原文位置，供 P1-DOCS 单一收口时引用。治理三文档、旧审查文档与 README 本身未由本工作包修改。

## 1. 修复对照

| 审查项                  | 修复前根因                                                                                                                              | 修复后行为                                                                                                                                                                                                                                                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PERF-01 浏览器探测      | `_chrome.mjs` 只有 Chrome 安装路径，不认 Edge x86/x64/用户级；找不到即 `exit 0`                                                         | 补齐 Windows Edge x64/x86/用户级、Chrome x64/x86 与 macOS/Linux 常见路径；显式 `CHROME_PATH` 指向不存在文件时直接报错不回退；三个门禁脚本默认严格，浏览器不可用 `exit 1`，仅显式 `REQUIRE_CHROME=0` 或 `ALLOW_MISSING_BROWSER=1` 才打印「未运行」并退出（不构成通过）                                                     |
| PERF-01 导航等待        | 三脚本依赖 `networkidle2`；持续 WebSocket 下不稳定，真实环境 15–30s 超时                                                                | 统一 `waitUntil:'load'` + 显式应用就绪：场景 `__sceneRefs` 的 renderer/scene/camera 已建且 `renderer.info.render.frame > 0`、canvas 非零；视觉/移动端还等待 loader `.hide` 且透明过渡完成；任何时刻错误弹窗打开立即报错。游戏页由测试 harness 自动附加 `dbg=1` 以读取就绪句柄（应用本身只在 `?dbg=1` 暴露 `__sceneRefs`） |
| PERF-01/07 渲染器       | perf-bench、visual-regression 强制 SwiftShader，mobile-smoke 强制 `--disable-gpu`/`--use-gl=swiftshader`；官方读数 0.6–0.81fps 无代表性 | 默认硬件 GPU 启动（不加软件光栅参数），记录实际 `UNMASKED_RENDERER_WEBGL` 与 `rendererClass`；`PERF_SOFTWARE=1`（或 `GATE_SOFTWARE_GL=1`）仅作显式对照，软件渲染永远不能通过性能门禁                                                                                                                                      |
| PERF-01 FPS 门禁        | 源码没有任何 FPS 判断；仅当 cwd 存在 `perf-baseline.json` 时比较 P99 ±20%，首次只写基线 exit 0；CI 注释却宣称 FPS<50 硬门禁             | perf-bench 实现真实帧间隔采样与可失败门禁（见 §2）：平均 FPS<50、P95>50ms、非硬件 GPU、采样不完整、基线缺失/不兼容/回退超容差均失败（P99/max 仅记录作诊断）；无基线默认 `exit 2`，只有显式 `--update-baseline` 才建立基线且结果标注 `baseline-updated` / `gate.evaluated=false`（不构成通过）                             |
| PERF-07 墙钟等待/伪帧时 | `setTimeout(FRAMES*16/60+5000)` 与采样帧数脱钩；劫持全局 rAF 记录所有回调间隔，同帧多个订阅者会产生 0 间隔                              | 页面内专用 rAF 探针：丢弃预热帧后固定收集 N 个连续呈现间隔 `ts[i]-ts[i-1]`；FPS=样本数/采样时长；同时记录 P50/P90/P95/P99/max、>33.4ms 慢帧、>100ms 严重卡顿、Long Task(>50ms)、JS 堆变化。只有收齐 N 帧才算采样完整                                                                                                      |
| PERF-07 视觉比较        | `compareScreenshots` 只比较 PNG 文件大小                                                                                                | 内置 node:zlib PNG 解码逐像素比较：单通道容差（默认 8/255）+ 差异像素占比（默认 ≤0.1%）+ 8×8 分块 luma SSIM（默认 ≥0.995）；尺寸不一致直接失败；失败场景输出红标差异图、HTML 报告与 JSON。无基线默认 `exit 2`，不自动创建基线                                                                                             |
| 产物污染                | `perf-baseline.json`/`perf-result.json` 写 cwd，`screenshots/` 写仓库根                                                                 | 默认全部写 `<项目>/test-results/platform-gates/**`（.gitignore 已忽略 `test-results/`）；不再向 cwd/仓库根写基线、结果或截图                                                                                                                                                                                              |
| 移动端静默通过          | 导航超时；服务端不可达打印 skip exit 0；读不到 `__sceneRefs`/`camera` 时 `camDist == null` 被当作通过                                   | 服务端不可达 `exit 2`；要求场景/相机/controls/renderer 存在且真实渲染；相机距离须在 [11.5, 34.5]（竖屏/横屏档位实测 25.65/24.18）；控制台错误（过滤 favicon/WebGL/GPU/Autoplay 提示）与未捕获异常均失败                                                                                                                   |
| CI 声明不一致           | 托管 ubuntu runner 上声称严格 FPS 门禁（实际首跑只写基线），视觉步骤 `continue-on-error: true`                                          | 移除托管 CI 中不真实的 GPU 性能步骤与不阻塞的视觉步骤，写明原因与 GPU/自托管 runner 执行命令；托管 CI 仅运行无浏览器的 `npm run test:platform-gates` 纯逻辑自测。覆盖率步骤的 `continue-on-error` 属 PERF-04/P1 范围未改，注释保持清楚                                                                                    |

## 2. 性能门禁（scripts/perf/perf-bench.ts）

```powershell
# 先起测试服务端（CI 本地示例；端口可自定，需与 URL 一致）
$env:NODE_ENV='test'; $env:PORT='18080'; node server.ts
# 1) 显式建立/更新基线（仅采集写入，不构成门禁通过）
npm run test:perf -- 'http://127.0.0.1:18080/game.html?seat=0&name=PerfTest' 200 --update-baseline
# 2) 真正门禁：同 URL/同帧数复跑比较（通过 exit 0，失败 exit 1）
npm run test:perf -- 'http://127.0.0.1:18080/game.html?seat=0&name=PerfTest' 200
# 3) 缺基线直接检查：应 exit 2 且不产生基线文件
$env:PERF_BASELINE="$PWD/tmp/nonexistent-baseline.json"
npm run test:perf -- 'http://127.0.0.1:18080/game.html?seat=0&name=PerfTest' 200
```

- 直接运行：`node scripts/perf/perf-bench.ts [url] [frames] [--update-baseline]`；默认 `url=http://localhost:8080/game.html?seat=0&name=PerfTest`、`frames=1000`（`frames` 须为 ≥10 的整数）。
- 游戏页自动补 `dbg=1`（只用于读取就绪/渲染器信息，不改玩法与渲染路径）。

### 判定规则（全部满足才 `pass`）

| 检查 id               | 条件                                                                                                                  | 失败原因                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `frames-complete`     | 实际样本数 == 请求帧数                                                                                                | `frames-incomplete`                                      |
| `hardware-gpu`        | `rendererClass === 'hardware'`（SwiftShader/llvmpipe/WARP/Basic Render 等判软件）                                     | `renderer-not-hardware`                                  |
| `fps-min`             | 真实平均 FPS ≥ `PERF_FPS_MIN`（默认 50）                                                                              | `fps-below-min`                                          |
| `p95-max`             | P95 帧间隔 ≤ `PERF_P95_MAX_MS`（默认 50ms）                                                                           | `p95-above-max`                                          |
| `baseline-available`  | 默认门禁模式下基线文件必须存在                                                                                        | `baseline-missing`（exit 2，`verdict=missing-baseline`） |
| `baseline-compatible` | 场景键（URL pathname+query，忽略 host/port）与请求帧数完全一致                                                        | `baseline-incompatible`                                  |
| `baseline-fps`        | 典型 FPS（1000/P50）≥ 基线典型 FPS × (1 − `PERF_BASELINE_FPS_TOL_PCT`%，默认 20%)                                     | `baseline-fps-regression`                                |
| `baseline-p90`        | P90 ≤ max(基线 P90 × (1 + `PERF_BASELINE_P90_TOL_PCT`%，默认 20%), 基线 P90 + `PERF_BASELINE_P90_FLOOR_MS`，默认 5ms) | `baseline-p90-regression`                                |

比基线更快不会失败（旧实现用绝对差 ±20%，更快也被判回归，已移除）。阈值校验非法会直接报配置错误 exit 2。

**稳健性口径（实测依据）**：在共享开发机上首次端到端自测时，正常样本遭遇其它进程造成的瞬时外部争用（120 帧样本内 7 个 long task、max 347ms、P99 194ms），平均 FPS 从基线约 131 降到 71，但 P50/P90 仍为 7.0/7.1ms；旧草案用 P99 与平均 FPS 做基线比较会把这种外部瞬时停顿误判为产品回归。因此最终门禁：绝对平均 FPS≥50（吞吐下限）与 P95≤50ms（用户可感知卡顿上限）；相对基线用 P50 派生的典型 FPS 与 P90（持续/系统性变慢会使它们同步回退），P99/max/Long Task 如实写入结果 JSON 但不作门禁条件。每帧持续卡顿（如注入 55ms 忙等）会把 P50/P90/P95 全部抬高并压低平均 FPS，必然触发全部相关检查。基线写入还要求本次采集满足绝对阈值且为硬件 GPU、完整采样、无卡顿注入，否则拒绝写入基线。

### 参数与环境变量

| 变量                                                                                     | 默认                                                    | 说明                                                                                                          |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 位置参数 `url` `frames`                                                                  | 见上                                                    | CLI 参数；`--update-baseline` 显式建/更新基线                                                                 |
| `PERF_BASELINE`                                                                          | `<项目>/test-results/platform-gates/perf-baseline.json` | 基线路径（机器/GPU 相关，不入库，不跨 GPU/渲染器复用）                                                        |
| `PERF_OUT_DIR`                                                                           | `<项目>/test-results/platform-gates`                    | 结果写 `<outDir>/perf-result.json`                                                                            |
| `PERF_UPDATE_BASELINE`                                                                   | 未设                                                    | `=1` 等价 `--update-baseline`                                                                                 |
| `PERF_FPS_MIN` / `PERF_P95_MAX_MS`                                                       | 50 / 50                                                 | 绝对门禁阈值（平均 FPS / P95 帧间隔 ms）                                                                      |
| `PERF_BASELINE_FPS_TOL_PCT` / `PERF_BASELINE_P90_TOL_PCT` / `PERF_BASELINE_P90_FLOOR_MS` | 20 / 20 / 5                                             | 相对基线容差（典型 FPS / P90 帧间隔）                                                                         |
| `PERF_WARMUP_FRAMES`                                                                     | 30                                                      | 采样前丢弃的预热帧数（不计入门禁样本）                                                                        |
| `PERF_NAV_TIMEOUT_MS` / `PERF_READY_TIMEOUT_MS` / `PERF_SAMPLE_TIMEOUT_MS`               | 60000 / 90000 / max(30000, frames×300)                  | load 导航 / 应用就绪 / 采样超时（超时未收齐帧判失败）                                                         |
| `PERF_SOFTWARE`                                                                          | 未设                                                    | `=1` 显式 SwiftShader 对照；仍不能通过硬件 GPU 门禁，仅记录对照数据                                           |
| `REQUIRE_CHROME`                                                                         | 未设（严格）                                            | 门禁默认严格：无浏览器 exit 1；仅 `REQUIRE_CHROME=0` 或 `ALLOW_MISSING_BROWSER=1` 允许打印「未运行」并 exit 0 |

退出码：`0` 门禁通过，或显式基线更新成功（结果 `verdict=baseline-updated`、`gate.evaluated=false`、`gate.passed=null`，**不是通过**）；`1` 门禁失败（含采样异常/不完整）；`2` 缺基线、配置错误、浏览器不可用/启动失败。

## 3. 视觉回归门禁（scripts/e2e/visual-regression.ts）

```powershell
$env:PORT='18081'   # 或 TEST_PORT；默认 18081
# 1) 显式建立/更新基线（仅采集，不构成通过）
npm run test:visual -- --update-baseline
# 2) 真正像素/SSIM 门禁
npm run test:visual
```

- 场景：`lobby`（`/`）+ `game-seat0..3`（`game.html?seat=i&name=VisualTest&dbg=1`），视口 1280×800、DPR 1。
- 基线：每个场景 `<baselineDir>/baseline-<name>.png` + `baseline-meta.json`（记录 GPU/浏览器/阈值/确定性注入配置）。默认 `VISUAL_BASELINE_DIR=<项目>/test-results/platform-gates/visual-baseline`。
- 输出：`VISUAL_OUT_DIR` 默认 `<项目>/test-results/platform-gates/visual`，含 `current/<name>.png`、`diff/<name>.diff.png`（失败时红标超容差像素）、`report.html`、`visual-result.json`；不再写仓库根 `screenshots/`。

### 像素判定与阈值

- 逐像素：RGBA 任一通道差 > `pixelThreshold`（默认 8/255）记为差异像素；差异像素占比 > `maxDiffRatio`（默认 0.001 = 0.1%，约 1024/1,024,000 像素）失败（`pixel-diff-ratio-exceeded`）。
- 结构相似度：RGB 亮度 8×8 分块 SSIM（C1=(0.01×255)²，C2=(0.03×255)²）像素加权均值 < `minSsim`（默认 0.995）失败（`ssim-below-min`）；同时记录 `worstBlockSsim`、平均绝对误差 MAE、最大通道差。
- 尺寸不一致：`comparable=false`，`reasons=['dimensions-differ']`，判失败。
- 环境变量：`VISUAL_PIXEL_THRESHOLD`（0–255）、`VISUAL_MAX_DIFF_PCT`（0–100，百分比，默认 0.1）、`VISUAL_MIN_SSIM`（0–1）、`VISUAL_SETTLE_MS`（就绪后额外等待毫秒；默认按场景 lobby 500ms / game 1200ms）、`VISUAL_NAV_TIMEOUT_MS`/`VISUAL_READY_TIMEOUT_MS`（60000/90000）、`VISUAL_UPDATE_BASELINE=1`、`PERF_SOFTWARE=1`（仅对照）、`REQUIRE_CHROME` 同上。

### 确定性注入（仅在视觉 harness 页面生效，不改生产代码）

修复过程中实测发现：同一硬件 GPU、同一代码，连续两次视觉采集的 4 个 3D 场景最初有 0.16%–2.95% 像素差异、SSIM 0.93–0.97；逐步消除下列应用侧非确定性后仍有残留，根因均为真实渲染/交互状态随加载耗时或墙钟漂移，而非 GPU 随机噪声：

1. 场景程序化材质/纹理（`public/src/tex/*` 的 wood/fabric/ceramic/metal/art 等）大量使用 `Math.random()`，每次加载裂纹/布纹不同；
2. 战况记录 `pushLog` 用 `new Date()` 生成「分:秒」显示时间，两次采集文字不同；
3. 实时脉冲点/加载等 CSS 动画相位随截图时刻漂移；
4. 主循环以 `performance.now()` 计算 `elapsed` 传给 `updateFx(elapsed)`（窗光光池 `sin(t*0.7)`、体积光柱 `sin(t*0.9+1.3)` 呼吸）；冷/热启动及截图墙钟差异使相位漂移，实测仅修 1–3 后 `game-seat1/game-seat3` 仍有 0.83% 像素差（maxChannelDelta 21、SSIM 0.9899，差异集中在桌面/骰盅光斑）。

视觉门禁在页面脚本执行前注入（`page.evaluateOnNewDocument`，记录于结果与基线 meta 的 `determinism` 字段）：

- `Math.random` → 固定种子 mulberry32（默认种子 `0x51554a55`）；
- 仅无参 `new Date()` → 固定本地时间 2026-01-01 12:00:00（`Date.now()` 与带参构造仍走真实时钟，不影响倒计时/逻辑）；
- CSS 动画暂停在起始帧（`animation-play-state:paused; animation-delay:-0.001s`），过渡时长/延迟归零，隐藏文本光标；
- **虚拟单调时钟**：`performance.now()` 仅在 rAF 回调时按固定步长（默认 1000/60 ms）推进，到目标虚拟时刻（默认 8000ms，约 480 帧）后冻结并保持；rAF 回调时间戳同源。应用 `startTime`/`elapsed`/`updateFx` 相位由帧步进唯一确定，与冷/热启动和截图墙钟无关；场景在固定虚拟时刻静止后截图。就绪条件额外等待该时钟冻结（`waitVirtualClock`）。此注入仅用于视觉采集；性能/移动端脚本不注入，保留真实计时。

注入后实测（虚拟时钟）：同一基线下连续两次门禁复跑，5 场景全部差异像素 0/1,024,000、SSIM=1.0、MAE=0、maxChannelDelta=0（逐像素一致）；CLI 基线更新 30.3s、两次门禁各约 29.6s。注意这不会放过真实回归：注入可见 DOM 覆盖层后真实截图在 `game-seat0` 产生 32,000/1,024,000 = 3.125% 差异像素（maxChannelDelta 241）并触发 `pixel-diff-ratio-exceeded` 与 `ssim-below-min` 失败、产出差异图，其余场景仍通过（见 §6 证据）。基线/阈值仍与机器、GPU、缩放、字体环境相关，应同环境生成并同环境比较；记录 `rendererDrift` 用于提示基线渲染器与当前不同。局限：虚拟时钟把视觉画面固定在启动后 8s 虚拟时刻（约 480 帧的固定步进），不覆盖长时动画/滚动时序/真实点击交互后的动态过程；门禁针对稳态布局与渲染回归。

## 4. 移动端模拟冒烟（scripts/e2e/mobile-smoke.mjs）

```powershell
$env:NODE_ENV='test'; $env:PORT='18080'; node server.ts   # 另开终端
npm run test:mobile        # 或 TEST_PORT=18080 node scripts/e2e/mobile-smoke.mjs
```

- URL：`http://127.0.0.1:<port>/game.html?mode=single&seat=0&name=Mobile&dbg=1`；视口 375×667@2（竖屏）与 812×375@2（横屏）。
- 失败条件：服务端不可达（exit 2）；场景引用/相机/controls/renderer 缺失；相机距离不在 [11.5, 34.5]；canvas 尺寸为 0；未渲染帧；错误弹窗打开；过滤后控制台错误或未捕获页面异常；截图过小。
- 产物：`MOBILE_OUT_DIR` 默认 `<项目>/test-results/platform-gates/mobile`（`mobile-*.png`、`mobile-result.json`）；不再写仓库根 `screenshots/`。
- 环境变量：`MOBILE_SETTLE_MS`（默认 2500）、`MOBILE_NAV_TIMEOUT_MS`/`MOBILE_READY_TIMEOUT_MS`（60000/90000）、`MOBILE_OUT_DIR`、`PERF_SOFTWARE`、`REQUIRE_CHROME`。
- 仍为 DevTools 设备模拟，**真机未验证**；脚本通过仅表示「模拟视口下无致命错误、渲染与相机默认机位正常」。

## 5. 纯逻辑自测与端到端正/反例自测

```powershell
npm run test:platform-gates            # 无需浏览器/服务端，40 项断言
npm run test:platform-gates:browser    # 真实浏览器 + 自起隔离测试服务端，正/反例端到端
```

- `scripts/gates/platform-gates-selftest.ts`（无浏览器）：PNG 编解码 5 种过滤器/RGB/灰度+Alpha/CRC 损坏/截断/不支持格式；逐像素比较（相同、约 1% 区域改动检出、同文件大小不同像素检出、容差、Alpha、尺寸不一致）；SSIM 单调性与差异图；帧间隔统计与百分位；性能门禁通过/每帧卡顿失败/外部瞬时卡顿不误杀/系统性变慢失败/FPS 阈值/缺基线/更快不失败/相对容差边界/+5ms 兜底/帧数不足/软件渲染/基线不兼容/基线数值非法；浏览器候选与策略。
- `scripts/gates/platform-gates-browser-selftest.ts`：随机空闲端口自起 `NODE_ENV=test` 测试服务端（独立记录目录），依次验证：perf 缺基线 exit 2 且不写基线 → 显式建基线 `baseline-updated` → 正常门禁通过 → `runPerfBench({jankMs:55})` 每帧真实主线程忙等 55ms 后完整 240 帧仍被门禁判失败；visual 缺基线 exit 2 → 显式建 5 场景基线 → 正常 5 场景通过 → `runVisualRegression({injectOverlay:{scenario:'game-seat0'}})` 真实 DOM 覆盖层导致截图失败并产出差异图。产物在 `test-results/platform-gates/selftest/`（含 `selftest-summary.json` 与每例日志）。
- 注入入口只在导出的测试函数参数中（`jankMs` / `injectOverlay`），CLI 不暴露任何放宽/注入/跳过的开关；`PERF_SOFTWARE=1` 也不能通过硬件 GPU 门禁。

## 6. 已验证环境、证据与限制

- 环境：Windows 11 专业版，Node v26.13.1，Microsoft Edge 159.0.4402.55 headless；GPU 实测 `ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002560) Direct3D11 vs_5_0 ps_5_0, D3D11)`；测试服务端 `NODE_ENV=test` 本机回环。
- 实测正例（端到端自测 8/8 通过，用时 129.8s，详见 `test-results/platform-gates/selftest/selftest-summary.json` 与每例日志）：perf 240/240 帧完整采样，基线运行 143.99 FPS（典型 FPS 144.93；均值 6.945ms；P50 6.9 / P90 7.1 / P95 7.1 / P99 7.2 / min 6.6 / max 7.3ms；>33.4ms 慢帧 0；long task 0），正常复跑 144.00 FPS（典型 FPS 144.93；均值 6.945ms；P50 6.9 / P90 7.0 / P95 7.1 / P99 7.2 / min 6.6 / max 7.3ms；慢帧 0；long task 0），全部检查 pass；visual 5 场景超容差差异像素 0/1,024,000，SSIM=1.0、worstBlockSSIM=1.0、MAE=0、maxChannelDelta=0（逐像素一致；虚拟单调时钟固定于 8000ms）；mobile 两视口通过（相机距离 25.65 / 24.18，硬件 GPU，0 控制台错误）。
- 实测反例：
  - perf 缺基线 → exit 2、`verdict=missing-baseline`、`gate.evaluated=false`、基线文件/目录未创建；
  - 注入卡顿（每帧主线程真实忙等 55ms，`runPerfBench({jankMs:55})`）→ 仍完成 240/240 帧，平均 FPS 17.61、典型 FPS 17.99（均值 56.8ms；min 55.2 / P50 55.6 / P90 62.5 / P95 62.6 / P99 76.4 / max 90.3ms）、240/240 帧 >33.4ms（100%，>100ms 严重卡顿 0）、long task 270 个累计 15,211ms（最长 90ms）；四项检查均 fail：`fps-min`（17.61 < 50）、`p95-max`（62.6 > 50ms）、`baseline-fps`（17.99 < 下限 115.94，基线典型 144.93）、`baseline-p90`（62.5 > 上限 12.1ms，基线 P90 7.1ms）；`frames-complete` 与 `hardware-gpu` pass；exit 1；
  - visual 缺基线 → exit 2、`verdict=missing-baseline`、不创建基线目录；注入 200×160 可见 DOM 覆盖层 → `game-seat0` 差异 32,000/1,024,000 像素 = 3.125%，SSIM 0.979762（<0.995），worstBlockSSIM −0.461494，MAE 4.016，maxChannelDelta 241，`pixel-diff-ratio-exceeded` 与 `ssim-below-min` 均触发，exit 1，产出 `visual-injected/diff/game-seat0.diff.png`；其余 lobby/game-seat1..3 仍 pass（差异 0，SSIM 1.0）；
  - 无效 `CHROME_PATH` 严格模式 → exit 1 且 `[fail] 门禁未运行`；显式 `REQUIRE_CHROME=0` → 仅打印 `[skip] 未运行` exit 0（不构成通过）；mobile 服务端不可达 → exit 2。
- 局限：P99/max 与 Long Task 对共享机瞬时外部争用（其它进程 CPU/IO 抢占）敏感，只作诊断不作硬门禁；若外部争用严重到平均 FPS<50 或 P95>50ms 或 P90/典型 FPS 整体回退，门禁仍会真实失败（此时应重跑或排查机器负载）。持续每帧卡顿、系统性渲染变慢均被绝对与相对检查拦截；单次偶发外部停顿不等于产品性能回归，不纳入门禁但保留原值供 verifier 核查。
- 未验证/限制：
  - 未在 Linux/macOS、Node 22/24、GitHub 托管 CI 上实跑（本机仅 Windows + Node 26；脚本用 Node ESM + 原生 TypeScript 类型剥离 + 仅 node 内置模块，CI 仅新增可在任何平台运行的纯逻辑自测）；
  - 未在无硬件 GPU 的机器上实跑真实硬件性能通过路径（无 GPU 时 perf-bench 按设计判定失败；`PERF_SOFTWARE=1` 仅对照且不会通过）；
  - 性能基线是机器/GPU 相关本地产物（默认 `test-results/` 不入库）；托管 CI 不运行 GPU/像素门禁，需自托管硬件 GPU runner 或本地按 §2/§3 执行；
  - 真实桌面浏览器/真机移动端、不同刷新率显示器、长期稳定性未验证；
  - 审查提及的“CI 宣称与实现不一致”中，覆盖率 `continue-on-error` 与覆盖率范围（PERF-04）不在 P0-FIX-03 范围，保留给 P1-PLATFORM。

## 7. 给 P1-DOCS 的 README 更新建议（本工作包未改 README）

`README.md` 原「测试」段（约 226–240 行）需同步为下列口径：

- `test:perf`：不再是「FPS < 50 即失败」这种与实现脱节的空头声明，而是真实门禁：硬件 GPU、收齐固定帧数、平均 FPS ≥ 50 且 P95 ≤ 50ms；相对同机基线典型 FPS（1000/P50）回退 >20% 或 P90 超过 max(+20%, +5ms) 失败（P99/max 仅记录诊断）；**默认必须有基线**，首次用 `npm run test:perf -- <url> <frames> --update-baseline` 显式建立（仅建基线不构成通过）；缺基线 exit 2；阈值见上表环境变量；基线/结果写 `test-results/platform-gates/`。
- `test:visual`：像素级回归（逐像素容差 + 分块 SSIM，阈值见 §3），**默认必须有基线**，首次/更新用 `npm run test:visual -- --update-baseline`（不构成通过）；基线在 `test-results/platform-gates/visual-baseline/`，报告/截图/差异图在 `test-results/platform-gates/visual/`；为消除程序化纹理/显示时间/CSS 动画非确定性，视觉采集仅注入固定随机种子、固定显示时钟、暂停 CSS 动画（不改生产代码），不可用旧 `screenshots/` 目录。
- `test:mobile`：需先启动测试服务端，服务端不可达直接失败（exit 2，不再静默跳过）；默认硬件 GPU；仍是 375×667 / 812×375 设备模拟，真机未验证；产物在 `test-results/platform-gates/mobile/`。
- 新增命令：`npm run test:platform-gates`（纯逻辑自测，无需浏览器，已接入托管 CI）与 `npm run test:platform-gates:browser`（真实浏览器正/反例端到端自测，需硬件 GPU 与已安装 Edge/Chrome，自起隔离测试服务端）。
- 删除/替换原文：「`perf-bench.ts`、`visual-regression.ts`、`mobile-smoke.mjs` 走 Puppeteer，本地跑之前需先 `npx puppeteer browsers install chrome`…找不到 Chrome 时这些脚本会打印明确的跳过原因并以 0 退出；CI 里设 `REQUIRE_CHROME=1` 则视为失败」→ 改为：「优先使用系统已安装的 Chrome 或 Edge（也可设 `CHROME_PATH` 或安装 Puppeteer 缓存 Chrome）；三个门禁脚本默认严格，找不到可用浏览器 exit 1 且不计通过；只有显式 `REQUIRE_CHROME=0` 或 `ALLOW_MISSING_BROWSER=1` 才本地跳过（exit 0，打印未运行，不构成通过）。托管 ubuntu CI 仅运行无浏览器的 `test:platform-gates`，真实 GPU 性能/像素视觉门禁需在硬件 GPU 机器或自托管 runner 上运行。」
- 环境变量表可补充：`PERF_BASELINE`、`PERF_OUT_DIR`、`PERF_SOFTWARE`、`VISUAL_BASELINE_DIR`、`VISUAL_OUT_DIR`、`MOBILE_OUT_DIR` 等。

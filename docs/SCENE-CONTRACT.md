# 场景重构 · 实现说明与踩坑记录（SCENE-CONTRACT）

> 本文档记录「大幅优化建模精度和质感 + 重构场景环境建模」的实现状态、关键设计决策与历史踩坑，并作为场景实现的交接说明。
> **第二轮体验优化（2026-12-20 晚；当前工作区）**：相机、盆景/大盆栽盆土、弃牌堆叠和 HUD/结算表现按用户第二轮反馈更新，独立验证员 fix-verifier 复验 A–H **8/8 成立**，详见 [第二轮独立验证报告](fix-2026-12-20-round2/verification-report.md)。第一轮 38/38 修复保留未回退；以下第一轮口径中被第二轮取代的数值以 §3.8/§3.14 与本条为准。
>
> **第一轮口径更新（2026-12-20，P1-DOCS；最终状态补丁 task-22）**：已按已验收事实对齐 UI-17 与 MOD-04 并把 PERF-06 更新为已实现并独立验收。当前验收状态以 [独立验证报告](../fix-2026-12-20-round1/verification-report.md) **verifier v2.1 §23** 为准：**PERF-06 round2 独立复验成立、原缺陷 38/38 达成**（10 次有效新进程冷启动全部 `loaderHidden < 2s`，中位 1892.5ms）；MOD-01/02/03/05/06 与 Phase 0 成立；**MO-02 部分达标**（对局 main/shadow delta 达标，材质 groups ≤120 未达）；**PERF-08 空闲按需渲染/降帧与 NEW-004 专门竞态回归 3/3 已实现并独立验收**；第一轮最终冻结快照/末轮全量回归/终稿已由 verifier v3.0 确认（详见第一轮报告）。

## 1. 当前文件结构

```
public/src/
├── scene.ts                Three.js 场景门面（re-export 各环境/初始化入口）
├── tile-factory.ts         牌网格/材质：renderGeo 3 组、backGeo 2 组；34 种牌面独立贴图
├── tex.ts                  TexApi 门面（合并 public/src/tex/* 导出）
├── tex/                    程序化纹理：common / tile / wood / fabric / ceramic / metal / art / misc + 类型
├── wall-ops.ts             牌墙构建/拆除/重置（含 wallMesh 挂回 wallGroup 的守卫）
├── core/                    纯逻辑模块：audio / claim-text / events / geo / net-guard / perf / physics / timing / visible-stats / wall-positions
│   └── wall-positions.ts    牌墙坐标与记录布局
├── ui/                      UI 表现模块：claim-buttons / feedback-ui
└── scene/
    ├── geom.ts             建模工具箱（挤出线脚 / 车削 / 管道 / 起鼓板 / 格栅 / 实例化兼容工具）
    ├── init.ts             场景装配：renderer/相机/灯光/环境/后期；initScene + warmupScene（PERF-06）；resize 单注册与清理
    ├── warmup-compile.ts   PERF-06 线性口径并行预编译队列（beginLinearCompile / takePendingCompiles）
    ├── render-clock.ts     PERF-08 按需渲染请求位（requestRender / consumeRenderRequest / decideRender）
    ├── lights.ts           三段式布光 + 阴影灯配置
    ├── shadow.ts           阴影按需更新唯一触发点 setShadowDirty()
    ├── overhead.ts         俯视硬隐藏注册表（只切 visible）
    ├── table.ts            牌桌（截面扫掠线脚 + 车削腿 + 黄铜包角 + 单张绒布 + 骰盘）
    ├── dice.ts / marks.ts  骰子与桌面方位标记
    ├── wall-view.ts        牌墙可视化几何/材质与构建
    ├── river-guides.ts     四方河界黄铜细线（仅图样，不改碰撞/位置）
    ├── shared.ts           场景共享小工具
    ├── environment.ts      环境纯编排层（不含几何定义）；占位/PMREM 环境贴图释放
    ├── dispose-scene.ts    场景级资源释放编排（resize/后期管线/环境贴图/材质库/场景树/牌工厂 + Tex 缓存）
    └── env/
        ├── layout.ts       全部尺寸/机位/道具锚点（唯一数值源）
        ├── materials.ts    场景 PBR 材质总库（DETAIL=!IS_MOBILE 控制法线/粗糙度细节）
        ├── room.ts         地板/地毯/四面墙/墙裙（深色枨条分格，无起鼓板心）/格栅窗/角柱/顶棚梁架
        ├── props.ts        屏风/茶席/圆凳/盆景几/矮柜/香几/行灯/宫灯/四角宫灯
        ├── lantern.ts      16 段灯体 / 12 骨旋转对称宫灯几何（吊灯与四角宫灯共用）
        ├── plants.ts       程序化植物（锥度管道枝干 + alphaTest 叶卡）
        ├── wall-art.ts     墙面字画（横卷；立轴已取消）
        └── fx.ts           体积窗光棱台 / 光池 / 限预算轻量后期
```

> `public/assets/tiles-atlas.webp` 是运行时牌面图集；`scripts/bake/bake-tile-atlas.py`、`scripts/assets/tiles-source/`（34 张派生母版）与 `scripts/bake/bake-manifest.json` 构成可复现烘焙链路（见 §4.4）。

## 2. 建模手法对照（当前实现）

| 部位        | 早期做法                  | 当前做法                                                                                                                                                                                     |
| ----------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 桌框        | 3 层 RoundedBox 叠        | 截面轮廓扫掠（`mitredRing`），5 层线脚 + 45° 斜接角                                                                                                                                          |
| 桌腿        | 稀疏车削轮廓              | 加密车削（分段映射拉长到 720 mm 桌高）+ 腿肩托 + 线脚铜箍 + 倒角足垫                                                                                                                         |
| 牙板        | 矩形 Box                  | 带曲线下沿的挤出件 + 卷草角撑                                                                                                                                                                |
| 墙裙        | Box 贴片 / 后改为起鼓池板 | **900 mm 深色枨条分格，无起鼓池板、无浅色板心**（枨条之间直接露出与上半墙同色的墙面）                                                                                                        |
| 踢脚/顶角线 | Box 条                    | 多层截面挤出线脚（踢脚 100 mm / 腰线 45 mm / 顶角线 150 mm）                                                                                                                                 |
| 格栅窗      | 平面 + Box 棂条           | 真实进深窗洞 + 窗套 + `latticeGeometry` 格栅 + 窗台板；移动端降密度/跳过套方窗棂                                                                                                             |
| 顶棚        | 单层平面 + Box 梁         | **4 根挤出主梁 + 4×4 浅井口（5+5 道格条，格 945 mm）+ 单道檐口**（无椽头/无满屏细格；移动端跳过格条）                                                                                        |
| 宫灯        | 6 段六角 + 6 骨           | 16 段车削 + 12 根等角细骨 + 圆铜盖（吊灯与四角宫灯共用参数化几何）                                                                                                                           |
| 桌面        | 4 块 Box 拼色 + 接缝      | 单张 22×22 带孔绒布（中挖 3.4×3.4 骰盘孔）+ 单一绿色材质 + 细黄铜口沿；玻璃盖已移除                                                                                                          |
| 窗光        | 单张平面条带              | 窗洞四角 → 地面光池四角的体积棱台（8 顶点/4 侧面）+ 自定义宽度/长度软边 shader                                                                                                               |
| 角柱        | 裸长方体                  | 挤出带线脚柱身 + 柱础 + 柱头（实装于 `FLOOR_Y` 至顶棚）                                                                                                                                      |
| 家具        | Box 堆叠                  | 冰盘沿桌面 + 束腰 + 三弯腿（tube）+ 环形枨（`ringBand`），尺寸按 `PROP_SCALE=8.3` 真实化                                                                                                     |
| 植物        | 球体当叶子                | 锥度管道枝干 + alphaTest 叶片卡片 instanced                                                                                                                                                  |
| 字画        | 平面贴图                  | 车削轴杆/轴头 + 装裱绫边 + 分层离墙防 z-fight（横卷 1300×570 mm @1580 mm）                                                                                                                   |
| 牌面        | 单张整图 CanvasTexture    | **34 张派生母版 → 2304×1536 WebP 图集；运行时每格 256×384 独立 CanvasTexture（mipmap + 各向异性，按需上传）** + `MeshPhysicalMaterial` clearcoat 釉光；旧“整张 2304×1536 每局重复上传”已废弃 |
| 牌体/牌墙   | 逐牌/逐墙独立 draw call   | 牌体 `renderGeo` 3 组 / `backGeo` 2 组；牌墙 2 材质组；阴影按需更新                                                                                                                          |
| 灯光        | 全向均匀高环境光          | 三段式（暖主光/冷天光/轮廓光）+ 2 张按需阴影贴图（2048 + 1024）+ 光池/光柱静态呼吸                                                                                                           |
| 后期        | 无                        | `EffectComposer`（RenderPass + 调色/暗角/静态颗粒 Grade + OutputPass）；内部 RT 像素比封顶 1.0，MSAA 采样随设备 2×/4×                                                                        |

## 3. 关键踩坑记录（改这些地方前必读）

### 3.1 `merged()` 必须烘矩阵（历史）

`mergeGeometries` 只拼接顶点缓冲，不看 Object3D 的 position/rotation/scale。早期 `merged()` 直接取 `m.geometry`，导致 4 条绒布、压边条、牙板、罗锅枨、骰盘壁全部塌到原点叠成一坨。修复：合并前 `m.updateMatrix()` + `g.applyMatrix4(m.matrix)`。新增合并件仍须遵守。

### 3.2 Canvas 2D 必须 `willReadFrequently`

凡对整幅 canvas 做 `getImageData`/`putImageData` 的函数（`_grain`、`_speckle`、`_normalFromCanvas`、`makeInkPainting` 等），context 必须带 `{ willReadFrequently: true }`。否则浏览器把 backing store 放 GPU，每次 readback 触发 GPU→CPU 同步（历史测量：1024×512 `_grain` 单次 ~2ms → ~1750ms；曾导致 `buildTable` 40ms → 4.2s、首屏白屏 11s）。

### 3.3 贴图已带色时，`material.color` 必须接近白

three 的 `finalColor = map.rgb × material.color`。贴图已烘入木色/灰泥色，再乘中深 tint 会压暗 40%~60%。规则：有 map 的材质 color 用暖白（`#f0e0cc` ~ `#ffffff`），颜色交给贴图。`room.ts` 墙裙/枨条/墙面木料均遵循；无板心后仍不得改回深 tint。

### 3.4 半球光不是“补光”，是“上下分层”

`HemisphereLight` 对朝上的面给天光色、朝侧的面给混合。房间 3780 mm 见方，墙在 54 单位外，主光照不到最外圈；把 hemi 调高只会让地板过曝、墙面依旧暗。正确配比是 amb 高（均匀抬墙）+ hemi 低；当前布光见 `lights.ts`/`layout.ts`。

### 3.5–3.6 已移除的加色体积光锥与骰盘玻璃盖（历史 + 当前）

- 加色体积光锥会在窗格上产生发白交叉条纹、牌墙发糊，已移除；当前窗光采用物理正确的体积棱台 + 自定义 shader。
- 骰盘玻璃盖已移除：透明排序问题取消，骰子/骰盘直接可见；`M.glass`、`M.lightShaft`、`makeLightShaft` 等迭代遗留死材质/死生成器已清理（MOD-06 复核 `public/src` 关键字 0 命中）。

### 3.7 俯视硬隐藏（`public/src/scene/overhead.ts`）

天花板横梁/井口/吊灯/牌桌本身不参与透明淡出，使用 `registerOverheadGroup` 硬隐藏并整组切换 `visible`；阈值来自相机 `position.y > CEIL_Y − 0.25`（≈63.58，`overhead.ts` 常量）且极角贴近顶视（旧经验值，布局改动须与 `layout.ts` 同步核对）。四角宫灯与墙面字画**不**在隐藏子树内；点光源计数保持恒定。旧文档写的 `scene/env/overhead.ts` 路径已过时，实际文件为 `scene/overhead.ts`。

### 3.8 2026-10 场景与 UI 重构要点（场景部分仍有效；UI 已按后续修复更新）

- **相机取景（第六轮更新，当前口径；详见 `layout.ts` CAMERA 注释）**：桌面 `minDist 9.5 / maxDist 30 / minPolar 0.08π / maxPolar 0.37π(66.6°)`，默认 `dist 21.5 / polarDeg 39 / fov 45 / targetY -3.0` → 相机 `[0,16.709,13.530]`、等效极角 34.47°、到目标 23.91；竖屏 <768 档 `fov 74 / dist 30.5 / polarDeg 53 / maxDistance 38 / targetY 5.2`（等效 61.63°）；横屏矮窗档 `fov 60 / dist 24 / polarDeg 47 / maxDistance 40 / targetY -3.5`（等效 41.46°）。`dist` 是距世界原点（`setCam` 生成 `pos=(dist·sinPolar·cosAzi, dist·cosPolar, dist·sinPolar·sinAzi)`），不是距 `target`。`layout.ts` 为唯一数值源；`init.ts`/`refreshViewportCamera` 仅在档位切换时重置；桌面手牌顶 88.55vh → `--action-band-bottom: calc(11.45vh + 8px)`（令台底距手牌上沿 ≈8px）。历史：第二轮 `dist21.5/polar44/maxDist44`，第五轮 `polar41/maxPolar 0.37π`（初版 dist20/polar50 等效 44.02°）；当前 `maxDist` 已收紧为 30，以 `layout.ts` 为准。
- **天花**：4 根主梁（z=±40.5/±13.5）+ **4×4 井口**（cell=27，5+5 道格条）+ 单道檐口；无椽头、无满屏细格；俯视硬隐藏。
- **绒布**：单张 22×22 `ExtrudeGeometry` 中挖 3.4×3.4 骰盘孔，单一 `M.felt`（暖白 tint、方形 7×7 UV）；骰盘内衬/盘壁/盘底复用同一绿色材质（`M.trayFelt` 为 clone + 微自发光），无拼色/接缝压条/回纹压边，仅保留细黄铜口沿；玻璃盖移除。
- **宫灯**：`env/lantern.ts` 的 `lanternParts({R,H})` 生成 16 段灯体 + 12 根等角竖骨 + 圆铜盖/流苏；吊灯与四角宫灯仅 R/H/吊绳参数不同。吊灯光晕 = `PENDANT.radius × 3.2`，视觉体 `castShadow=false`。
- **窗光**：`fx.ts` 用 8 顶点体积棱台（窗洞四角 → 地面光池四角）+ 自定义 shader；光池 900×650 mm、inward 700 mm，光池平面高于地毯顶面。
- **UI（当前口径以 README 为准）**：桌面三栏+行动坞；窄屏底部三 Tab 上拉面板（开合为临时状态，仅桌面左右面板折叠状态持久化 `mj_ui_left/mj_ui_right`）；具体窄屏隐藏项、日志可视条数、静音位置、记牌器显示等见 README；不再写“全部常驻/始终可见/8 条日志”。

### 3.9 2026-10 比例重规划（房间与全部元素按真实尺度重排）

根因：早期房间仅 56×56×18 单位（1960×1960×630 mm）而牌是真实尺寸（1 世界单位 = 35 mm），家具/窗/字画/桌高被缩小 3~8 倍。做法：按牌反推真实尺寸重排，`env/layout.ts` 头注为唯一口径：

| 项                    | 旧值                            | 当前（真实尺寸 / 世界单位）                                       |
| --------------------- | ------------------------------- | ----------------------------------------------------------------- |
| 房间                  | 56×56×18                        | **3780×3780×2940 mm**（`ROOM_HALF 54 / WALL_H 84`）               |
| 地板高度              | −3.85（桌高 150 mm）            | **−20.17（桌高 720 mm）**                                         |
| 墙裙/踢脚/腰线/顶角线 | 3.8 / 0.5 / 0.2 / 0.6           | **900 / 100 / 45 / 150 mm**（墙裙仅深色枨条分格，无板心）         |
| 格栅窗                | 2/面 ±13，7.0×4.6，窗台 4.1     | **2/面 ±1296 mm，850×1300 mm，窗台 900 mm，墙厚 160 mm**          |
| 字画                  | 横卷 + 两侧立轴                 | **横卷 1300×570 mm @1580 mm；立轴取消**                           |
| 梁 / 井口             | 0.7×0.8 / cell 7                | **150×250 mm / 井口 945 mm（4×4）**                               |
| 角柱                  | 半宽 0.88                       | **270 mm 见方，三段收分 + 箍**                                    |
| 吊灯                  | R 0.95 / H 1.5                  | **R 240 / H 460 mm，灯底 1960 mm**                                |
| 四角宫灯              | 贴墙 4 盏                       | **四角 4 盏，吊在主梁交叉点下（灯心 2560 mm，直径 220 mm）**      |
| 圆凳                  | 直径 4.4                        | **直径 340 mm，坐高 450 mm，环 r=595 mm**                         |
| 地毯 / 地板拼板       | 26×21 / 1.35×7.2                | **2800×2600 mm 厚 17.5 mm / 120×1200 mm**                           |
| 家具                  | 局部单位                        | 全部 × `PROP_SCALE`(8.3)                                          |
| 相机                  | dist 20 / polar 50 / targetY −3 | 第二轮：桌面 dist 21.5 / polar 44 / targetY −3（当前范围 `minDist 9.5 / maxDist 30`，见 §3.8）；竖屏/矮横屏档见 §3.8/§3.14 |
| 雾 / 阴影框           | 32–80 / ±24                     | **74–200 / ±70**（`layout.ts` 为准）                              |

改尺寸时必须同步的约束：

1. `ROOM_HALF`(54) 与相机 `maxDistance`(30) 留 ≥6 单位余量；`CEIL_Y` 高于相机最高点（`environment.ts` 自检）。
2. `FLOOR_Y` = 绒面 0.4 − 桌高 720 mm；桌腿在 `table.ts` 用 `legY()` 分段映射拉长。
3. 家具几何 UV 在 `Batch.add` 里乘 `1/PROP_SCALE`，否则木纹被拉粗 8 倍。
4. 窗光光池 `POOL_Y` 高于地毯顶面（17.5 mm）。
5. 所有落地件接触阴影区分“地板面 / 地毯面”两种高度。

### 3.10 2026-10 第二轮：圆凳 UV / 边界闪烁 / 拉远视角

1. **圆凳木纹错缝**：车削 UV 是角度参数，`Batch.uvK=1/SXZ` 把整圈压成 0.18 张图导致接缝与横向拉伸；新增 `wrapLatheU / latheHeightV / planarUV`（U 绕整圈整数张贴图，V 按世界高度，密度 12 单位/张）；坐垫改顶视平面 UV。
2. **高对比边界闪烁**：不是 z-fighting；后期 `EffectComposer` 自建 RT 未开 MSAA 使 antialias 失效。历史修复为显式 `samples:4`、颗粒 0.016→0.009；**最终 MOD-03 预算治理**：内部 RT 像素比封顶 1.0、采样按设备上限与 DPR（≥1.5 用 2×，否则 4×），1400×900 DPR2 由 2100×1350 s4 降为 1400×900 s2（像素 −55.56%，RT 估算约 22.2% 预算）。
3. **视角拉远**：`maxDist 22→44`，移动端 27.5→38，矮横屏 24→40；`environment.ts` 自检“水平余量 ≥6 / 相机最高点低于顶棚”。

### 3.11 2026-10 第三轮：闪烁根治 / 四角宫灯 / 折叠按钮

1. **窗光“一直在闪”根因是时间基准写错**：`main.ts` 传绝对秒 `elapsed` 给 `updateFx(elapsed)`，后者必须直接吃绝对时间（不得再内部累加 `dt`，否则相位按 t² 增长变高频频闪）；幅度压到 ±0.006~0.008。
2. **胶片颗粒改静态**（Grade shader 去掉 `uTime`，`uGrain=0.009`），避免暗部“电视雪花”。
3. **氛围灯缓移幅度归零**（`LIGHTS.swayFill/swayRim=0`），避免点光在白牌/漆面拖移动高光；通道保留。
4. **四角宫灯重新定位**：吊在主梁交叉点下（灯心 2560 mm、直径 220 mm），吊绳藏进梁里。
5. **折叠按钮命中区**：`.panel-toggle` 铺满表头 + JS 表头兜底 click；展开用 `clip-path` 的 `panelUnroll`（260 ms）。这些 UI 细节仍以当前 CSS/UI 实现与 README 为准。

### 3.12 2026-10 第四轮：角柱悬空 / 池板移除 / 桌面高光条纹

1. **角柱悬空**：`buildColumns()` 柱段 `y0` 需加 `FLOOR_Y`（`geo.translate(cx, FLOOR_Y + y0 + h/2, cz)`），包围盒 y=-20.2→63.8。
2. **墙裙起鼓池板整个移除（用户要求，现行实现）**：`buildWall` 不再生成池板，枨条之间直接露出墙面；删除 `M.panelCloth`、`makePanelCloth()` 与 `raisedPanel` 的使用；仅保留深色枨条分格（竖枨移动端分格减半）。
3. **桌面贴图共面**：两个正交挤出体顶面共面导致视角转动时木纹跳变；第二个挤出体下移 0.03 单位（≈1 mm）。
4. **桌面白条**：`normalScale` 归零消除家具高光条纹；`furnitureWood/tableWood` repeat 与 envMapIntensity 同步调整（见 `table.ts`/`materials.ts`）。
5. **纹理各向异性**：早期 `tex/common.ts` 三处 8→16；MOD-02 后牌面改用每格独立 256×384 CanvasTexture，显式 mipmap、`anisotropy=min(16,maxAnisotropy)`（SwiftShader 驱动上限 8、硬件 16），`minFilter=LINEAR_MIPMAP_LINEAR`、`wrap=CLAMP_TO_EDGE`。

### 3.13 2026-12 R-FIX-01 已落地事实（MOD-01/02/03/05/06；MO-02 部分）

- **牌墙 2 材质组（MOD-01）**：`wall-ops` 将牌墙按材质分 2 组（实测 initial wall groups 816→2、play 498→2）；阴影仍按需触发；`wallMesh` 复用/重置时挂回 `wallGroup` 的守卫（`wall-ops.ts` buildWallMesh 末尾与 PREBUILD 分支）已补；NEW-004 属基线既有竞态，专门竞态回归 `test/fix-render-new004.test.ts`（3/3：reset 动画中延迟取牌脱挂可复现、prebuild 与同步回退路径均重新挂回、连续取牌仍挂载）已补并经 verifier v1.3 §21 独立验收成立。
- **牌体材质分组**：`tile-factory` `renderGeo` 3 组（4 侧面 / +Z 正面 / −Z 牌背）、`backGeo` 2 组；**未做**牌面/牌体单材质或 InstancedMesh（MO-02 `groups ≤120` 未达，见 §4）。
- **牌面 mipmap + 各向异性 + 独立贴图（MOD-02/MOD-05）**：运行时 34 种牌面各一张 256×384 CanvasTexture，按实际出现牌面懒创建/上传；不再上传 2304×1536 整图（before 整图 texStorage2D + 2×texSubImage2D）。
- **后期 RT 预算（MOD-03）**：`fx.ts` `MAX_PIPELINE_PIXEL_RATIO=1.0`，`samples=min(rendererRatio>=1.5?2:4, maxSamples)`；`resizeRenderPipeline` 同步 composer。
- **图集可复现（MOD-05）与死资产清理（MOD-06）**：见 §4.4 与 §3.6。
- **空闲按需渲染/降帧（PERF-08，已实现并独立验收）**：`scene/render-clock.ts` + `main.ts` 门控只在活跃/输入窗/强制请求时每 rAF `renderer.render`，空闲约 20fps 保留慢速氛围；HW 实测空闲等待页 renders 433→54（−87.5%）、单机 play 433→54、calls 与 render 耗时大降；rAF 节拍保持。详见 §4.3。
- **PERF-06 首帧加载（已实现并独立验收）**：见 §4.2；HDR target 预编译、提前线性批次/占位环境对齐 PMREM 与 fog、PMREM128、内部临时 diagnostics 恢复、antialias 取舍与余量限制见该节。
- **仍未解决/未验证**：MO-02 groups 目标（139 > 120）；真机/低端 GPU/移动端实测；MOD-02 拖影 A/B 量化；MOD-03 GPU 显存分析器；PMREM128 vs 256 的专门 A/B（见 §4.2 限制与 §4.3 剩余项）。
- **移动端贴图降级未实现（MOD-04 口径）**：`IS_MOBILE` 时 `DETAIL=false` 仅关闭法线/粗糙度贴图，色彩贴图仍按桌面分辨率生成（`materials.ts` 注释已修正）；不得再宣称“移动端降低贴图分辨率”。移动端分支仅设备模拟，未做真机/低端 GPU 验证。

### 3.14 第二轮体验优化（2026-12-20 晚，当前口径）

- **相机**：见 §3.8 的当前口径。桌面 `CAMERA.dist 20→21.5`、`polarDeg 50→44→39`；竖屏 `27.5→30.5`、`polarDegMobile 53`；矮横屏 `22→24`、`polarDegShort 47`。独立验证：四座位（南/西/北/东）相机方位正确；1280×800、1440×900、1920×1080、1024×768、844×390 下 14 张手牌 NDC `outCorners=0`；范围/极角约束未改。
- **盆景/盆栽盆土**：根因是盆口车削封盖（盆景／大盆栽 `latheGeo` profile 末段补轴心），土面 CircleGeometry 被 celadon 盖住。`env/props.ts` 盆景内壁下挖至 `y=.24`、土面 `r=.34` 置于 `y=.29`、树基点同步到 `standY+.29`；`env/plants.ts` 大盆栽内壁到 `potH−.16`、土面 `y=.52`。`M.soil` 色 `#241a12`；独立同机位盆内亮度均值 53（基线 184.6），盆沿仍青瓷。
- **弃牌堆叠**：`constants.ts` 导出 `DISCARD_LAYOUT`：4 行 `[6,9,12,15]` 张对角扇区，行心 `3.055/4.27/5.485/6.70`，列距 `.81`、行距 `1.215`，容量 42 张/家；内沿 2.505、外沿 **7.25**，牌墙内沿 **7.35**（余 .10）；超过 42 张在末行中央格 9 个循环微偏移叠放，不向外越界。四家/对墙 footprint（真实墙面深 .5）逐张相交测试 `wallHits=0`：24/30/40/42 张无重叠，52 张走叠放兜底仍不压墙、不出桌。方位字由 r2.5/1.0 缩至 r2.2025/.6；庄标由 r3.35/.7 缩至 r2.2/.42 并切向偏 .62，二者位于骰盘铜围与弃牌内沿之间，不再被第 0 行弃牌压住。
- **HUD/结算联动**：战况记录贴底（详见 README 界面结构）；碰/杠/胡牌/点炮表现层在 `feedback-ui.ts`+`theme/feedback.css`，场景侧不变更规则/协议，回放/重连不依赖装饰层。
- **验证**：见 [第二轮独立验证报告](fix-2026-12-20-round2/verification-report.md)，A–H 8/8 成立；`npm test` 432/432、build 104 modules、HUD 浏览器 96/96、`test:mobile` 两视口；`test:platform-gates:browser` 未跑（其旧视觉/性能基线对应第一轮画面）。

## 4. 性能、资源与验证数据（以已验收事实为准）

### 4.1 结构指标（1400×900 DPR1 主口径；SwiftShader 与硬件 GPU 补充）

数据来源：`docs/fix-2026-12-20-round1/verification-report.md` §16（v0.8 R-FIX-01 独立复验，2026-12-20 02:40–02:46）与 [证据目录](../fix-2026-12-20-round1/evidence/render/README.md)。以下为 `renderer.info`/GL 分配等结构计数，不等于真机帧率或显存实测。

| 指标（1400×900 DPR1，除注明外）   | 改造前                                            | 当前（独立复验样本）                                                                                        | 说明 / 验收                                            |
| --------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 初始主 pass calls                 | 910                                               | **96**                                                                                                      | 独立重测 initial = main 96 / withShadow 184 / delta 88 |
| 初始 triangles                    | 211,814                                           | 211,814                                                                                                     | 几何总量未变                                           |
| 着色器 programs                   | 初始 52 / 对局 52                                 | 初始 52 / 对局 52（verifier 对局样本 52）                                                                   | 同口径，未做程序合并优化                               |
| 初始材质 groups（合计）           | 830                                               | **16**                                                                                                      | 初始主 pass                                            |
| 初始 wall groups                  | 816                                               | **2**                                                                                                       | MOD-01                                                 |
| 对局主 pass calls                 | 911                                               | **217–221（verifier 独立 220）**                                                                            | 目标 ≤250 达标                                         |
| 对局强制阴影重算 withShadow calls | 2,627                                             | 545–554（独立 554）                                                                                         | 与阴影开关/场景状态有关                                |
| 对局阴影 delta calls              | +1,716                                            | **+328–334（独立 334）**                                                                                    | 目标 ≤350 达标                                         |
| 对局材质 groups                   | 830                                               | **136–139（独立 139）**                                                                                     | **目标 ≤120 未达（MO-02 部分达标）**                   |
| 对局 wall groups                  | 498                                               | **2**                                                                                                       | MOD-01                                                 |
| 对局 triangles                    | 211,816                                           | 211,816                                                                                                     | 同口径                                                 |
| DPR2 后处理内部 RT                | 2100×1350，MSAA 4×                                | **1400×900，MSAA 2×**（画布仍 2800×1800、rendererPixelRatio 2）                                             | 像素 −55.56%；DPR1 仍 1400×900 s4；无 GPU 显存分析器   |
| 纹理上传                          | 整张 2304×1536 一次 + 2 次 subimage；整图重复上传 | 每格 256×384 × 实际出现牌面（对局样本 15 张，全 34 张可懒创建）                                             | 无 2304×1536 上传                                      |
| 牌面 mipmap/各向异性              | 无 mip（至少 1 张 noMip），anisotropy 参数未生效  | 对局样本 15 张全 mips=true、noMip 0；硬件 aniso 16，SW 上限 8                                               | MOD-02 机制成立；未做拖影/抖动 A/B 量化                |
| GPU 纹理估算（RGBA8+mip 公式/GL） | 初始 43.58 MiB；对局基线 57.08 MiB                | 初始 43.58 MiB；对局实测 49.08–50.58 MiB（仅实际出现 11–13 种牌面创建/上传）；34 张全上界 60.58 MiB（推算） | 非 GPU 显存分析器实测；全 34 种同屏峰值未采集          |

> **未验证/限制**：上述为无头浏览器结构统计；未做真机、移动端、低端独立 GPU 或 60Hz 显示器的 FPS/帧时间结论；未做长时间浸泡；DPR2 软化未主观打分；全 34 张同屏纹理峰值未直接采集（60.58 MiB 为上界推算）。

### 4.2 首次加载与首帧（PERF-06 round2，已实现并独立验收；v2.1 §23 成立）

- **机制（verifier v2.1 §23 核对源码）**：① `renderPipelineCompileTarget()` 返回 composer 的真实 HDR RT；`warmupScene` 在其绑定下 `compileAsync`（非空 target → `LinearSRGB + NoToneMapping`，与非空 composer RenderPass 的 program cacheKey 一致），异常安全 `finally` 恢复原 target；② 新增 `scene/warmup-compile.ts`：`beginLinearCompile` 用 1×1 HalfFloat 临时 target 仅做参数派生（立即恢复并 `dispose`），桌/牌墙/灯光后提前并行编译主体材质，`takePendingCompiles` 由 warmup 统一 await，与真实 PMREM/环境几何构建重叠；③ 提前挂占位环境贴图（`CubeUVReflectionMapping`、`image.height=PMREM_SIZE*4=512`）并提前设置相同 `Fog`，使提前批次 cacheKey 与真实 PMREM 替换后一致；④ 环境拆 `setupPlaceholderEnvironmentForWarmup` / `setupEnvironmentAtmosphere` / `buildEnvironmentGeometry`，保留 `buildEnvironment()`；PMREM 256→128 面；⑤ 仅内部 PMREM 生成与 warmup 首帧 `render` 期间临时 `renderer.debug.checkShaderErrors=false`，两处均 `finally` 恢复；桌面 `antialias:false`（MSAA 由 composer HDR RT：DPR<1.5 4×、≥1.5 2× 提供）；⑥ `initScene({precompile:false})` / `warmupScene` / `_warmupDone` / main PERF-08 门控与 4 个 DBG 钩子/默认同步预编译兼容路径保留。
- **独立冷启动数据（verifier v2.1 §23.2，2026-12-20 04:17–04:23 +08:00；1280×720，RTX 5090 headless Edge，全新 Puppeteer 进程/临时 profile，production dist）**：3 个新服务端批次共 **10 次有效**（另 1 次同服务端第 5 次复用 seat0 被 SEAT_FULL 的 harness 异常 4887.9ms 已归因排除）——**10/10 loaderHidden < 2000ms**；loaderHidden 中位 **1892.5ms [1861.5..1993.9]**、loopRendering 中位 **1873.4ms [1833.2..1976.6]**、FCP 中位 **598ms [576..640]**、DCL 68.8ms、load 71.5ms、initScene 1154.1ms、compile+预热 622.3ms、longTask 2 次/合计中位 1299ms [1112..1320]；10/10 无 pageError/错误弹窗。实现者 a16 三次：loaderHidden 1887.6[1862..1892.5]ms、loop 1858.8[1840..1871.4]ms、FCP 592[576..596]ms，落在独立区间内。
- **修复前后对照（verifier v1.0 独立 3 次 vs v2.1 有效 10 次）**：loaderHidden 8958ms → **1892.5ms**；loopRendering 8935ms → **1873.4ms**；compile+预热 7029ms → **622.3ms**；initScene 1531ms → 1154.1ms；FCP 816ms → 598ms；DCL 97ms → 68.8ms；longTask 3 次/7919ms → **2 次/1299ms**。根因是旧 warmup 在默认帧缓冲（srgb+ACES）编译而首帧 composer RenderPass 走 HDR RT（LinearSRGB+NoToneMapping），首帧重新链接 ~25 个 PBR 程序并同步等待 `getProgramInfoLog/LINK_STATUS`（GL 计时 3.72–3.91s）。
- **风险/限制（不阻断验收，verifier v2.1 §23.5）**：**余量仅约 6.1ms**（最慢有效样本 1993.9ms），中位 1892.5ms，后续任何新增启动工作都可能破 2s，建议把 >1900ms 作为预警；**PMREM 128 vs 256 无专门 A/B 截图/像素对照**（visual gate 为当前代码自建基线，自洽通过不等于与 256 视觉等价；环境光强 0.55，影响限于金属/光滑面高光细节，verifier 判定本轮可接受无需回退，后续建议 A/B 或配置开关，若肉眼发现反光变糊优先回退 256 并复测余量）；**`antialias:false` 依赖 composer MSAA**，若 `setupRenderPipeline` 构造失败走直出回退，桌面失去 canvas MSAA（罕见异常路径，后续可提示/重初始化或保留显式降级开关）；占位/真实环境 cacheKey 与程序数无独立重计数（由性能/日志佐证，静态步骤与注释一致）；`finally` 恢复已核对；仅本机 RTX5090 headless Edge 达标，**无真机/移动端/低端 GPU/持久 profile/长时浸泡**。

### 4.3 空闲按需渲染/降帧（PERF-08，已实现并独立验收）与剩余未完成项

**机制（verifier v1.3 §21 核对）**：`public/src/main.ts` 仅把 `renderer.render` 收成“活跃全速 / 空闲约 20fps / 强制请求”：动画、编排任务、牌桌重置动画、骰子、dirty bodies、阴影重算、controls 阻尼、最近 450ms 有 pointer/wheel/keyboard/touch 输入或 `requestRender()` 强制位时每 rAF 全速渲染；空闲时 `IDLE_RENDER_INTERVAL_MS=50`（约 20fps）保留窗光/灯光呼吸等慢速氛围并给异步变化 ≤50ms 兜底。rAF 主循环节拍与调度逻辑不变（每帧仍执行 frameBegin/drainScheduledTasks/animations/dirtyBodies/shadowDirty/updateFx/controls/frameEnd）；resize、visibility 恢复、发牌/出牌/选牌高亮/相机拖拽/`resetBoard` 等经 `scene/render-clock.ts` 的 `requestRender/consumeRenderRequest/decideRender` 恢复全速。`?dbg=1` 新增只读 `window.__renderStats()`（frames/renders/activeRenders/idleRenders/forcedRenders/skipped/lastReason）。

**硬件 GPU 实测（verifier v1.3 §21 / evidence/render/p1-perf08；Edge headless ANGLE NVIDIA RTX 5090 D3D11，1400×900 DPR1，同构建 before=无条件每 rAF render / after=门控）**：

| 指标（3s 窗口，除注明外）               |                       before |                                               after |                             变化 |
| --------------------------------------- | ---------------------------: | --------------------------------------------------: | -------------------------------: |
| 空闲等待页 rAF frames                   |                433 (143.8/s) |                                       433 (144.0/s) |                         节拍不变 |
| 空闲等待页实际 `renderer.render` 次数   |                433 (143.8/s) |                                     **54 (18.0/s)** |                       **−87.5%** |
| 空闲等待页主 pass calls / 平均每 render |                  41,568 (96) |                                      **5,184 (96)** |                       **−87.5%** |
| 空闲等待页 render 总耗时（每次均）      |             526.2ms (1.22ms) |                                **122.3ms (2.26ms)** |                       **−76.8%** |
| 单机 play 空闲 rAF frames / renders     |                    433 / 433 |                              434 / **54**（−87.5%） | verifier 独立 probe 433 / **55** |
| 单机 play 空闲 calls / render 总耗时    | 98,291 (227)/render；897.0ms |                    **11,934 (221)/render；112.1ms** |              **−87.9% / −87.5%** |
| reset 动画中 1.12s 窗口                 |               对照 161 / 161 | **162 / 162（verifier 独立 160 / 160）**，skipped 0 |                       全速未冻结 |
| reset 动画结束后 2s 空闲                |                            — |                         289 frames / **36 renders** |                       自动回低频 |
| pointermove 后 514ms 窗口               |       74 frames / 74 renders |                                74 / 67（active 66） |          输入 450ms 窗口恢复全速 |

**关键口径 — perf gate 的 FPS 是 rAF 节拍，不是 render 次数**：`scripts/perf/perf-bench.ts` 采样 rAF 帧间隔；PERF-08 保留每帧 rAF 主循环，只减少空闲 `renderer.render`，所以平台性能门禁在空闲等待页仍会显示约 144fps（verifier v1.3 回归实测 **143.98fps**，55ms/帧卡顿注入 17.71fps 被拒，平台浏览器门禁 **8/8 通过**、125.2s），但硬件空闲页实际只有 **约 18–20 renders/s**。FPS/帧间隔门禁不衡量渲染工作量；评估渲染预算/回归应看 `window.__renderStats()` 或 `p1-perf08` 探针的 renders/calls。

**PERF-08 限制**：SwiftShader 软渲染下 rAF 本身约 0.7fps、帧间隔 >1s，50ms 空闲门控每帧都满足，after 仍约 20fps 氛围重绘（仅正确性 smoke，无收益、不引用 SW 帧率作性能结论）；仅测 3s 空闲窗，无分钟/小时级浸泡；`visibilitychange` 为 synthetic；无真机 60Hz/集显/移动端实测；renderMs 为 JS 侧墙钟非 GPU 计时；低帧空闲仍保留约 20fps 呼吸而非 0 渲染待机。

**剩余未完成 / 未验证项**：

- **MO-02**：对局 main ≤250 与 shadow delta ≤350 达标，材质 groups **139 > 120 未达**；牌体单材质/InstancedMesh/MO-18 未做（PERF-08 未改变该结论）。
- **MOD-02** 拖影/抖动 A/B 量化、低端集显/移动端 mip/aniso、**MOD-03** GPU 显存分析器、4 浏览器/真机验证均未做。
- **UI-17 / MOD-04 与最终文档状态**：UI-17/MOD-04 及 task-19 最终状态补丁已经 verifier v2.0 §22 抽查成立；本次 task-22 把 PERF-06 更新为 v2.1 §23 已实现并独立验收（原缺陷 38/38），**最终冻结快照/最后全套回归/终稿（v3.0）由 verifier 随后确认**；MO-02 未达等未完成项不写成通过。

### 4.4 图集资产与烘焙管线（MOD-05 已验收）

- 运行资产：`public/assets/tiles-atlas.webp`，2304×1536，9×4 格（每格 256×384；34 有效牌面格 + 末 2 空白格），**329,742 B**（约 322 KiB / 330 KB），SHA-256 `247798b4f0ae7ff29d1450dfcf44c08c3280e0f74c16e386a110a212fc5b18b0`。
- 来源口径：34 张派生母版（`scripts/assets/tiles-source/*.png`，共 1,668,754 B）由已交付 WebP 图集按格解码派生，**不是原始矢量素材/原稿**；重烘为 Pillow 13.0.0、WebP quality 95、method 6（二次有损编码，资产较旧版 274,102 B 增至 329,742 B，不能恢复原稿）。
- 复现：`npm run bake:atlas`（`python scripts/bake/bake-tile-atlas.py`）重新生成图集与 `scripts/bake/bake-manifest.json`；`npm run check:atlas`（`--check`）在临时目录重烘并与 manifest/交付物逐字节+像素校验（不改文件；verifier 运行 exit 0）。
- 运行时：`tile-factory.ts`/`tex/tile.ts` 按实际出现牌面懒创建 256×384 CanvasTexture（mipmap + 各向异性 16，受驱动上限约束）；整图 WebP 仅作烘焙来源资产，旧的整图运行时 API（`getAtlasTexture`）已移除，`getFaceUV` 为内部/测试专用纯数据辅助，不在生产渲染路径上。

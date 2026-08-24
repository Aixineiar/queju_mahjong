# 雀局联机麻将 · v3 (牌墙贴图统一 + AI 出牌动画 + 全盘代码清理)

构建时间: 2026-08-24 14:39:28 UTC+8

## v2 -> v3 改动总览

用户反馈三个问题, 本版全部修复:
1. 牌墙四周仍是雀纹贴图 (与手牌不一致) → **M1 修复**
2. AI 出牌动画缺失 (突然出现在场上, 没有从手牌飞过来) → **M2 修复**
3. 全盘旧代码/死代码审查 → **M3 + C1-C7 清理**

---

## M1: 牌墙 4 侧面改纯白 (与手牌一致) — 核心修复

### Root cause
wall-ops.ts 用 `mergeGeometries(geos, false)` + 单一 backMat 渲染整面墙,
代码注释自己承认「4 个侧面也是雀纹 (已知视觉妥协), 暂未做以保留合批性能」。
这就是用户看到的「牌墙四周绿色雀纹 vs 手牌四周纯白」不一致。

### 修复 (方案 H, 已通过 136-tile 规模验证)
- `tile-factory.ts`: TileFactory 新增 `backMats` 6 材质数组 (与 createBack 一致):
  `[sideMat×4, backMat, backMat]` — 4 侧面纯白 + 顶/底雀纹
- `wall-ops.ts buildWallMesh`:
  - 仍用 `mergeGeometries(geos, false)` 无 group 合并 (顶点线性串联)
  - 手动 `addGroup`: tile i 的面 gi 绝对 start = i×2916 + fg.start
  - mesh.material = TileFactory.backMats → 侧面自动纯白
- 几何朝向验证: rotateX(π/2) 平放后, 原 -Z 面 (雀纹) 朝上 = 玩家看到的顶面;
  原 ±X/±Y (纯白) 成为四周侧面。完全正确。
- 为什么不用 `mergeGeometries(geos, true)`: 实测它会丢弃 tile 内部 6 分组,
  把每个输入 geometry 整体作为 1 个 group (materialIndex=输入序号), 达不到目的。

### 验证数据 (136 tile)
- 总顶点 396,576 (136×2916), 总 group 816 (136×6), group 连续无缝
- materialIndex 循环 0-5 与 backMats 正确对应
- 性能: merge 6.2ms + addGroup 0.4ms, DrawCall 1→6 (仍远小于原 136)

---

## M2: AI 出牌动画 (从手牌飞到弃牌槽)

### Root cause
handlers/play.ts onDiscardBc 处理 AI/其他玩家出牌时:
- 先 pop 掉对手手牌末位的背面牌 mesh (直接移除)
- 再 createStandTile 创建新的正面牌, **直接放在弃牌槽** placed.x/z
- 最后调 tossDiscard → 起点=终点 (X/Z 相同), 动画退化为「原地起跳翻倒」

对比人类出牌路径 (board.ts finalizeThrow): obj 起点在手牌位置 → 真飞行动画。

### 修复
onDiscardBc 增加 startX/startZ 记录:
- AI 出牌: 记录 pop 出来的 back.mesh.position (手牌末位坐标)
- MY_SEAT 超时代打: 记录 splice 出来的 o.mesh.position (手牌坐标)
- 新 obj 的 body.position 设为 (startX, STAND_TILE_Y, startZ)
- tossDiscard 真的从手牌位置抛物线飞到弃牌槽

消息层不变: engine.ts 的 performDiscard 广播 DISCARD_BC → handleServer →
onDiscardBc, 人类/AI 走同一条消息流, 只有渲染层起点不同。

---

## M3: 重连后弃牌高亮缺失

- handlers/reconnect.ts restoreLastDiscard 旧注释声称「highlightLastDiscard 已被
  tossDiscard 隐式触发」— 实际 restoreDiscards 直接 set position, 从不调高亮
- 修复: restoreLastDiscard 末尾显式调 highlightLastDiscard(), 删除误导注释

---

## 全盘死代码清理 (C1-C7, 共约 -120 行)

| 项 | 文件 | 删除内容 |
|---|---|---|
| C1 | tex.ts | `_cache` / `getFace()` / `_makeFace()` / `makeSide()` (约 50 行死代码, makeSide 是旧米色侧面纹理, tile-factory 已改纯白 MeshStandardMaterial) |
| C2 | scene.ts | 孤儿 `_tmpQ` (P1-4 删 buildTablePhysics 时遗留, 0 引用) |
| C3 | animation/dice-anims.ts | 本地重复 `_Y_AXIS` / `_UP`, 改从 geo.ts 导入 |
| C4 | wall-positions.ts | `getLayerY()` 与 constants.ts:LAYER_Y 重复派生, 改复用单一源 |
| C5/C6 | types.d.ts | 17 个 declare module 块全部删除 (13 个空块 + 4 个签名过时如 tickAnimations/setupInteraction/handlePlayerDisconnected), 让真实模块类型接管 |
| C7 | types.d.ts | Animation 接口删 8 个旧字段 (start/duration/from/to/fromQuat/toQuat/onDone/arc/spin) |

### 连锁类型修复 (删空 declare 块后暴露的原有问题)
- board.ts `createStandTileBack`: data 对象补 `type: 'back', value: 0` (符合 TileObject 接口)
- board.ts `resetBoard(animate, onComplete?)`: 第二参数改可选
- interaction.ts `relayoutHand(animated, except?)`: 第二参数改可选
- constants.ts `alongToWorld`: 返回类型收紧为 `{x:number; z:number}` (constZ/constX ?? 0 兜底)

---

## 验证状态 (v3)
- typecheck: 0 错误
- eslint: 0 告警
- 单测: 118/118 通过
- vite build: 成功 (game bundle 124.94 kB, gzip 40.18 kB — 比 v2 还小, 因为删了死代码)
- M1 专项: 136-tile 合并 mesh 816 groups 无缝 + materialIndex 正确 (node 脚本验证)
- /lib/*.ts 200 修复 (v2) 保持有效

## 包版本对照
- queju_mahjong_fixed.zip — 仅 21 项评审修复
- queju_mahjong_singleplayer_v1.zip — +单人模式 (有 /lib 500 bug)
- queju_mahjong_singleplayer_v2.zip — +修 /lib 500 bug (牌墙侧面仍雀纹)
- **queju_mahjong_singleplayer_v3.zip (本包)** — +牌墙纯白侧面 + AI 出牌动画 + 重连高亮 + 死代码清理

## 运行方式 (同 v2)
```bash
unzip queju_mahjong_singleplayer_v3.zip -d queju_mahjong
cd queju_mahjong && npm install
npm run build
npm start          # http://localhost:8080/ → 大厅点「单人对战 · 与 3 AI 对局」
```

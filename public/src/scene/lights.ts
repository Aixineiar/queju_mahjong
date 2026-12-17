// ============================================================
// scene/lights.ts — 三段式布光 + 实时阴影 (light-fx)
// ------------------------------------------------------------
// 布光结构 (对应 docs/SCENE-CONTRACT.md 第 4.6 / 第 6 节):
//   · spot    暖主光: 吊灯正下方垂直打桌面, 桌面端唯一 2048 阴影源
//   · key     冷天光: 高角度冷色方向光 (5000~6000K), 从窗侧斜压进来, 拉开冷暖对比
//   · winWarm 窗光  : 南墙格栅窗方向的暖白斜射 (#ffe2b4), 桌面端 1024 低分辨率阴影
//   · rim     轮廓光: 南侧逆光, 勾出牌墙/家具边缘, 让主体从背景里浮起来
//   · fill    暖补光: 相机侧 (北) 低强度暖点光, 只把暗部从死黑里捞出来
//   · pendant 吊灯点光 + 四角宫灯点光 (移动端省掉四角)
//   · amb     环境光 0.58 → 0.18: 开了阴影还留高环境光, 画面一定发灰;
//             剩下的底光交给 scene.environment (IBL) 与半球光
//
// 硬约束 (勿改): main.ts 每帧写 `lights.fill.position.x` 与 `lights.rim.position.z`
// 做氛围灯缓移, 所以 buildLights() 必须继续返回 `{ key, fill, rim, spot, amb }`
// (类型见 state/scene-refs.ts::LightsRefs), 且 fill/rim 的基准位置要落在
// 缓移区间 [-8.2, -5.8] / [5.8, 8.2] 中心, 否则会被主循环"拽"得跳变。
//
// 阴影开关的 renderer 侧 (shadowMap.enabled / type) 由 init.ts 接线, 见交付说明;
// 本文件只负责给光源配置 castShadow / mapSize / bias。移动端全部不投影。
// ------------------------------------------------------------
import * as THREE from 'three';
import { sceneRefs } from '../state/scene-refs.ts';
import { IS_MOBILE } from '../constants.ts';
import { PENDANT_LIGHT_Y, HANGING_LANTERNS, LIGHTS } from './env/layout.ts';

/** 桌面端才投影 (移动端 GPU 与带宽都不允许) */
const SHADOW_ON = !IS_MOBILE;

export function buildLights() {
  const scene = sceneRefs.scene!;

  // ---------- 底光: 均匀环境光 + 低对比半球光 ----------
  // 明暗层次交给主光与 IBL, 但底光不能太低 —— 房间是 3780 mm 见方的厅堂, 墙面在
  // 54 单位外, 主光 (聚光) 根本照不到墙裙下半截。
  //
  // 关键教训 (两次踩坑后收敛的参数):
  //   · 半球光是「朝上的面拿天光色, 朝侧的面拿天地混合」—— 地板朝上吃满
  //     天光色, 墙面朝侧只拿一半。把 hemi 调高只会让地板过曝、墙依旧暗。
  //   · 所以正确配比是「amb 高 (全向均匀, 抬墙面) + hemi 低 (只留上下层次)」。
  //   · 材质侧另有一层问题: 贴图本身已带色, 若再乘深色 tint 会把整体压暗
  //     40%~60%, 墙面看上去像黑洞。已在 env/materials.ts 统一改为近白 tint。
  const amb = new THREE.AmbientLight('#7a6647', LIGHTS.intensity.amb);
  const hemi = new THREE.HemisphereLight('#ffedd2', '#4a3e30', LIGHTS.intensity.hemi);

  // ---------- 冷天光: 高角度冷色方向光 (窗侧), 不投影 ----------
  // 方向光只有方向有意义。从西北高处斜下, 给桌面/家具左侧面一层冷调,
  // 与暖主光形成明确的色温对比 (冷 5000~6000K vs 暖 2700~3000K)。
  const key = new THREE.DirectionalLight('#bcd4e8', LIGHTS.intensity.key);
  key.position.set(LIGHTS.key[0], LIGHTS.key[1], LIGHTS.key[2]);
  key.target.position.set(0, 0, 0);

  // ---------- 窗光: 格栅窗的暖白斜射, 桌面端低分辨率阴影 ----------
  // 窗光方向光从窗外 (南墙外) 往房间内打, 位置随房间尺寸内收。
  const winWarm = new THREE.DirectionalLight('#ffe2b4', LIGHTS.intensity.winWarm);
  winWarm.position.set(LIGHTS.winWarm[0], LIGHTS.winWarm[1], LIGHTS.winWarm[2]);
  winWarm.target.position.set(0, 0, 0);
  winWarm.castShadow = SHADOW_ON;
  if (SHADOW_ON) {
    // 1024 足够: 窗光阴影只负责"家具在地面/墙上拉出长影"的大形
    winWarm.shadow.mapSize.set(1024, 1024);
    winWarm.shadow.bias = -0.0006;
    winWarm.shadow.normalBias = 0.12;
    const wc = winWarm.shadow.camera;
    // 正交阴影相机必须覆盖整间房 (±55), 否则阴影只出现在桌心一小块,
    // 其余区域被裁掉 —— 这是"开了阴影却没影子"的最常见原因
    const so = LIGHTS.shadowOrtho;
    wc.left = -so;
    wc.right = so;
    wc.top = so;
    wc.bottom = -so;
    wc.near = 1;
    wc.far = 260;
    wc.updateProjectionMatrix();
  }

  // ---------- 暖主光: 吊灯位的桌面聚光, 唯一 2048 阴影源 ----------
  // 位置取 layout 的 PENDANT_LIGHT_Y (灯笼内部), 灯在牌桌正上方 →
  // 桌面成为画面里最亮的"光池", 牌墙/家具的阴影从桌沿向外辐射。
  // 强度按物理单位 (decay 2): 到桌面距离 ≈ 33, 1/d² ≈ 9.2e-4, 560×9.2e-4 ≈ 0.51
  const spot = new THREE.SpotLight('#ffcf9a', LIGHTS.intensity.spot, 160, Math.PI * 0.32, 0.55, 2);
  spot.position.set(0, PENDANT_LIGHT_Y, 0);
  spot.target.position.set(0, 0, 0);
  spot.castShadow = SHADOW_ON;
  if (SHADOW_ON) {
    spot.shadow.mapSize.set(2048, 2048);
    // bias 压向负值把自阴影条纹推走, normalBias 处理薄件/曲面的漏光
    spot.shadow.bias = -0.0005;
    spot.shadow.normalBias = 0.08;
    // 近/远裁面: 近 0.5 (灯笼内部) → 远 160 (覆盖桌下地板 + 圆凳/屏风)
    spot.shadow.camera.near = 0.5;
    spot.shadow.camera.far = 160;
    spot.shadow.camera.updateProjectionMatrix();
  }

  // ---------- 暖补光 (fill): 相机侧暖点光, position.x 由 main.ts 每帧缓移 ----------
  // 基准 x/y/z 取自 LIGHTS.fill, main.ts 的缓移幅度取 LIGHTS.swayFill
  const fill = new THREE.PointLight('#ffb070', LIGHTS.intensity.fill, 120, 1.8);
  fill.position.set(LIGHTS.fill[0], LIGHTS.fill[1], LIGHTS.fill[2]);

  // ---------- 轮廓光 (rim): 南侧逆光, position.z 由 main.ts 每帧缓移 ----------
  const rim = new THREE.PointLight('#8fc0e0', LIGHTS.intensity.rim, 120, 1.8);
  rim.position.set(LIGHTS.rim[0], LIGHTS.rim[1], LIGHTS.rim[2]);

  // ---------- 灯笼点光: 吊灯 (桌面正上方) + 四角宫灯 ----------
  const pendant = new THREE.PointLight('#ffb26b', LIGHTS.intensity.pendant, 200, 2);
  pendant.position.set(0, PENDANT_LIGHT_Y, 0);

  scene.add(amb, hemi, key, key.target, winWarm, winWarm.target, spot, spot.target, fill, rim, pendant);

  // 四角宫灯点光: 只有 layout 里 light=true 的两盏 (北侧两角) 给光源;
  // 移动端整体省掉 —— 它们只贡献氛围, 对玩法与画面结构无影响。
  if (!IS_MOBILE) {
    for (const def of HANGING_LANTERNS) {
      if (!def.light) continue;
      const lamp = new THREE.PointLight('#ff7a3c', LIGHTS.intensity.cornerLantern, 120, 2);
      lamp.position.set(def.x, def.y - 0.2, def.z);
      scene.add(lamp);
    }
  }

  return { key, fill, rim, spot, amb };
}

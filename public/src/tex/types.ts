// ============================================================
// tex/types.ts — Tex 门面的显式接口 (替代原先的 any)
// ------------------------------------------------------------
// 调用方只依赖这里声明的生成器: 返回值统一是 THREE.CanvasTexture
// (getFaceUV 是纯数据), 参数与原实现一致。内部辅助方法 (_xxx) 不对外承诺,
// 它们由各材质域模块在合并后的对象上通过 this 调用。
// ============================================================
import * as THREE from 'three';

export interface FaceUV {
  offsetX: number;
  offsetY: number;
  repeatX: number;
  repeatY: number;
}

export interface TexApi {
  // ---- 牌面图集 ----
  getAtlasTexture(): THREE.CanvasTexture;
  /** 逐格独立牌面贴图 (256×384, mipmap + 各向异性; MOD-02/MO-04) */
  getFaceTexture(type: string, value: string | number): THREE.CanvasTexture;
  /** 尽早启动牌面图集加载 (TileFactory.init) */
  prepareFaceAtlas(): void;
  getFaceUV(type: string, value: string | number): FaceUV;
  makeBack(): THREE.CanvasTexture;
  makeDiceFace(n: number): THREE.CanvasTexture;

  // ---- 木作 ----
  makeWood(kind?: string): THREE.CanvasTexture;
  makeWoodNormal(kind?: string): THREE.CanvasTexture;
  makeWoodRough(kind?: string): THREE.CanvasTexture;

  // ---- 织物 (绒布 / 地毯 / 绸面 / 竹材) ----
  makeFelt(): THREE.CanvasTexture;
  makeFeltNormal(): THREE.CanvasTexture;
  makeFeltRough(): THREE.CanvasTexture;
  makeFeltBorder(): THREE.CanvasTexture;
  makeFeltBorderNormal(): THREE.CanvasTexture;
  makeTrayFelt(): THREE.CanvasTexture;
  makeRug(): THREE.CanvasTexture;
  makeRugNormal(): THREE.CanvasTexture;
  makeRugFringe(): THREE.CanvasTexture;
  makeSilk(): THREE.CanvasTexture;
  makeSilkNormal(): THREE.CanvasTexture;
  makeBamboo(): THREE.CanvasTexture;
  makeBambooNormal(): THREE.CanvasTexture;

  // ---- 陶瓷 / 金属 ----
  makeCeladon(): THREE.CanvasTexture;
  makeCeladonNormal(): THREE.CanvasTexture;
  makePorcelain(): THREE.CanvasTexture;
  makeMetalRough(): THREE.CanvasTexture;

  // ---- 字画 / 建筑表面 ----
  makePlaster(): THREE.CanvasTexture;
  makePlasterNormal(): THREE.CanvasTexture;
  makePlasterRough(): THREE.CanvasTexture;
  makePaper(): THREE.CanvasTexture;
  makeScroll(): THREE.CanvasTexture;
  makeInkPainting(): THREE.CanvasTexture;
  makeScreenPanel(variant: number): THREE.CanvasTexture;
  makeLantern(): THREE.CanvasTexture;
  makeBackground(): THREE.CanvasTexture;
  makeCeilingPanel(): THREE.CanvasTexture;
  makeCeilingPanelNormal(): THREE.CanvasTexture;

  // ---- 光效 / 植物 ----
  makeGlow(): THREE.CanvasTexture;
  makeShadowBlob(): THREE.CanvasTexture;
  makeLeafCluster(): THREE.CanvasTexture;

  // ---- 生命周期 ----
  dispose(): void;
}

/**
 * 对外承诺的方法名清单。
 * 门面由多个材质域 Object.assign 合并而成, 任一域漏导出都会让调用方在
 * 运行期拿到 undefined —— 单测据此逐项断言。
 */
export const TEX_PUBLIC_METHODS = [
  'getAtlasTexture',
  'getFaceTexture',
  'prepareFaceAtlas',
  'getFaceUV',
  'makeBack',
  'makeDiceFace',
  'makeWood',
  'makeWoodNormal',
  'makeWoodRough',
  'makeFelt',
  'makeFeltNormal',
  'makeFeltRough',
  'makeFeltBorder',
  'makeFeltBorderNormal',
  'makeTrayFelt',
  'makeRug',
  'makeRugNormal',
  'makeRugFringe',
  'makeSilk',
  'makeSilkNormal',
  'makeBamboo',
  'makeBambooNormal',
  'makeCeladon',
  'makeCeladonNormal',
  'makePorcelain',
  'makeMetalRough',
  'makePlaster',
  'makePlasterNormal',
  'makePlasterRough',
  'makePaper',
  'makeScroll',
  'makeInkPainting',
  'makeScreenPanel',
  'makeLantern',
  'makeBackground',
  'makeCeilingPanel',
  'makeCeilingPanelNormal',
  'makeGlow',
  'makeShadowBlob',
  'makeLeafCluster',
  'dispose',
] as const;

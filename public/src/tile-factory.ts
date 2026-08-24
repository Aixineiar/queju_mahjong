// ============================================================
// tile-factory.ts — 牌 mesh 工厂 (正面/牌背)
// 使用 Texture Atlas, 34 种牌面共享 1 个 CanvasTexture
// 每张牌的 faceMat 仍是独立 MeshStandardMaterial 实例(因 UV offset 不同),
// 但 map 指向同一个 atlas 纹理, GPU 纹理上传从 34 次降到 1 次
// ============================================================
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Tex } from './tex.ts';
import { CFG } from './constants.ts';

interface TileFactoryState {
  geo: RoundedBoxGeometry | null;
  sideMat: THREE.MeshStandardMaterial | null;
  backMat: THREE.MeshStandardMaterial | null;
  /** 6 材质数组, 与 createBack 一致: 4 侧面纯白 + 顶/底雀纹。
   *  wall-ops.ts 6 分组合并 mesh 复用此数组, 保证牌墙 4 侧面也是纯白 (M1 修复)。 */
  backMats: THREE.Material[] | null;
  _atlasMat: THREE.CanvasTexture | null;
  init(): void;
  create(type: string, value: number | string): THREE.Mesh;
  createBack(): THREE.Mesh;
  dispose(): void;
}

const TileFactory: TileFactoryState = {
  geo: null,
  sideMat: null,
  backMat: null,
  backMats: null,
  _atlasMat: null, // 共享的 atlas 纹理(所有 faceMat 复用)
  init() {
    this.geo = new RoundedBoxGeometry(CFG.tile.w, CFG.tile.h, CFG.tile.d, 4, CFG.tile.radius);
    // 牌四周(顶/底/左/右 4 个侧面)用纯白标准材质:
    // 不再生成 canvas 纹理(省 64×256 像素纹理上传 + GPU 内存),
    // 与现实麻将牌一致: 背面雀纹 / 四周纯白 / 正面牌面
    this.sideMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.03 });
    this.backMat = new THREE.MeshStandardMaterial({ map: Tex.makeBack(), roughness: 0.4, metalness: 0.1 });
    // M1 修复: 6 材质数组 (4 侧面 sideMat + 顶/底 backMat), 与 createBack 一致。
    // wall-ops.ts 的合并 mesh 复用此数组 — 牌墙 4 侧面也是纯白, 与手牌一致。
    // 顺序遵循 RoundedBoxGeometry (BoxGeometry) 默认 6 group: +X, -X, +Y, -Y, +Z, -Z
    this.backMats = [this.sideMat, this.sideMat, this.sideMat, this.sideMat, this.backMat, this.backMat];
    // 预构建 atlas 纹理(懒加载, 首次 getAtlasTexture 时构建)
    this._atlasMat = Tex.getAtlasTexture();
  },
  create(type: string, value: number | string) {
    // faceMat 使用共享 atlas 纹理 + UV offset/repeat 取对应区域
    // 克隆纹理引用但设置独立 offset/repeat
    const atlasTex = this._atlasMat;
    if (!atlasTex) throw new Error('TileFactory.create called before init()');
    const uv = Tex.getFaceUV(type, value);
    // 用 CanvasTexture.clone() 共享底层图像, 但有独立 offset/repeat
    // 注: 不设 needsUpdate=true, clone 共享 source, atlas 首次上传后无需重传
    // 设 needsUpdate=true 会触发 gl.texSubImage2D 重传 14MB 数据(136 张墙牌 = 1.9GB 传输)
    const faceTex = atlasTex.clone();
    faceTex.offset.set(uv.offsetX, uv.offsetY);
    faceTex.repeat.set(uv.repeatX, uv.repeatY);
    faceTex.anisotropy = atlasTex.anisotropy;
    faceTex.colorSpace = atlasTex.colorSpace;
    const faceMat = new THREE.MeshStandardMaterial({ map: faceTex, roughness: 0.35, metalness: 0.05 });
    if (!this.sideMat || !this.backMat || !this.geo) throw new Error('TileFactory.create called before init()');
    const mats = [this.sideMat, this.sideMat, this.sideMat, this.sideMat, faceMat, this.backMat];
    const mesh = new THREE.Mesh(this.geo, mats);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = { type, value, _faceTex: faceTex };
    return mesh;
  },
  createBack() {
    if (!this.sideMat || !this.backMat || !this.geo) throw new Error('TileFactory.createBack called before init()');
    const mats = [this.sideMat, this.sideMat, this.sideMat, this.sideMat, this.backMat, this.backMat];
    const mesh = new THREE.Mesh(this.geo, mats);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  },
  // 释放共享资源 (geometry + sideMat + backMat + atlas)
  // 在页面卸载或场景完全重建时调用
  dispose() {
    if (this.geo) {
      this.geo.dispose();
      this.geo = null;
    }
    if (this.sideMat) {
      if (this.sideMat.map) this.sideMat.map.dispose();
      this.sideMat.dispose();
      this.sideMat = null;
    }
    if (this.backMat) {
      if (this.backMat.map) this.backMat.map.dispose();
      this.backMat.dispose();
      this.backMat = null;
    }
    // backMats 是 sideMat/backMat 的引用数组, 不需独立 dispose
    this.backMats = null;
    // _atlasMat 不在此 dispose(它是 Tex 持有的), 由 Tex.dispose() 统一释放
    this._atlasMat = null;
    // 同时释放 Tex 缓存(含 atlas 纹理)
    Tex.dispose();
  },
};

// 页面卸载时释放共享 GPU 资源, 避免多次刷新后内存残留
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    try {
      TileFactory.dispose();
    } catch {
      /* 忽略卸载时的异常 */
    }
  });
}

export { TileFactory };

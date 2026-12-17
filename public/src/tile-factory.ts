// ============================================================
// tile-factory.ts — 牌 mesh 工厂 (正面/牌背)
// ============================================================
// 使用 Texture Atlas, 34 种牌面共享 1 个 CanvasTexture。
// 硬性建模约定 (不要改动):
//   背面 (−Z) = 雀字图标 · 四个侧面 = 纯白 · 正面 (+Z) = 牌面图案
// 对应 RoundedBoxGeometry 的 6 个 material group: +X, -X, +Y, -Y, +Z, -Z
// ------------------------------------------------------------
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Tex } from './tex.ts';
import { CFG, IS_MOBILE } from './constants.ts';

interface TileFactoryState {
  geo: RoundedBoxGeometry | null;
  sideMat: THREE.MeshStandardMaterial | null;
  backMat: THREE.MeshStandardMaterial | null;
  /** 6 材质数组, 与 createBack 一致: 4 侧面纯白 + 顶/底雀纹。
   *  wall-ops.ts 6 分组合并 mesh 复用此数组, 保证牌墙 4 侧面也是纯白 。 */
  backMats: THREE.Material[] | null;
  _atlasMat: THREE.CanvasTexture | null;
  init(): void;
  create(type: string, value: number | string): THREE.Mesh;
  createBack(): THREE.Mesh;
  isShared(mat: THREE.Material | null | undefined): boolean;
  dispose(): void;
}

// 三种面的材质参数。真实麻将牌是同一种材质 (骨/竹/树脂), 差异只来自抛光程度:
// 正面印图案、打磨最细; 牌背次之; 侧面是切割面, 最粗糙。
const FINISH = {
  face: { roughness: 0.28, metalness: 0.02 }, // 正面: 最光滑
  back: { roughness: 0.34, metalness: 0.03 }, // 牌背: 次之
  side: { roughness: 0.4, metalness: 0.02 }, // 侧面: 切割面, 最哑
} as const;

// 牌面材质缓存 — key 为 `${type}|${value}`, 共 34 种。
// 同一牌型共享材质, Three.js 才能按材质排序合批; 若每张牌各建一个材质,
// 手牌/弃牌/副露各产生 6 个 draw call 且完全无法合批。
// 牌面用 MeshPhysicalMaterial 叠一层 clearcoat 釉光 (与 docs/SCENE-CONTRACT.md
// 的"牌面 | MeshPhysicalMaterial + clearcoat"一致): 34 个物理材质, program
// 数量仍在可控范围; 侧面/牌背保持 Standard, 不额外增加 shader 变体。
const _faceMatCache = new Map<string, THREE.MeshPhysicalMaterial>();

// RoundedBoxGeometry 把 UV 0..1 铺满整张面, 包含倒角圆弧区。
// 于是牌面素材里靠近边缘的装饰边框会被贴到圆弧上"折弯"—— 34 种牌面无一幸免。
// 这里从几何体量出平面区的 UV 边界, 再把 atlas 单元格内容重映射到平面区,
// 让边框落在平整面上。该边界随 geometry 参数变化, 因此运行时测量而非写死。
let _faceFlatUV: { u0: number; v0: number } | null = null;
// 采样边距: 留一点余量, 避免双线性插值越界采到相邻 atlas 单元格 (串色)。
const UV_SAMPLE_MARGIN = 0.004;

function measureFaceFlatUV(geo: THREE.BufferGeometry): { u0: number; v0: number } {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  const grp = geo.groups[4]; // +Z = 正面
  const halfD = CFG.tile.d / 2;
  let u0 = 0;
  let v0 = 0;
  if (grp) {
    const end = grp.start + grp.count;
    for (let i = grp.start; i < end; i++) {
      // 倒角圆弧上的顶点 z 会小于半厚, 只有平面区顶点正好贴在 z = +d/2
      if (pos.getZ(i) < halfD - 1e-6) continue;
      const du = Math.abs(uv.getX(i) - 0.5);
      const dv = Math.abs(uv.getY(i) - 0.5);
      if (du > u0) u0 = du;
      if (dv > v0) v0 = dv;
    }
  }
  // 测量失败 (几何体无 +Z 分组或非预期拓扑) 时退化为"不内缩", 保持原有观感
  if (!(u0 > 0) || !(v0 > 0)) return { u0: 0.5, v0: 0.5 };
  return { u0, v0 };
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
    this.sideMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: FINISH.side.roughness,
      metalness: FINISH.side.metalness,
    });
    this.backMat = new THREE.MeshStandardMaterial({
      map: Tex.makeBack(),
      roughness: FINISH.back.roughness,
      metalness: FINISH.back.metalness,
    });
    // 6 材质数组 (4 侧面 sideMat + 顶/底 backMat), 与 createBack 一致。
    // wall-ops.ts 的合并 mesh 复用此数组 — 牌墙 4 侧面也是纯白, 与手牌一致。
    // 顺序遵循 RoundedBoxGeometry (BoxGeometry) 默认 6 group: +X, -X, +Y, -Y, +Z, -Z
    this.backMats = [this.sideMat, this.sideMat, this.sideMat, this.sideMat, this.backMat, this.backMat];
    // 预构建 atlas 纹理(懒加载, 首次 getAtlasTexture 时构建)
    this._atlasMat = Tex.getAtlasTexture();
    _faceFlatUV = null; // 几何体可能已变化, 强制重新测量
    _faceMatCache.clear();
  },
  create(type: string, value: number | string) {
    const atlasTex = this._atlasMat;
    if (!atlasTex) throw new Error('TileFactory.create called before init()');
    if (!this.sideMat || !this.backMat || !this.geo) throw new Error('TileFactory.create called before init()');

    const key = `${type}|${value}`;
    let faceMat = _faceMatCache.get(key);
    if (!faceMat) {
      const uv = Tex.getFaceUV(type, value);
      if (!_faceFlatUV) _faceFlatUV = measureFaceFlatUV(this.geo as THREE.BufferGeometry);
      const { u0, v0 } = _faceFlatUV;
      // 把单元格内容重映射到平面区:
      //   平面区 face_uv ∈ [0.5-u0, 0.5+u0]  →  单元格局部 ∈ [m, 1-m]
      // 于是素材里靠近边缘的装饰边框落在平整面上, 而不是被折到倒角圆弧上。
      const ru = (1 - 2 * UV_SAMPLE_MARGIN) / (2 * u0);
      const rv = (1 - 2 * UV_SAMPLE_MARGIN) / (2 * v0);
      const ou = UV_SAMPLE_MARGIN - (0.5 - u0) * ru;
      const ov = UV_SAMPLE_MARGIN - (0.5 - v0) * rv;
      // 用 CanvasTexture.clone() 共享底层图像, 但有独立 offset/repeat
      // 注: 不设 needsUpdate=true, clone 共享 source, atlas 首次上传后无需重传
      const faceTex = atlasTex.clone();
      faceTex.offset.set(uv.offsetX + uv.repeatX * ou, uv.offsetY + uv.repeatY * ov);
      faceTex.repeat.set(uv.repeatX * ru, uv.repeatY * rv);
      faceTex.anisotropy = atlasTex.anisotropy;
      faceTex.colorSpace = atlasTex.colorSpace;
      // 必须一并关闭 mipmap, 否则会在 atlas 层面重建 mip 链 (见 tex.ts 注释)
      faceTex.generateMipmaps = false;
      faceTex.minFilter = atlasTex.minFilter;
      faceMat = new THREE.MeshPhysicalMaterial({
        map: faceTex,
        roughness: FINISH.face.roughness,
        metalness: FINISH.face.metalness,
        // 釉面: 麻将牌是上釉树脂/骨牌, 高光应有一层清漆反射而非纯哑光
        clearcoat: 0.35,
        clearcoatRoughness: 0.16,
        envMapIntensity: 0.9,
      });
      _faceMatCache.set(key, faceMat);
    }

    const mats = [this.sideMat, this.sideMat, this.sideMat, this.sideMat, faceMat, this.backMat];
    const mesh = new THREE.Mesh(this.geo, mats);
    // 牌面/牌背都要投影并接收阴影 (移动端关闭, 与 init.ts 的 shadowMap.enabled 一致)
    mesh.castShadow = !IS_MOBILE;
    mesh.receiveShadow = !IS_MOBILE;
    mesh.userData = { type, value };
    return mesh;
  },
  createBack() {
    if (!this.sideMat || !this.backMat || !this.geo) throw new Error('TileFactory.createBack called before init()');
    const mats = [this.sideMat, this.sideMat, this.sideMat, this.sideMat, this.backMat, this.backMat];
    const mesh = new THREE.Mesh(this.geo, mats);
    mesh.castShadow = !IS_MOBILE;
    mesh.receiveShadow = !IS_MOBILE;
    return mesh;
  },
  // 是否为全局共享材质 (侧面/牌背/缓存的牌面)。共享材质不能随某张牌 dispose,
  // 否则其他牌会立刻失去材质 (表现为整手牌变黑或整面牌墙消失)。
  isShared(mat: THREE.Material | null | undefined) {
    if (!mat) return false;
    if (mat === this.sideMat || mat === this.backMat) return true;
    for (const m of _faceMatCache.values()) if (m === mat) return true;
    return false;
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
    // 牌面缓存材质: 释放材质本身; 其 map 是 atlas 的 clone, 共享 source,
    // 只 dispose 材质不 dispose 纹理 (纹理生命周期由 Tex 统一管理)
    for (const m of _faceMatCache.values()) m.dispose();
    _faceMatCache.clear();
    // backMats 是 sideMat/backMat 的引用数组, 不需独立 dispose
    this.backMats = null;
    // _atlasMat 不在此 dispose(它是 Tex 持有的), 由 Tex.dispose() 统一释放
    this._atlasMat = null;
    _faceFlatUV = null;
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

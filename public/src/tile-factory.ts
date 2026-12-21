// ============================================================
// tile-factory.ts — 牌 mesh 工厂 (正面/牌背)
// ============================================================
// MOD-02/MO-04: 34 种牌面各用 1 张 256×384 独立 CanvasTexture (mipmap + 各向异性 16);
// 图集仍作为烘焙母版, 运行时按格切出, 不再共享无 mip 的整张图集。
// 硬性建模约定 (不要改动):
//   背面 (−Z) = 雀字图标 · 四个侧面 = 纯白 · 正面 (+Z) = 牌面图案
// 源 RoundedBoxGeometry 为 6 个 material group (+X,-X,+Y,-Y,+Z,-Z); 渲染用重排几何
// (MO-02): renderGeo = 3 组 [4 侧面 / +Z 正面 / -Z 牌背], backGeo = 2 组 [4 侧面 / 两面背];
// 原始 6 组 geo 保留给牌墙重排 (wall-ops) 与平面 UV 测量。
// ------------------------------------------------------------
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Tex } from './tex.ts';
import { CFG, IS_MOBILE } from './constants.ts';

interface TileFactoryState {
  /** 原始 6 组 RoundedBoxGeometry: 牌墙面分重排与牌面平面 UV 测量的数据源 */
  geo: RoundedBoxGeometry | null;
  /** 明牌渲染几何: 3 组 [4 侧面(sideMat) / +Z 正面(faceMat) / -Z 牌背(backMat)] → 每牌 3 calls */
  renderGeo: THREE.BufferGeometry | null;
  /** 暗牌渲染几何: 2 组 [4 侧面(sideMat) / ±Z 双面(backMat)], 与 renderGeo 共享顶点属性 → 每牌 2 calls */
  backGeo: THREE.BufferGeometry | null;
  sideMat: THREE.MeshStandardMaterial | null;
  backMat: THREE.MeshStandardMaterial | null;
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

/**
 * MO-02: 把源几何的 6 个面组按材质重排为 renderGeo(3 组)/backGeo(2 组)。
 * 顶点数据与法线/UV 原样复制 (仅改变排列与分组), 因此光照/UV/包围体/射线拾取与
 * 源几何完全等价; 手牌/弃牌每牌 6→3 calls, 对手暗牌/重整飞行牌 2 calls。
 */
function buildRenderGeometries(baseGeo: THREE.BufferGeometry): {
  renderGeo: THREE.BufferGeometry;
  backGeo: THREE.BufferGeometry;
} {
  const pos = baseGeo.getAttribute('position') as THREE.BufferAttribute;
  const nor = baseGeo.getAttribute('normal') as THREE.BufferAttribute;
  const uv = baseGeo.getAttribute('uv') as THREE.BufferAttribute;
  const pa = pos.array as Float32Array;
  const na = nor.array as Float32Array;
  const ua = uv.array as Float32Array;
  const vpt = pos.count;
  const side: { start: number; count: number }[] = [];
  const face: { start: number; count: number }[] = [];
  const back: { start: number; count: number }[] = [];
  for (const g of baseGeo.groups) {
    const item = { start: g.start, count: g.count };
    const mi = g.materialIndex ?? 0;
    if (mi === 4)
      face.push(item); // +Z 牌面
    else if (mi === 5)
      back.push(item); // -Z 牌背
    else side.push(item); // 0..3: +X/-X/+Y/-Y 侧面
  }
  const sum = (a: { count: number }[]) => a.reduce((s, g) => s + g.count, 0);
  const sideCount = sum(side);
  const faceCount = sum(face);
  const backCount = sum(back);
  if (sideCount + faceCount + backCount !== vpt || faceCount === 0 || backCount === 0) {
    throw new Error(`TileFactory: 意外的 RoundedBoxGeometry 分组 (${sideCount}+${faceCount}+${backCount} != ${vpt})`);
  }
  // 目标顺序: 全部侧面 → +Z 正面 → -Z 牌背
  const p = new Float32Array(vpt * 3);
  const n = new Float32Array(vpt * 3);
  const t = new Float32Array(vpt * 2);
  let off = 0;
  for (const g of [...side, ...face, ...back]) {
    p.set(pa.subarray(g.start * 3, (g.start + g.count) * 3), off * 3);
    n.set(na.subarray(g.start * 3, (g.start + g.count) * 3), off * 3);
    t.set(ua.subarray(g.start * 2, (g.start + g.count) * 2), off * 2);
    off += g.count;
  }
  baseGeo.computeBoundingSphere();
  baseGeo.computeBoundingBox();
  const renderGeo = new THREE.BufferGeometry();
  renderGeo.setAttribute('position', new THREE.BufferAttribute(p, 3));
  renderGeo.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  renderGeo.setAttribute('uv', new THREE.BufferAttribute(t, 2));
  renderGeo.boundingSphere = baseGeo.boundingSphere ? baseGeo.boundingSphere.clone() : null;
  renderGeo.boundingBox = baseGeo.boundingBox ? baseGeo.boundingBox.clone() : null;
  renderGeo.addGroup(0, sideCount, 0);
  renderGeo.addGroup(sideCount, faceCount, 1);
  renderGeo.addGroup(sideCount + faceCount, backCount, 2);
  // 暗牌几何: 复用同一组 BufferAttribute (同一份 GPU 顶点缓冲), 只改分组:
  // 组 0 = 侧面 (sideMat), 组 1 = +Z 与 -Z 两面 (backMat, 正反都显示雀纹牌背)
  const backGeo = new THREE.BufferGeometry();
  backGeo.setAttribute('position', renderGeo.getAttribute('position'));
  backGeo.setAttribute('normal', renderGeo.getAttribute('normal'));
  backGeo.setAttribute('uv', renderGeo.getAttribute('uv'));
  backGeo.boundingSphere = renderGeo.boundingSphere ? renderGeo.boundingSphere.clone() : null;
  backGeo.boundingBox = renderGeo.boundingBox ? renderGeo.boundingBox.clone() : null;
  backGeo.addGroup(0, sideCount, 0);
  backGeo.addGroup(sideCount, faceCount + backCount, 1);
  return { renderGeo, backGeo };
}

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
  renderGeo: null,
  backGeo: null,
  sideMat: null,
  backMat: null,
  init() {
    this.geo = new RoundedBoxGeometry(CFG.tile.w, CFG.tile.h, CFG.tile.d, 4, CFG.tile.radius);
    const { renderGeo, backGeo } = buildRenderGeometries(this.geo);
    this.renderGeo = renderGeo;
    this.backGeo = backGeo;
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
    // MOD-02/MO-04: 牌面改为每格一张 256×384 独立贴图 (mip + 各向异性 16)。
    // 这里只尽早启动图集图片加载, 不创建旧的整张 2304×1536 占位图集 (去双上传)。
    Tex.prepareFaceAtlas();
    _faceFlatUV = null; // 几何体可能已变化, 强制重新测量
    _faceMatCache.clear();
  },
  create(type: string, value: number | string) {
    if (!this.sideMat || !this.backMat || !this.geo || !this.renderGeo)
      throw new Error('TileFactory.create called before init()');

    const key = `${type}|${value}`;
    let faceMat = _faceMatCache.get(key);
    if (!faceMat) {
      if (!_faceFlatUV) _faceFlatUV = measureFaceFlatUV(this.geo as THREE.BufferGeometry);
      const { u0, v0 } = _faceFlatUV;
      // 把单元格内容重映射到平面区:
      //   平面区 face_uv ∈ [0.5-u0, 0.5+u0]  →  单元格局部 ∈ [m, 1-m]
      // 于是素材里靠近边缘的装饰边框落在平整面上, 而不是被折到倒角圆弧上。
      const ru = (1 - 2 * UV_SAMPLE_MARGIN) / (2 * u0);
      const rv = (1 - 2 * UV_SAMPLE_MARGIN) / (2 * v0);
      const ou = UV_SAMPLE_MARGIN - (0.5 - u0) * ru;
      const ov = UV_SAMPLE_MARGIN - (0.5 - v0) * rv;
      // MOD-02/MO-04: 逐格独立 CanvasTexture (256×384, mipmap + anisotropy=16 生效)。
      // 不再 clone 无 mip 的整张 atlas: 单格纹理保证各向异性过滤真正下发 (three 仅在
      // mipmap 过滤下设置 TEXTURE_MAX_ANISOTROPY_EXT), 且拒绝跨格/深层 mip 渗色。
      const faceTex = Tex.getFaceTexture(type, value);
      // 平面区映射: 平面区 face_uv ∈ [0.5-u0, 0.5+u0] → 单格贴图 [margin, 1-margin]
      faceTex.offset.set(ou, ov);
      faceTex.repeat.set(ru, rv);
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

    // MO-02: 3 组重排几何 [侧面, 正面, 牌背] → 每牌 3 calls (原 6)
    const mats = [this.sideMat, faceMat, this.backMat];
    const mesh = new THREE.Mesh(this.renderGeo, mats);
    // 牌面/牌背都要投影并接收阴影 (移动端关闭, 与 init.ts 的 shadowMap.enabled 一致)
    mesh.castShadow = !IS_MOBILE;
    mesh.receiveShadow = !IS_MOBILE;
    mesh.userData = { type, value };
    return mesh;
  },
  createBack() {
    if (!this.sideMat || !this.backMat || !this.geo || !this.backGeo)
      throw new Error('TileFactory.createBack called before init()');
    // MO-02: 2 组重排几何 [侧面, 双面雀纹牌背] → 每牌 2 calls (原 6)
    const mats = [this.sideMat, this.backMat];
    const mesh = new THREE.Mesh(this.backGeo, mats);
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
    // 重排渲染几何: backGeo 与 renderGeo 共享 BufferAttribute, three 的 remove 对已释放缓冲为空操作
    if (this.renderGeo) {
      this.renderGeo.dispose();
      this.renderGeo = null;
    }
    if (this.backGeo) {
      this.backGeo.dispose();
      this.backGeo = null;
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
    // 牌面缓存材质: 只 release 材质本身; 逐格独立贴图的生命周期由 Tex 统一管理
    for (const m of _faceMatCache.values()) m.dispose();
    _faceMatCache.clear();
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

export { TileFactory, buildRenderGeometries };

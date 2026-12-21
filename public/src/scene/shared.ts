// ============================================================
// scene/shared.ts — 场景构建的通用小工具 (从 scene.ts 拆出)
// ------------------------------------------------------------
// 桌子 / 环境 / 骰子共用: 箱体合并器、圆角盒、泛光/阴影贴片、纹理变体。
// 不持有任何模块级游戏状态。
// ------------------------------------------------------------
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Tex } from '../tex.ts';
import { sceneRefs } from '../state/scene-refs.ts';
import { requestRender } from './render-clock.ts';

// 相机机位: 球坐标 (距离, 极角, 方位角) → 世界位置
export function setCam(dist: number, polarDeg: number, aziDeg: number) {
  const p = (polarDeg * Math.PI) / 180,
    a = (aziDeg * Math.PI) / 180;
  sceneRefs.camera!.position.set(
    dist * Math.sin(p) * Math.cos(a),
    dist * Math.cos(p),
    dist * Math.sin(p) * Math.sin(a)
  );
  requestRender();
}

// 箱体合并器: 同材质的多个 box 合成单条 BufferGeometry (环境/桌身用它压 draw call)
export function makeBoxMerger() {
  const geos: THREE.BoxGeometry[] = [];
  return {
    add(w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
      const g = new THREE.BoxGeometry(w, h, d);
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      geos.push(g);
    },
    build(mat: THREE.Material): THREE.Mesh | null {
      if (!geos.length) return null;
      const merged = mergeGeometries(geos);
      geos.forEach((g) => g.dispose());
      return merged ? new THREE.Mesh(merged, mat) : null;
    },
  };
}

// 小圆角盒 (segments=2 足够, 控制顶点数)
export function rbox(
  w: number,
  h: number,
  d: number,
  r: number,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  ry = 0
) {
  const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 2, r), mat);
  m.position.set(x, y, z);
  if (ry) m.rotation.y = ry;
  return m;
}

let _glowTex: THREE.Texture | null = null;
export function glowTex() {
  if (!_glowTex) _glowTex = Tex.makeGlow();
  return _glowTex;
}
let _blobTex: THREE.Texture | null = null;
export function blobTex() {
  if (!_blobTex) _blobTex = Tex.makeShadowBlob();
  return _blobTex;
}

// 假接触阴影贴片 (径向黑渐变, 不写深度, 铺在承接面上方一丝丝)
export function blobShadow(size: number, x: number, y: number, z: number, opacity: number, ry = 0) {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshBasicMaterial({ map: blobTex(), transparent: true, opacity, depthWrite: false })
  );
  m.rotation.set(-Math.PI / 2, 0, ry);
  m.position.set(x, y, z);
  return m;
}

// 灯光泛光贴片 (加色混合), 灯笼的"光晕"全靠它, 无需后期 Bloom
export function glowSprite(scale: number, color: string, opacity: number) {
  const s = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTex(),
      color,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  s.scale.setScalar(scale);
  return s;
}

// 纹理克隆 (共享底层图像, 独立 repeat/rotation), 并同步默认过滤参数
export function texVariant(tex: THREE.Texture, repeatX: number, repeatY: number, rotY = 0) {
  const t = tex.clone();
  t.needsUpdate = true;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeatX, repeatY);
  if (rotY) {
    t.center.set(0.5, 0.5);
    t.rotation = rotY;
  }
  return t;
}

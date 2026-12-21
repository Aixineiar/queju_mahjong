// ============================================================
// scene/dispose-scene.ts — 场景级资源释放编排 (V-07)
// ------------------------------------------------------------
// 单次装配下资源不累积, 这里补齐结构性释放链路:
//   resize 监听 → 后期管线 RT/材质 → 环境贴图(占位/PMREM) → 场景材质库 →
//   场景树自有几何/材质 → 牌工厂共享几何/材质 + Tex 缓存。
// 与 TileFactory.dispose() 配合: 共享工厂几何/材质以工厂释放为准, 遍历只兜底场景自有对象。
// ============================================================
import * as THREE from 'three';
import { sceneRefs } from '../state/scene-refs.ts';
import { TileFactory } from '../tile-factory.ts';
import { disposeViewportResize } from './init.ts';
import { disposeRenderPipeline } from './env/fx.ts';
import { disposeEnvironmentTextures } from './environment.ts';
import { disposeMaterials } from './env/materials.ts';

/** 释放当前场景的全部 GPU/内存资源 (场景销毁/重装配用); 收尾清空场景引用。 */
export function disposeScene(): void {
  // 1) 停止事件监听与后期管线
  disposeViewportResize();
  disposeRenderPipeline();

  // 2) 环境贴图 (占位 DataTexture / PMREM 输出纹理)
  disposeEnvironmentTextures();

  // 3) 场景材质库 (M 持有材质 + 克隆贴图)
  disposeMaterials();

  // 4) 遍历场景树: 释放自有几何; 材质兜底释放 (共享工厂材质由 TileFactory 统一释放)。
  const scene = sceneRefs.scene;
  if (scene) {
    const sharedGeos = new Set<THREE.BufferGeometry | undefined>([
      TileFactory.geo ?? undefined,
      TileFactory.renderGeo ?? undefined,
      TileFactory.backGeo ?? undefined,
    ]);
    scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      const geo = mesh.geometry as THREE.BufferGeometry | undefined;
      if (geo && !sharedGeos.has(geo)) geo.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) {
        for (const m of mat) m.dispose();
      } else if (mat) {
        mat.dispose();
      }
    });
  }

  // 5) 牌工厂共享几何/材质 + Tex 缓存 (face textures / common caches)
  TileFactory.dispose();

  // 6) 清空场景引用
  sceneRefs.scene = null;
  sceneRefs.camera = null;
  sceneRefs.renderer = null;
  sceneRefs.controls = null;
  sceneRefs.seatPivot = null;
  sceneRefs.wallGroup = null;
  sceneRefs.wallMesh = null;
  sceneRefs.wallRecords = [];
  sceneRefs.wallBackRecords = [];
  sceneRefs.wallCursor = 0;
  sceneRefs.wallBackCursor = 0;
  sceneRefs.diceMeshes = [];
  sceneRefs.diceBodies = [];
  sceneRefs.lights = null;
  sceneRefs.dealerMark = null;
  sceneRefs._diceActive = false;
}

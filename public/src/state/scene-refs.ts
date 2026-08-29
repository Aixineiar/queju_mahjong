// ============================================================
// state/scene-refs.ts — Three.js 场景 + 牌墙 + 骰子引用
// ============================================================
// 持有所有 Three.js 场景对象的引用, 以及牌墙与骰子的 mesh/body 集合.
// 这些字段在 scene / board / main 中读写.
import type * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type * as CANNON from '../physics.ts';
import type { WallRecord } from '../wall-positions.ts';

interface TableRefs {
  feltMat: THREE.MeshStandardMaterial;
}

interface LightsRefs {
  key: THREE.Light;
  fill: THREE.Light;
  rim: THREE.Light;
  spot: THREE.SpotLight;
  amb: THREE.AmbientLight;
}

export interface SceneRefs {
  scene: THREE.Scene | null;
  camera: THREE.PerspectiveCamera | null;
  renderer: THREE.WebGLRenderer | null;
  controls: OrbitControls | null;
  seatPivot: THREE.Group | null;
  table: TableRefs | null;
  lights: LightsRefs | null;
  /** 庄家位标记 (buildSeatMarks 创建, setDealerMark 定位/显隐) */
  dealerMark: THREE.Group | null;
  diceMeshes: THREE.Mesh[];
  diceBodies: CANNON.Body[];
  wallGroup: THREE.Group | null;
  /** P1-3 修复: 合并后的牌墙 mesh (单条 BufferGeometry), 136 张墙牌共 1 个 DrawCall */
  wallMesh: THREE.Mesh | null;
  /** 牌墙头 (正常摸牌顺序) 的记录数组 */
  wallRecords: WallRecord[];
  /** 牌墙尾 (杠后摸牌顺序) 的记录数组, 与 wallRecords 引用同一组 WallRecord 对象 */
  wallBackRecords: WallRecord[];
  wallCursor: number;
  wallBackCursor: number;
  // controls 空闲帧计数: 交互后 500ms 内才调用 update, 空闲时跳过阻尼计算
  _controlsDirty: boolean;
  _controlsIdle: number;
  // 骰子动画进行中标记: 主循环仅在动画期间做 mesh↔body 同步
  _diceActive: boolean;
}

export const sceneRefs: SceneRefs = {
  // === Three.js 核心 ===
  scene: null,
  camera: null,
  renderer: null,
  controls: null,
  seatPivot: null,
  table: null, // { feltMat }
  lights: null, // { key, fill, rim, spot, amb }
  dealerMark: null,

  // === 骰子 ===
  diceMeshes: [],
  diceBodies: [],

  // === 牌墙 ===
  wallGroup: null,
  wallMesh: null,
  wallRecords: [],
  wallBackRecords: [],
  wallCursor: 0,
  wallBackCursor: 0,

  // === 控制器帧计数 ===
  _controlsDirty: false,
  _controlsIdle: 0,

  // === 骰子动画标记 ===
  _diceActive: false,
};

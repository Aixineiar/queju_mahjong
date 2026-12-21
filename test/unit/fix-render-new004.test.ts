// ============================================================
// test/fix-render-new004.test.ts — NEW-004 专门竞态回归 (task-17)
// ------------------------------------------------------------
// 目标: 可重复地走通「reset 动画期间仍有延迟 take 事件」路径:
//   1) reset 开始: dissolveWallToMeshes() 拆墙 → wallMesh=null; board 清空 wallGroup=null
//   2) 动画期间延迟 takeWallRecord() → buildWallMesh() 在 wallGroup=null 时新建 mesh
//      → 旧实现会留下一个「脱离场景的 wallMesh」(下面显式断言 parent===null 以证明确实复现)
//   3) finalize: resetWallToCanonical(prebuild | null) 必须把 mesh 重新挂回 wallGroup/seatPivot
//      (R-FIX-01 加固: wall-ops.ts buildWallMesh 末尾 + resetWallToCanonical 预构建复用分支)
// 纯 Node: 仅提供 makeBack 所需的最小 canvas 2D stub, 不启动浏览器/不依赖 DOM 布局。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { TileFactory } from '../../public/src/tile-factory.ts';
import { sceneRefs } from '../../public/src/state/scene-refs.ts';
import {
  buildWallMesh,
  takeWallRecord,
  dissolveWallToMeshes,
  startWallPrebuild,
  resetWallToCanonical,
  getWallLayout,
  type WallPrebuild,
} from '../../public/src/wall-ops.ts';
import {
  generateWallPositions,
  generateWallBackPositions,
  type WallRecord,
} from '../../public/src/core/wall-positions.ts';

const FULL = 136;

/** 最小 canvas 2D stub: 只满足 TileFactory.init → Tex.makeBack() 的绘制调用 */
function installCanvasStub(): void {
  const gradient = { addColorStop() {} };
  const ctx: any = new Proxy(
    {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: '',
      textBaseline: '',
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
    },
    {
      get(target: any, prop: string) {
        if (prop in target) return target[prop];
        return () => {};
      },
      set(target: any, prop: string, val: any) {
        target[prop] = val;
        return true;
      },
    }
  );
  const g = globalThis as any;
  if (!g.document) {
    g.document = {
      createElement: (tag: string) => {
        assert.equal(tag, 'canvas');
        return { width: 0, height: 0, getContext: () => ctx };
      },
    };
  }
}

function keyOf(p: { x: number; y: number; z: number }): string {
  return `${Math.round(p.x * 1000)}_${Math.round(p.y * 1000)}_${Math.round(p.z * 1000)}`;
}

/** 建一个最小可用的场景/牌墙世界 (等价 initScene→buildWalls 的墙部分) */
function setupWallWorld(): void {
  installCanvasStub();
  TileFactory.init();
  sceneRefs.scene = new THREE.Scene();
  sceneRefs.seatPivot = new THREE.Group();
  sceneRefs.scene.add(sceneRefs.seatPivot);
  sceneRefs.wallGroup = new THREE.Group();
  sceneRefs.seatPivot.add(sceneRefs.wallGroup);
  sceneRefs.wallMesh = null;
  sceneRefs.wallRecords = generateWallPositions(FULL).map((p) => ({ ...p, taken: false }));
  const byKey = new Map<string, WallRecord>();
  for (const r of sceneRefs.wallRecords) byKey.set(keyOf(r), r);
  sceneRefs.wallBackRecords = generateWallBackPositions(FULL)
    .map((p) => byKey.get(keyOf(p))!)
    .filter(Boolean);
  sceneRefs.wallCursor = 0;
  sceneRefs.wallBackCursor = 0;
  buildWallMesh();
  const wm = (sceneRefs as { wallMesh: THREE.Mesh | null }).wallMesh;
  assert.ok(wm, '初始 buildWallMesh 应创建 wallMesh');
  assert.equal(wm.parent, sceneRefs.wallGroup, '初始 wallMesh 应挂在 wallGroup');
  assert.equal(sceneRefs.wallGroup.parent, sceneRefs.seatPivot, 'wallGroup 应挂在 seatPivot');
}

/** 模拟 board.resetBoard(true) 动画开始时的拆解 + 清空 wallGroup (board.ts:359-383) */
function startResetAnimation(): THREE.Mesh[] {
  const wallMeshes = dissolveWallToMeshes();
  assert.equal(sceneRefs.wallMesh, null, 'dissolve 后 wallMesh 应置 null');
  sceneRefs.seatPivot!.remove(sceneRefs.wallGroup!);
  sceneRefs.wallGroup = null;
  return wallMeshes;
}

/** 模拟 reset 动画期间「延迟到达的取牌/摸牌」事件: 会调 buildWallMesh() 而 wallGroup 仍为 null */
function delayedTakeDuringAnimation(): void {
  assert.equal(sceneRefs.wallGroup, null, '前置: 动画期间 wallGroup 已为 null');
  const rec = sceneRefs.wallRecords.find((r) => !r.taken)!;
  takeWallRecord(rec);
  assert.equal(rec.taken, true, '延迟 take 已标记 taken');
  assert.ok(sceneRefs.wallMesh, '延迟 take 触发的 buildWallMesh 创建了 mesh');
  // 旧实现的危险中间态: mesh 存在但没有父节点 (不在场景图中 → 画面无墙)
  assert.equal(sceneRefs.wallMesh.parent, null, '复现: 延迟 take 产生的 wallMesh 脱离场景 (parent===null)');
}

function assertWallRestored(wallMesh: THREE.Mesh, expectedGeometry?: THREE.BufferGeometry | null): void {
  const wallGroup = sceneRefs.wallGroup!;
  const geo = wallMesh.geometry;
  assert.ok(wallGroup, 'finalize 后 wallGroup 应存在');
  assert.equal(wallGroup.parent, sceneRefs.seatPivot, 'wallGroup 应挂在 seatPivot');
  assert.equal(wallMesh.parent, wallGroup, 'NEW-004: wallMesh 必须重新挂回 wallGroup (不能停在脱离状态)');
  assert.ok(sceneRefs.seatPivot!.children.includes(wallGroup), 'wallGroup 在 seatPivot.children 中');
  assert.ok(wallGroup.children.includes(wallMesh), 'wallMesh 在 wallGroup.children 中');
  assert.equal(wallMesh.visible, true, '牌墙可见');
  assert.equal(
    wallMesh.material instanceof Array ? wallMesh.material.length : 1,
    2,
    '牌墙 2 个材质 [sideMat, backMat]'
  );
  assert.equal(geo.groups.length, 2, '牌墙 2 个材质组');
  assert.deepEqual(
    geo.groups.map((g) => g.materialIndex),
    [0, 1],
    'group 材质索引 0/1'
  );
  const layout = getWallLayout(TileFactory.geo!);
  assert.equal(geo.groups[0].count, FULL * layout.sideVerts, 'group0 = 136 张牌侧面顶点');
  assert.equal(geo.groups[1].start, layout.sideTotal, 'group1 起点 = 固定背面段偏移');
  assert.equal(geo.groups[1].count, FULL * layout.backVerts, 'group1 = 136 张牌背面顶点');
  assert.equal(geo.drawRange.count, FULL * layout.vpt, 'drawRange 覆盖 136 张牌');
  assert.equal(sceneRefs.wallRecords.length, FULL, 'wallRecords 恢复 136');
  assert.equal(sceneRefs.wallBackRecords.length, FULL, 'wallBackRecords 恢复 136');
  assert.ok(
    sceneRefs.wallRecords.every((r) => !r.taken),
    '全部墙牌未取'
  );
  assert.ok(
    sceneRefs.wallRecords.every((r) => sceneRefs.wallBackRecords.includes(r)),
    '头尾记录是同一批对象 (置换)'
  );
  if (expectedGeometry) assert.equal(geo, expectedGeometry, '采用预构建 geometry (未走同步重建)');
}

function waitPrebuildDone(p: WallPrebuild): Promise<void> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const poll = () => {
      if (p.done) return resolve();
      if (Date.now() - t0 > 10000) return reject(new Error('startWallPrebuild 超时未完成'));
      setTimeout(poll, 1);
    };
    poll();
  });
}

function cleanupWallWorld(): void {
  try {
    TileFactory.dispose();
  } catch {
    /* 忽略 stub 环境下的释放异常 */
  }
  sceneRefs.wallMesh = null;
  sceneRefs.wallGroup = null;
  sceneRefs.wallRecords = [];
  sceneRefs.wallBackRecords = [];
  sceneRefs.seatPivot = null;
  sceneRefs.scene = null;
}

test('NEW-004: reset 动画中延迟 take 产生脱离 wallMesh → finalize 预构建路径必须重新挂回', async () => {
  setupWallWorld();
  try {
    const oldMesh = sceneRefs.wallMesh!;
    startResetAnimation();
    delayedTakeDuringAnimation();
    const detachedMesh = sceneRefs.wallMesh!;
    assert.notEqual(detachedMesh, oldMesh, 'dissolve 后延迟 take 重建了新的 wallMesh');
    assert.equal(oldMesh.parent, null, '旧合并 mesh 已被移出场景');

    const prebuild = startWallPrebuild();
    await waitPrebuildDone(prebuild);
    assert.ok(prebuild.geometry, '预构建几何应完成');
    const prebuiltGeo = prebuild.geometry;

    resetWallToCanonical(prebuild);
    assertWallRestored(sceneRefs.wallMesh!, prebuiltGeo);
    assert.equal(prebuild.geometry, null, '预构建几何所有权移交后置空');
    assert.equal(sceneRefs.wallMesh!.castShadow, true, '桌面端墙 mesh 投阴影标记保留');
    assert.equal(sceneRefs.wallMesh!.receiveShadow, true, '桌面端墙 mesh 接收阴影标记保留');
  } finally {
    cleanupWallWorld();
  }
});

test('NEW-004: 未完成预构建回退同步重建 (resetWallToCanonical(null)) 同样恢复挂回', () => {
  setupWallWorld();
  try {
    startResetAnimation();
    delayedTakeDuringAnimation();
    resetWallToCanonical(null);
    assertWallRestored(sceneRefs.wallMesh!);
    assert.equal(sceneRefs.wallMesh!.castShadow, true);
  } finally {
    cleanupWallWorld();
  }
});

test('NEW-004: buildWallMesh 在 wallGroup 存在时总会保证 mesh 在组内 (重复重建不脱挂)', () => {
  setupWallWorld();
  try {
    const mesh = sceneRefs.wallMesh!;
    // 人为脱挂 (模拟其它路径 remove), 再重建 → 应自动挂回
    sceneRefs.wallGroup!.remove(mesh);
    assert.equal(mesh.parent, null);
    buildWallMesh();
    assert.equal(sceneRefs.wallMesh, mesh);
    assert.equal(mesh.parent, sceneRefs.wallGroup, 'buildWallMesh 末尾的 reattach 守卫生效');
    // 正常继续取牌多张仍保持挂载/2 组
    for (let i = 0; i < 5; i++) {
      const rec = sceneRefs.wallRecords.find((r) => !r.taken)!;
      takeWallRecord(rec);
      assert.equal(sceneRefs.wallMesh!.parent, sceneRefs.wallGroup, '取牌重建后仍挂载');
      assert.equal(sceneRefs.wallMesh!.geometry.groups.length, 2);
    }
  } finally {
    cleanupWallWorld();
  }
});

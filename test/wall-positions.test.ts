// ============================================================
// test/wall-positions.test.ts — 牌墙位置生成回归验证
// ============================================================
// 覆盖曾经最隐蔽的一个缺陷: generateWallBackPositions 用 `c += 2` 步进且每次推进
// 两列, 而 perSide 是奇数 (17), 于是越出最后一列生成了"第 17 列"这个不存在的位置。
// 后果: 136 条背面记录里只有 130 条能对上正面位置, wallBackRecords 少 6 条;
// 再被 scene.ts 按 /4 切分时得到 32.5 这种小数步长, arr[32.5] 取到 undefined 又
// 原样写回数组。表现是约 3/4 的局面里每次杠的补牌都从桌面中心凭空冒出、
// 牌墙视觉上永不减少 —— 只在部分骰子点数下出现, 极难复现。
//
// 核心不变量: 两份生成器必须产出【完全相同的位置集合】(互为排列), 因为
// wallRecords 与 wallBackRecords 引用同一批 WallRecord 对象, 靠位置键匹配。
// 运行: node --test test/wall-positions.test.ts
// ------------------------------------------------------------
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateWallPositions, generateWallBackPositions } from '../public/src/wall-positions.ts';
import { CFG } from '../public/src/constants.ts';

const FULL = CFG.wall.perSide * CFG.wall.layers * 4; // 136
const posKey = (p: { x: number; y: number; z: number }) =>
  `${Math.round(p.x * 1000)}_${Math.round(p.y * 1000)}_${Math.round(p.z * 1000)}`;

test('牌墙: 正面位置数量与唯一性', () => {
  const front = generateWallPositions(FULL);
  assert.equal(front.length, FULL, '正面位置应为完整牌墙数');
  assert.equal(new Set(front.map(posKey)).size, FULL, '正面位置不应有重复坐标');
});

test('牌墙: 背面位置数量与唯一性', () => {
  const back = generateWallBackPositions(FULL);
  assert.equal(back.length, FULL, '背面位置应为完整牌墙数');
  assert.equal(new Set(back.map(posKey)).size, FULL, '背面位置不应有重复坐标');
});

test('牌墙: 背面与正面是彼此的排列 (缺失/幻影位置均为 0)', () => {
  const front = generateWallPositions(FULL);
  const back = generateWallBackPositions(FULL);
  const frontSet = new Set(front.map(posKey));
  const backSet = new Set(back.map(posKey));

  const missing = [...frontSet].filter((k) => !backSet.has(k));
  const phantom = [...backSet].filter((k) => !frontSet.has(k));

  assert.deepEqual(missing, [], '背面不得缺失任何正面位置');
  assert.deepEqual(phantom, [], '背面不得生成正面不存在的位置');
});

test('牌墙: 背面长度能被 4 整除 (scene.ts 按 /4 切分重排)', () => {
  const back = generateWallBackPositions(FULL);
  // scene.ts setWallStart 用 length/4 作为每面步长; 不能整除会产生小数下标,
  // 取到 undefined 后写回数组, 让杠后补牌退化成桌面中心冒出。
  assert.equal(back.length % 4, 0, '背面记录数必须能被 4 整除');
});

test('牌墙: 四种起始面重排后都不产生空洞', () => {
  const back = generateWallBackPositions(FULL);
  const perSide = Math.ceil(back.length / 4);
  for (let startSide = 0; startSide < 4; startSide++) {
    const out: unknown[] = [];
    for (let si = 0; si < 4; si++) {
      const srcSide = (startSide + 3 - si) % 4;
      const srcStart = srcSide * perSide;
      for (let i = 0; i < perSide; i++) {
        const rec = back[srcStart + i];
        if (rec) out.push(rec);
      }
    }
    assert.equal(out.length, back.length, `startSide=${startSide} 重排后长度应保持不变`);
    assert.ok(
      out.every((r) => r !== undefined),
      `startSide=${startSide} 重排结果不应含 undefined`
    );
  }
});

test('牌墙: 每张牌都有上下两层 (layer 分布正确)', () => {
  const front = generateWallPositions(FULL);
  const layers = new Map<number, number>();
  for (const p of front) layers.set(p.layer, (layers.get(p.layer) || 0) + 1);
  assert.equal(layers.size, CFG.wall.layers, '层数应与配置一致');
  for (const [layer, count] of layers) {
    assert.equal(count, FULL / CFG.wall.layers, `第 ${layer} 层应有半数牌`);
  }
});

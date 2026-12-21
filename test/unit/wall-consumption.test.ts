// ============================================================
// test/wall-consumption.test.ts — 客户端牌墙口径与服务端对齐
// ------------------------------------------------------------
// 骰子点数只决定视觉起点, 不能让客户端少几张可取的牌。本用例直接驱动
// setWallStart + popWallTile: 任意庄家/点数组合下连续取满 136 张都必须
// 返回真实记录 (fallback 会返回桌心坐标), 且每张坐标唯一 —— 这正是
// "牌局末尾从桌心冒牌 / 3D 牌墙比 UI 余牌少" 的回归断言。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sceneRefs } from '../../public/src/state/scene-refs.ts';
import { setWallStart, popWallTile, popWallTileBack } from '../../public/src/scene/wall-view.ts';
import { LAYER_Y } from '../../public/src/constants.ts';
import type { WallRecord } from '../../public/src/core/wall-positions.ts';

const FULL = 136;
const FALLBACK_Y = LAYER_Y[0] + 1;

function seedRecords(): WallRecord[] {
  // 用不同 x 标记每张记录, 便于断言"取到的是真实记录而不是桌心兜底"
  return Array.from({ length: FULL }, (_, i) => ({ x: i + 1, y: 0, z: 0, rotY: 0, taken: false }) as WallRecord);
}

function install(records: WallRecord[]): void {
  sceneRefs.wallRecords = records;
  // 背面记录必须是同一批对象的排列 (引用共享, taken 双向同步)
  sceneRefs.wallBackRecords = records.slice().reverse();
  sceneRefs.wallCursor = 0;
  sceneRefs.wallBackCursor = 0;
  sceneRefs.wallMesh = null;
  sceneRefs.wallGroup = null;
}

test('牌墙: 任意庄家/骰子点数下连续 136 次 popWallTile 均无 fallback', () => {
  for (let dealer = 0; dealer < 4; dealer++) {
    for (let diceMin = 1; diceMin <= 6; diceMin++) {
      for (let b = 1; b <= 6; b++) {
        const records = seedRecords();
        install(records);
        setWallStart(dealer, diceMin + b, diceMin);

        assert.equal(sceneRefs.wallCursor, 0, 'wallCursor 语义应为"已取数", 起点 0');
        assert.equal(
          records.filter((r) => r.taken).length,
          0,
          `dealer=${dealer} diceMin=${diceMin} 时不得把跳过段标记为已取`
        );

        const seen = new Set<number>();
        let fallbacks = 0;
        for (let i = 0; i < FULL; i++) {
          const p = popWallTile();
          if (p.x === 0 && p.y === FALLBACK_Y && p.z === 0) fallbacks++;
          else {
            assert.ok(!seen.has(p.x), `第 ${i} 次取牌出现重复坐标 x=${p.x}`);
            seen.add(p.x);
          }
        }
        assert.equal(fallbacks, 0, `dealer=${dealer} diceMin=${diceMin} sum=${diceMin + b} 时出现桌心兜底`);
        assert.equal(seen.size, FULL, '应取满 136 张不同牌位');
        assert.equal(records.filter((r) => !r.taken).length, 0, '取满后不应有未取记录');
      }
    }
  }
});

test('牌墙: 骰子留作牌尾的牌排在队尾 (最后才被摸到)', () => {
  const records = seedRecords();
  install(records);
  setWallStart(0, 7, 3); // skipTiles = 6, 起始面 = (0+7-1)%4 = 2
  const startSide = (0 + 7 - 1) % 4;
  const base = startSide * 34;
  const expectedTail = Array.from({ length: 6 }, (_, i) => base + i + 1);
  const tail = sceneRefs.wallRecords.slice(-6).map((r) => r.x);
  assert.deepEqual(tail, expectedTail, '被骰子跳过的 6 张应原顺序移到数组末尾 (作为牌尾)');
  const firstPopped = popWallTile();
  assert.equal(firstPopped.x, base + 7, '第一张应取起始面跳过段之后的那张');
});

test('牌墙: 杠后补牌从牌尾取, 与正序取牌共用 taken 标记不重复', () => {
  const records = seedRecords();
  install(records);
  setWallStart(0, 5, 2); // skipTiles = 4

  const front = popWallTile();
  const back = popWallTileBack();
  assert.notEqual(front.x, back.x, '正序与杠后补牌不得取到同一张');
  assert.equal(records.filter((r) => r.taken).length, 2);

  // 继续把前后两侧都取空, 总数不得超过 136
  let total = 2;
  for (; total < FULL; total++) {
    const p = total % 3 === 0 ? popWallTileBack() : popWallTile();
    if (p.x === 0 && p.y === FALLBACK_Y) break;
  }
  assert.equal(total, FULL, '头尾两侧合计应恰好取满 136 张, 无重复无缺口');
});

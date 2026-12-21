// ============================================================
// test/self-options.test.ts — 听牌枚举收敛 + AI 提示开关
// ------------------------------------------------------------
// "打哪张能听什么"只能有一份实现 (提示/AI 出牌/AI 决策共用
// lib/self-options.enumerateDiscardWaits), 否则三处会悄悄漂移:
//   - 人类提示: computeSelfOptionsPure(默认 wantHints=true)
//   - 单机 AI:  wantHints=false 跳过枚举, 出牌策略直接用 enumerateDiscardWaits
// visibleCounts 的语义: 传入的是「我手牌之外」的可见牌计数 (弃牌 + 全部副露),
// tenpai 内部会再减去我的暗手牌。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { enumerateDiscardWaits, computeSelfOptionsPure } from '../../lib/self-options.ts';
import type { Tile, Meld } from '../../lib/mahjong.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

let _id = 0;
const T = (type: string, value: number | string): Tile => ({ id: _id++, type, value }) as unknown as Tile;

/** 四副面子 + 单张白板 = 13 张听白板 */
function tenpai13(): Tile[] {
  return [
    T('wan', 1),
    T('wan', 2),
    T('wan', 3),
    T('wan', 4),
    T('wan', 5),
    T('wan', 6),
    T('wan', 7),
    T('wan', 8),
    T('wan', 9),
    T('tong', 1),
    T('tong', 2),
    T('tong', 3),
    T('feng', '白'),
  ];
}

test('enumerateDiscardWaits: 14 张手牌给出"打 X 听 Y"的全部候选', () => {
  const hand = [...tenpai13(), T('tong', 5)];
  const entries = enumerateDiscardWaits(hand, []);
  assert.ok(entries.length >= 1, '应至少有一个入听弃牌');
  for (const e of entries) {
    assert.ok(e.waits.length > 0);
    assert.ok(hand.includes(e.tile), '返回的牌必须是手牌中的真实对象');
  }
  // 打掉孤张 tong5 → 听白板 (与其等价的还有打白板听 tong5)
  const discardTong5 = entries.find((e) => e.tile.type === 'tong' && e.tile.value === 5);
  assert.ok(discardTong5, '打孤张 tong5 应入听');
  assert.deepEqual(
    discardTong5!.waits.map((w) => `${w.type}|${w.value}`),
    ['feng|白']
  );
});

test('enumerateDiscardWaits: 同牌型只枚举一次 (按 tileKey 去重)', () => {
  // 手里两张相同的 tong5: 打哪一张听牌面完全相同, 候选不应重复
  const hand = [...tenpai13().slice(0, 12), T('tong', 5), T('tong', 5)];
  const entries = enumerateDiscardWaits(hand, []);
  const tong5 = entries.filter((e) => e.tile.type === 'tong' && e.tile.value === 5);
  assert.ok(tong5.length <= 1, '相同牌型不应重复列出');
});

test('enumerateDiscardWaits: 手牌长度与副露不匹配时返回空 (不抛异常)', () => {
  assert.deepEqual(enumerateDiscardWaits(tenpai13(), []), [], '13 张不是"已摸牌"状态');
  assert.deepEqual(enumerateDiscardWaits([], []), []);
  const meld = { kind: 'pong', tiles: [T('wan', 1), T('wan', 1), T('wan', 1)], fromSeat: 1 } as unknown as Meld;
  // 1 副露时已摸牌应为 11 张; 14 张不匹配 → 空
  assert.deepEqual(enumerateDiscardWaits([...tenpai13(), T('tong', 5)], [meld]), []);
});

test('computeSelfOptionsPure: wantHints=false 只跳过提示, 其余选项不变', () => {
  const hand = [...tenpai13(), T('tong', 5)];
  const withHints = computeSelfOptionsPure(hand, []);
  const noHints = computeSelfOptionsPure(hand, [], { wantHints: false });
  assert.ok(withHints.tenpaiHints && withHints.tenpaiHints.length > 0, '默认应给提示');
  assert.equal(noHints.tenpaiHints, null, 'AI 路径不应枚举提示');
  assert.equal(noHints.canWin, withHints.canWin);
  assert.deepEqual(noHints.ckong, withHints.ckong);
  assert.deepEqual(noHints.addKong, withHints.addKong);
});

test('computeSelfOptionsPure: 13 张听牌手牌给出整手 waits (discard=null)', () => {
  const opts = computeSelfOptionsPure(tenpai13(), []);
  assert.ok(opts.tenpaiHints);
  assert.equal(opts.tenpaiHints!.length, 1);
  assert.equal(opts.tenpaiHints![0].discard, null);
  assert.deepEqual(
    opts.tenpaiHints![0].waits.map((w) => `${w.type}|${w.value}`),
    ['feng|白']
  );
});

test('computeSelfOptionsPure: visibleCounts 扣除场上可见牌 (绝张不再提示)', () => {
  // 白板 4 张全部可见: 我手里 1 张 + 场上 3 张 → 剩余 0
  const visible = { 'feng|白': 3 };
  const opts = computeSelfOptionsPure(tenpai13(), [], { visibleCounts: visible });
  assert.equal(opts.tenpaiHints, null, '绝张不应再出现在听牌提示里');
  // 场上只可见 2 张时仍有 1 张可胡
  const opts2 = computeSelfOptionsPure(tenpai13(), [], { visibleCounts: { 'feng|白': 2 } });
  assert.ok(opts2.tenpaiHints, '仍有剩余张数时应继续提示');
});

test('单机 AI 复用同一份听牌枚举 (源码级: 不再自建 tenpai 循环)', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'public', 'src', 'single-player', 'engine.ts'), 'utf8');
  assert.ok(src.includes('enumerateDiscardWaits'), 'AI 出牌策略应调用共享枚举');
  assert.ok(!src.includes('tenpai(tryHand'), '不应再保留第三份"逐张弃牌 → tenpai"循环');
  assert.ok(src.includes('wantHints: false'), 'AI 决策应关闭听牌提示');
  assert.ok(src.includes('wantsHints'), 'AI 座位应通过 host.wantsHints 跳过提示枚举');

  // 行为侧: '/lib/*.ts' 绝对导入需要解析钩子, 用动态 import 在钩子注册后加载
  await import('../../scripts/lib/lib-resolver.mjs');
  const { aiPickDiscard } = await import('../../public/src/single-player/engine.ts');
  const hand = [...tenpai13(), T('tong', 5)];
  const picked = aiPickDiscard(hand, []);
  const candidates = enumerateDiscardWaits(hand, []);
  assert.ok(
    candidates.some((c) => c.tile.type === picked.type && c.tile.value === picked.value),
    'AI 选出的弃牌应来自共享枚举的入听候选'
  );
});

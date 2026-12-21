// ============================================================
// test/fix-review-frontend.test.ts — 前端审查发现 (U-01~U-14) 纯函数回归单测
// ------------------------------------------------------------
// Q-10: 把可纯函数化的高风险客户端逻辑 (seq 去重、断线队列、载荷守卫、
// RESTART_PROGRESS 兜底、副露幂等键) 抽在 public/src/core/net-guard.ts,
// 本文件在 Node 直接 import, 人为注入畸形载荷做回归拦截。
// 这些函数不依赖 DOM / WebSocket / 任何状态模块, 可离线跑。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseServerMessage,
  asInteger,
  asSeat,
  asArray,
  isValidSeq,
  classifySeq,
  createPendingSend,
  enqueuePendingSend,
  drainPendingSend,
  resolveRestartProgress,
  meldGroupKey,
  hasMeldGroup,
} from '../../public/src/core/net-guard.ts';

// ---------------- parseServerMessage (U-01) ----------------

test('parseServerMessage: 非字符串帧 → non-string, 不抛异常', () => {
  for (const bad of [null, undefined, 42, true, {}, [1, 2]]) {
    const r = parseServerMessage(bad);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'non-string');
    assert.equal(r.msg, null);
  }
});

test('parseServerMessage: 非法 JSON → invalid-json', () => {
  const r = parseServerMessage('{oops');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'invalid-json');
});

test('parseServerMessage: 数组 / JSON null → non-object', () => {
  assert.equal(parseServerMessage('[1,2,3]').reason, 'non-object');
  assert.equal(parseServerMessage('null').reason, 'non-object');
});

test('parseServerMessage: 合法对象 → ok 且载荷可读', () => {
  const r = parseServerMessage('{"type":"WELCOME","yourSeat":2}');
  assert.equal(r.ok, true);
  assert.equal(r.msg?.type, 'WELCOME');
  assert.equal(r.msg?.yourSeat, 2);
});

// ---------------- 载荷守卫 (U-03) ----------------

test('asInteger: 有限整数且在区间内才通过, 浮点/字符串/越界/NaN/Infinity 均拒绝', () => {
  assert.equal(asInteger(3), 3);
  assert.equal(asInteger(0, 0, 4), 0);
  assert.equal(asInteger(4, 0, 4), 4);
  assert.equal(asInteger(3.5), undefined);
  assert.equal(asInteger(-1, 0, 4), undefined);
  assert.equal(asInteger(5, 0, 4), undefined);
  assert.equal(asInteger('3'), undefined);
  assert.equal(asInteger(Number.NaN), undefined);
  assert.equal(asInteger(Number.POSITIVE_INFINITY), undefined);
});

test('asSeat: 0..3 合法, 其余 undefined', () => {
  for (const s of [0, 1, 2, 3]) assert.equal(asSeat(s), s);
  for (const s of [-1, 4, 2.5, '1', null, NaN]) assert.equal(asSeat(s), undefined);
});

test('asArray: 非数组返回空数组, 数组原样返回', () => {
  assert.deepEqual(asArray(null), []);
  assert.deepEqual(asArray(undefined), []);
  assert.deepEqual(asArray('x'), []);
  const arr = [{ a: 1 }];
  assert.equal(asArray(arr), arr);
});

test('isValidSeq: 有限非负整数才算合法序号', () => {
  assert.equal(isValidSeq(0), true);
  assert.equal(isValidSeq(12), true);
  assert.equal(isValidSeq(-1), false);
  assert.equal(isValidSeq(1.5), false);
  assert.equal(isValidSeq('2'), false);
  assert.equal(isValidSeq(null), false);
});

// ---------------- seq 分类 (U-06) ----------------

test('classifySeq: 未建立锚点 (lastSeq<0) 时任何合法 seq 都算 fresh', () => {
  assert.equal(classifySeq(-1, 5), 'fresh');
  assert.equal(classifySeq(-2, 0), 'fresh');
});

test('classifySeq: 协议未带合法 seq → none, 不做重放检测', () => {
  assert.equal(classifySeq(3, undefined), 'none');
  assert.equal(classifySeq(3, 'x'), 'none');
  assert.equal(classifySeq(3, -1), 'none');
});

test('classifySeq: 相等=duplicate, 回退=stale, 连续=fresh, 跳号=gap', () => {
  assert.equal(classifySeq(3, 3), 'duplicate');
  assert.equal(classifySeq(3, 2), 'stale');
  assert.equal(classifySeq(3, 4), 'fresh');
  assert.equal(classifySeq(3, 5), 'gap');
  assert.equal(classifySeq(3, 10), 'gap');
});

// ---------------- 断线待发队列 (U-02) ----------------

test('createPendingSend: 默认容量 32, 空队列无丢弃', () => {
  const q = createPendingSend();
  assert.equal(q.capacity, 32);
  assert.deepEqual(q.messages, []);
  assert.equal(q.dropped, 0);
});

test('enqueuePendingSend: 入队追加; 超容量淘汰最旧一条并计 dropped', () => {
  let q = createPendingSend(3);
  q = enqueuePendingSend(q, { seq: 1 });
  q = enqueuePendingSend(q, { seq: 2 });
  assert.deepEqual(
    q.messages.map((m) => m.seq),
    [1, 2]
  );
  assert.equal(q.dropped, 0);
  q = enqueuePendingSend(q, { seq: 3 });
  q = enqueuePendingSend(q, { seq: 4 });
  // 容量 3: 最旧的 seq=1 被淘汰, 保留 2/3/4
  assert.deepEqual(
    q.messages.map((m) => m.seq),
    [2, 3, 4]
  );
  assert.equal(q.dropped, 1);
});

test('enqueuePendingSend: 纯函数, 不改入参队列', () => {
  const q = createPendingSend(2);
  const next = enqueuePendingSend(q, { seq: 1 });
  assert.deepEqual(q.messages, []);
  assert.deepEqual(next.messages, [{ seq: 1 }]);
});

test('drainPendingSend: 取出全部积压消息并清空队列', () => {
  let q = createPendingSend();
  q = enqueuePendingSend(q, { seq: 1 });
  q = enqueuePendingSend(q, { seq: 2 });
  const { messages, queue } = drainPendingSend(q);
  assert.deepEqual(
    messages.map((m) => m.seq),
    [1, 2]
  );
  assert.deepEqual(queue.messages, []);
  // 原队列不被改动
  assert.deepEqual(
    q.messages.map((m) => m.seq),
    [1, 2]
  );
});

// ---------------- RESTART_PROGRESS 兜底 (U-04) ----------------

test('resolveRestartProgress: ready 缺失/非数组 → 空席; total 缺失/非有限 → 0, 不编造进度', () => {
  const a = resolveRestartProgress({}, 0);
  assert.deepEqual(a.ready, []);
  assert.equal(a.total, 0);
  assert.equal(a.includesMine, false);

  const b = resolveRestartProgress({ ready: 'not-array', total: 'x' }, 0);
  assert.deepEqual(b.ready, []);
  assert.equal(b.total, 0);
});

test('resolveRestartProgress: 非法座位项被剔除; 合法 ready/total 与 includesMine 正确', () => {
  const p = resolveRestartProgress({ ready: [0, 2, 9, 'x', -1], total: 4 }, 0);
  assert.deepEqual(p.ready, [0, 2]);
  assert.equal(p.total, 4);
  assert.equal(p.includesMine, true);

  const q = resolveRestartProgress({ ready: [1, 3], total: 4 }, 0);
  assert.equal(q.includesMine, false);
});

test('resolveRestartProgress: mySeat<0 时 includesMine 恒 false', () => {
  const p = resolveRestartProgress({ ready: [0], total: 4 }, -1);
  assert.equal(p.includesMine, false);
});

// ---------------- 副露幂等键 (U-14) ----------------

test('meldGroupKey: 同 seat+meldIdx 同键; meldIdx 缺失退化为空串键', () => {
  assert.equal(meldGroupKey(1, 2), '1:2');
  assert.equal(meldGroupKey(1, undefined), '1:');
  assert.equal(meldGroupKey(1, 'x'), '1:');
});

test('hasMeldGroup: 重复 seat+meldIdx 识别为已存在; 不同 meldIdx 不重复', () => {
  const groups = [
    { meldIdx: 0, objs: [] },
    { meldIdx: 1, objs: [] },
  ];
  assert.equal(hasMeldGroup(groups, 2, 0), true);
  assert.equal(hasMeldGroup(groups, 2, 1), true);
  assert.equal(hasMeldGroup(groups, 2, 2), false);
});

test('hasMeldGroup: 非数组 groups → false, 不抛异常', () => {
  assert.equal(hasMeldGroup(null as unknown as Array<Record<string, unknown>>, 0, 0), false);
  assert.equal(hasMeldGroup(undefined as unknown as Array<Record<string, unknown>>, 0, 0), false);
});

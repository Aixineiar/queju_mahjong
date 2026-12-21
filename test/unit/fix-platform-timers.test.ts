// ============================================================
// test/fix-platform-timers.test.ts — PERF-04 server/timers.ts 自动代打定时器回归
// ------------------------------------------------------------
// 用可控假定时器 (stub global setTimeout/clearTimeout) 验证:
//   - scheduleActionTimer: 出牌超时自动摸切/摸牌已被取走时随机回退/过期 token/状态漂移/空手牌不动作
//   - scheduleDiceTimer: 投骰超时自动代投/非 DICE/游标越界/过期 token/座位不匹配不动作
//   - scheduleDealTimer: 发牌超时自动开始/非 DEAL/过期 token 不动作
//   - clearDiceTimer / clearAutoTimers: 真取消句柄并使旧回调失效
// 不等待真实 30–60s 定时; 断言注册延时与真实回调行为。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.LOG_LEVEL = 'error';
process.env.NODE_ENV = 'development'; // 确保 scheduler TEST_MODE=false, 走真实定时分支 (Node test runner 可能预设 NODE_ENV=test)
const { createAutoTimers } = await import('../../server/timers.ts');
const { TIMING } = await import('../../server/scheduler.ts');
const { PHASE, DICE_ORDER } = await import('../../public/proto/protocol.mjs');

interface FakeTimer {
  id: number;
  ms: number;
  fn: () => void;
  cleared: boolean;
}

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

function makeFakeTimers() {
  const timers: FakeTimer[] = [];
  let nextId = 1;
  (globalThis as unknown as { setTimeout: unknown }).setTimeout = (fn: () => void, ms?: number) => {
    const t: FakeTimer = { id: nextId++, ms: Number(ms), fn, cleared: false };
    timers.push(t);
    return t as unknown as NodeJS.Timeout;
  };
  (globalThis as unknown as { clearTimeout: unknown }).clearTimeout = (handle: unknown) => {
    if (handle && typeof handle === 'object' && 'cleared' in handle) (handle as FakeTimer).cleared = true;
  };
  const restore = () => {
    (globalThis as unknown as { setTimeout: unknown }).setTimeout = realSetTimeout;
    (globalThis as unknown as { clearTimeout: unknown }).clearTimeout = realClearTimeout;
  };
  return { timers, restore };
}

function makeCore(overrides: Record<string, unknown> = {}) {
  const calls = {
    discards: [] as Array<{ seat: number; tile: any; auto: boolean }>,
    rolls: [] as number[],
    deals: [] as Array<{ dealer: number; auto: boolean }>,
  };
  const core = {
    gameOver: false,
    phase: PHASE.PLAY,
    currentTurn: 0,
    dealer: 0,
    diceCursor: 0,
    hands: [[{ id: 'a' }, { id: 'drawn' }, { id: 'c' }], [], [], []] as Array<Array<{ id: string }>>,
    lastDrawnTileId: ['drawn', null, null, null] as Array<string | null>,
    performDiscard(seat: number, tile: unknown, auto: boolean) {
      calls.discards.push({ seat, tile, auto });
    },
    rollDiceFor(seat: number) {
      calls.rolls.push(seat);
    },
    runDealSequence(dealer: number, auto: boolean) {
      calls.deals.push({ dealer, auto });
    },
    ...overrides,
  };
  return { core: core as typeof core & Record<string, any>, calls };
}

test('fix-platform/timers: 出牌超时优先摸切刚摸到的牌, 注册延时为 TIMING.turnTimeout', () => {
  const fake = makeFakeTimers();
  try {
    const { core, calls } = makeCore();
    const timers = createAutoTimers(() => core as never);
    timers.scheduleActionTimer(0);
    assert.equal(fake.timers.length, 1);
    assert.equal(fake.timers[0].ms, TIMING.turnTimeout);
    assert.equal(fake.timers[0].cleared, false);
    fake.timers[0].fn();
    assert.equal(calls.discards.length, 1);
    assert.equal(calls.discards[0].seat, 0);
    assert.equal(calls.discards[0].tile.id, 'drawn', '必须优先打出刚摸进的那张 (摸切), 不随机');
    assert.equal(calls.discards[0].auto, true);
    assert.deepEqual(
      core.hands[0].map((t) => t.id),
      ['a', 'c']
    );
  } finally {
    fake.restore();
  }
});

test('fix-platform/timers: 摸到的牌已不在手牌 (如暗杠后) 时回退随机选择并仍自动出牌', () => {
  const fake = makeFakeTimers();
  const realRandom = Math.random;
  try {
    const { core, calls } = makeCore({
      hands: [[{ id: 'x' }, { id: 'y' }], [], [], []],
      lastDrawnTileId: [null, null, null, null],
    });
    Math.random = () => 0.99;
    const timers = createAutoTimers(() => core as never);
    timers.scheduleActionTimer(0);
    fake.timers[0].fn();
    assert.equal(calls.discards.length, 1);
    assert.equal(calls.discards[0].tile.id, 'y');
    assert.equal(core.hands[0].length, 1);
    assert.equal(calls.discards[0].auto, true);
  } finally {
    Math.random = realRandom;
    fake.restore();
  }
});

test('fix-platform/timers: 出牌超时回调对 gameOver/阶段/当前座位/空手牌/过期 token 全部不动作', () => {
  const fake = makeFakeTimers();
  try {
    const { core, calls } = makeCore();
    const timers = createAutoTimers(() => core as never);
    // 旧 token: 第二次 schedule 取消第一个定时器并令旧回调失效
    timers.scheduleActionTimer(0);
    const first = fake.timers[0];
    timers.scheduleActionTimer(0);
    assert.equal(first.cleared, true, '重排应 clearTimeout 旧句柄');
    first.fn();
    assert.equal(calls.discards.length, 0, '旧 token 回调必须直接返回');

    // gameOver
    core.gameOver = true;
    fake.timers[fake.timers.length - 1].fn();
    assert.equal(calls.discards.length, 0);
    core.gameOver = false;

    // 非 PLAY 阶段
    core.phase = PHASE.WAITING;
    timers.scheduleActionTimer(0);
    fake.timers[fake.timers.length - 1].fn();
    assert.equal(calls.discards.length, 0);
    core.phase = PHASE.PLAY;

    // 已不是该座位回合
    core.currentTurn = 2;
    timers.scheduleActionTimer(0);
    fake.timers[fake.timers.length - 1].fn();
    assert.equal(calls.discards.length, 0);
    core.currentTurn = 0;

    // 空手牌
    core.hands[0] = [];
    timers.scheduleActionTimer(0);
    fake.timers[fake.timers.length - 1].fn();
    assert.equal(calls.discards.length, 0);

    // 正常路径仍可用
    core.hands[0] = [{ id: 'drawn' }];
    timers.scheduleActionTimer(0);
    fake.timers[fake.timers.length - 1].fn();
    assert.equal(calls.discards.length, 1);
  } finally {
    fake.restore();
  }
});

test('fix-platform/timers: 投骰子超时自动代投, 状态/游标/座位/旧 token 全部拦截', () => {
  const fake = makeFakeTimers();
  try {
    const { core, calls } = makeCore({ phase: PHASE.DICE, diceCursor: 0 });
    const timers = createAutoTimers(() => core as never);
    timers.scheduleDiceTimer();
    assert.equal(fake.timers.length, 1);
    assert.equal(fake.timers[0].ms, TIMING.diceTimeout);
    const first = fake.timers[0];
    timers.scheduleDiceTimer();
    assert.equal(first.cleared, true);
    first.fn();
    assert.equal(calls.rolls.length, 0, '旧 token 不得重复代投');
    fake.timers[fake.timers.length - 1].fn();
    assert.deepEqual(calls.rolls, [DICE_ORDER[0]]);

    // 非 DICE 阶段不注册
    const before = fake.timers.length;
    core.phase = PHASE.PLAY;
    timers.scheduleDiceTimer();
    assert.equal(fake.timers.length, before);

    // 游标越界不注册
    core.phase = PHASE.DICE;
    core.diceCursor = DICE_ORDER.length;
    timers.scheduleDiceTimer();
    assert.equal(fake.timers.length, before);

    // 回调执行时阶段变化
    core.diceCursor = 0;
    core.phase = PHASE.DICE;
    timers.scheduleDiceTimer();
    const t1 = fake.timers[fake.timers.length - 1];
    core.phase = PHASE.PLAY;
    t1.fn();
    assert.equal(calls.rolls.length, 1);

    // 回调执行时游标推进到别的座位
    core.phase = PHASE.DICE;
    core.diceCursor = 0;
    timers.scheduleDiceTimer();
    const t2 = fake.timers[fake.timers.length - 1];
    core.diceCursor = 1;
    t2.fn();
    assert.equal(calls.rolls.length, 1, 'DICE_ORDER[cursor] 已非原座位, 不得代投');

    // 回调执行时越界
    core.diceCursor = 0;
    timers.scheduleDiceTimer();
    const t3 = fake.timers[fake.timers.length - 1];
    core.diceCursor = DICE_ORDER.length;
    t3.fn();
    assert.equal(calls.rolls.length, 1);
  } finally {
    fake.restore();
  }
});

test('fix-platform/timers: 发牌超时自动开始发牌, 非 DEAL/旧 token 拦截', () => {
  const fake = makeFakeTimers();
  try {
    const { core, calls } = makeCore({ phase: PHASE.DEAL, dealer: 2 });
    const timers = createAutoTimers(() => core as never);
    timers.scheduleDealTimer();
    assert.equal(fake.timers.length, 1);
    assert.equal(fake.timers[0].ms, TIMING.dealTimeout);
    fake.timers[0].fn();
    assert.deepEqual(calls.deals, [{ dealer: 2, auto: false }]);

    core.phase = PHASE.WAITING;
    timers.scheduleDealTimer();
    const waitingTimer = fake.timers[fake.timers.length - 1];
    waitingTimer.fn();
    assert.equal(calls.deals.length, 1, '回调时阶段非 DEAL 不应发牌');

    core.phase = PHASE.DEAL;
    timers.scheduleDealTimer();
    const stale = fake.timers[fake.timers.length - 1];
    timers.scheduleDealTimer();
    assert.equal(stale.cleared, true);
    stale.fn();
    assert.equal(calls.deals.length, 1, '被重排的旧发牌回调不得执行');
    fake.timers[fake.timers.length - 1].fn();
    assert.equal(calls.deals.length, 2);
    assert.equal(calls.deals[1].dealer, 2);
  } finally {
    fake.restore();
  }
});

test('fix-platform/timers: clearDiceTimer 与 clearAutoTimers 真取消句柄并使旧回调失效', () => {
  const fake = makeFakeTimers();
  try {
    const { core, calls } = makeCore({ phase: PHASE.DICE, diceCursor: 0 });
    const timers = createAutoTimers(() => core as never);

    timers.scheduleDiceTimer();
    const d = fake.timers[fake.timers.length - 1];
    timers.clearDiceTimer();
    assert.equal(d.cleared, true);
    core.phase = PHASE.DICE;
    core.diceCursor = 0;
    d.fn();
    assert.equal(calls.rolls.length, 0, 'clearDiceTimer 后旧投骰回调必须失效');

    core.phase = PHASE.PLAY;
    timers.scheduleActionTimer(0);
    const a = fake.timers[fake.timers.length - 1];
    core.phase = PHASE.DEAL;
    timers.scheduleDealTimer();
    const dl = fake.timers[fake.timers.length - 1];
    core.phase = PHASE.DICE;
    timers.scheduleDiceTimer();
    const dd = fake.timers[fake.timers.length - 1];
    timers.clearAutoTimers();
    assert.equal(a.cleared, true);
    assert.equal(dd.cleared, true);
    assert.equal(dl.cleared, true);
    // 即使强制触发旧回调, token 已递增也必须不动作
    a.fn();
    dd.fn();
    dl.fn();
    assert.equal(calls.discards.length, 0);
    assert.equal(calls.rolls.length, 0);
    assert.equal(calls.deals.length, 0);
  } finally {
    fake.restore();
  }
});

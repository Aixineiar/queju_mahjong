// ============================================================
// test/fix-sort-deal.test.ts — r2-sort / task-23: 开局自动理牌回归
// ------------------------------------------------------------
// 用户反馈: 自动理牌在刚发完牌的时候不生效，只有摸牌阶段才生效。
// 旧实现把开局整理放进 onDealEnd 里的 setTimeout(600ms): DEAL_END 之后
// 的 600ms 内 (庄家已经开始出牌) 手牌仍是发牌顺序。
// 本测试用最小 DOM stub + 轻量假牌体 (无需浏览器) 直接驱动真实的
// handlers/dice-deal.onDealEnd 与 interaction.ts 的排序/槽位/补间/落位代码:
//   1) DEAL_END 同一拍 myHand 已按 tileSortKey 排好, 槽位已按新顺序落位;
//   2) 仍在空中的最后一张发牌补间被改道飞向整理后的槽位, 200ms 后落定,
//      不会被旧补间终点 (发牌顺序) 覆盖回去;
//   3) 自动理牌关闭时保持发牌顺序 (原有行为);
//   4) 手动整理仍走同一 comparator 的排序 + 补间。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

const noop = () => {};
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => store.set(k, String(v)),
  removeItem: (k: string) => store.delete(k),
};
// constants.ts 在模块加载期读取 location.search -> MY_SEAT; 这里用 2 (北家, 轴线为 z, rotY=π)。
(globalThis as any).location = {
  search: '?seat=2',
  host: '127.0.0.1:18473',
  href: 'http://127.0.0.1:18473/game.html?seat=2',
};
(globalThis as any).document = {
  addEventListener: noop,
  removeEventListener: noop,
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => ({ style: {}, getContext: () => null }),
  documentElement: { lang: 'zh-CN', style: { setProperty: noop } },
  body: { appendChild: noop },
  hidden: false,
};
// network.ts 在模块加载期 new BroadcastChannel(...) (跨标签页 seatToken 同步)。
// Node 的真 BroadcastChannel 会留一个 MessagePort 让测试进程无法自动退出, 用无害 stub 替身。
(globalThis as any).BroadcastChannel = class {
  onmessage: ((e: any) => void) | null = null;
  postMessage(): void {}
  close(): void {}
};
(globalThis as any).window = {
  innerWidth: 1280,
  innerHeight: 800,
  addEventListener: noop,
  removeEventListener: noop,
  matchMedia: () => ({ matches: false, addEventListener: noop }),
  location: (globalThis as any).location,
  setTimeout,
  clearTimeout,
};

const { handState } = await import('../../public/src/state/hand-state.ts');
const { interactionState } = await import('../../public/src/state/interaction-state.ts');
const { gameState } = await import('../../public/src/state/game-state.ts');
const { onDealEnd } = await import('../../public/src/handlers/dice-deal.ts');
const interaction = await import('../../public/src/interaction.ts');
const { flyTileTo } = await import('../../public/src/animation/tile-anims.ts');
const { orderReconnectHand } = await import('../../public/src/handlers/reconnect.ts');
const { tileSortKey, alongToWorld, handTrack, slotAlong, seatTotal, CFG, STAND_TILE_Y, PHASE, MY_SEAT } =
  await import('../../public/src/constants.ts');

assert.equal(MY_SEAT, 2, '测试以 seat=2 运行, 验证按 MY_SEAT 槽位落位而非硬编码 0 号位');

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let nextId = 1;

function makeBody(x = 0, z = 0) {
  return {
    position: new THREE.Vector3(x, STAND_TILE_Y, z),
    quaternion: new THREE.Quaternion(),
    velocity: { setZero: noop },
    angularVelocity: { setZero: noop },
    wakeUp: noop,
    sleep: noop,
    type: 4, // CANNON.Body.KINEMATIC
    userData: { _mesh: null },
  } as any;
}

function makeTile(type: string, value: number | string) {
  return { id: nextId++, type, value, mesh: null, body: makeBody() } as any;
}

// 固定的一副 14 张起手牌 (发牌顺序, 故意乱序且含重复牌, 覆盖万/筒/条/字)。
const DEAL_ORDER: [string, number | string][] = [
  ['tiao', 3],
  ['wan', 9],
  ['feng', '東'],
  ['tong', 5],
  ['wan', 2],
  ['tiao', 8],
  ['feng', '白'],
  ['tong', 1],
  ['wan', 5],
  ['tiao', 1],
  ['feng', '中'],
  ['tong', 9],
  ['wan', 2],
  ['tiao', 8],
];

function reset(autoSort: boolean): void {
  store.set('mj_autosort', autoSort ? '1' : '0');
  handState.myHand.length = 0;
  handState.handSlotPos.length = 0;
  handState.discardTiles.length = 0;
  for (const s of [0, 1, 2, 3]) {
    handState.oppHands[s].length = 0;
    handState.meldGroups[s].length = 0;
  }
  interactionState.animations.length = 0;
  interactionState.dirtyBodies.clear();
  interactionState.selected = null;
  interactionState.dragging = false;
  interactionState.dragMode = null;
  interactionState.pending = null;
  gameState.phase = PHASE.PLAY;
  gameState.currentTurn = MY_SEAT;
  gameState.dealerSeat = MY_SEAT;
  gameState.myDealer = true;
  gameState.gameEnded = false;
}

/** 按发牌顺序 (handIdx = i) 放到发牌槽位, 模拟 onDeal 的落点。 */
function placeAtDealSlots(): void {
  const total = seatTotal(MY_SEAT, gameState.dealerSeat);
  handState.myHand.forEach((o: any, i: number) => {
    const { x, z } = alongToWorld(MY_SEAT, slotAlong(i, total));
    o.body.position.set(x, STAND_TILE_Y, z);
  });
}

function dealHand(): any[] {
  const hand = DEAL_ORDER.map(([t, v]) => makeTile(t, v));
  handState.myHand.push(...hand);
  placeAtDealSlots();
  return hand;
}

/** 与 main.tick 的动画队列消费方式一致: dead -> finish() 丢弃; 活 -> update() 保留。 */
function runFrame(): void {
  let w = 0;
  for (let r = 0; r < interactionState.animations.length; r++) {
    const a: any = interactionState.animations[r];
    if (a.dead) {
      if (typeof a.finish === 'function') a.finish();
    } else if (a.update?.()) {
      interactionState.animations[w++] = a;
    }
  }
  interactionState.animations.length = w;
}

function keysOf(): number[] {
  return handState.myHand.map((o: any) => tileSortKey(o));
}

function isSorted(keys: number[]): boolean {
  return keys.every((k, i) => i === 0 || keys[i - 1] <= k);
}

function expectedOrderIds(hand: any[]): number[] {
  return hand
    .slice()
    .sort((a, b) => tileSortKey(a) - tileSortKey(b))
    .map((o: any) => o.id);
}

function assertHandAtSlotPositions(): void {
  assert.equal(handState.handSlotPos.length, handState.myHand.length);
  handState.myHand.forEach((o: any, i: number) => {
    const { x, z } = alongToWorld(MY_SEAT, handState.handSlotPos[i]);
    assert.ok(Math.abs(o.body.position.x - x) < 1e-9, `第 ${i} 张 x 应在排序槽位: ${o.body.position.x} != ${x}`);
    assert.ok(Math.abs(o.body.position.z - z) < 1e-9, `第 ${i} 张 z 应在排序槽位: ${o.body.position.z} != ${z}`);
    assert.equal(o.body.position.y, STAND_TILE_Y);
  });
}

test('DEAL_END 当场自动理牌: 同一拍 myHand 有序且已落到新槽位 (旧实现要等 600ms)', async () => {
  reset(true);
  const hand = dealHand();
  const idsBefore = hand.map((o) => o.id);
  onDealEnd();
  const keys = keysOf();
  assert.ok(isSorted(keys), `DEAL_END 返回后应立即按 tileSortKey 有序, 实际 keys=${JSON.stringify(keys)}`);
  assert.deepEqual(
    handState.myHand.map((o: any) => o.id),
    expectedOrderIds(hand),
    '应按 tileSortKey 稳定排序, 且交付的牌仍是原对象 (id/引用不变)'
  );
  assert.deepEqual(hand.map((o) => o.id).sort(), idsBefore.sort());
  assertHandAtSlotPositions();
  assert.equal(interactionState.animations.length, 0, '已落位的牌直接吸附, 不应再排队补间');
  // 旧实现的 600ms 定时器已删除: 过一段时间不应再被二次重排/跳回原槽位。
  await sleep(700);
  runFrame();
  assert.deepEqual(
    handState.myHand.map((o: any) => o.id),
    expectedOrderIds(hand)
  );
  assertHandAtSlotPositions();
});

test('最后一张仍在飞行: DEAL_END 收尾旧补间并立即吸附排序槽位, 之后不被发牌终点拖回', async () => {
  reset(true);
  const hand = dealHand();
  const last = hand[hand.length - 1];
  const rotY = handTrack(MY_SEAT).rotY;
  // 模拟发牌进行中: 最后一张从牌墙起飞, 目标是发牌顺序的 13 号槽位。
  last.body.position.set(7.6, STAND_TILE_Y + 0.4, 0);
  let doneCalls = 0;
  flyTileTo(last, slotAlong(13, 14), rotY, () => {
    doneCalls++;
  });
  assert.equal(interactionState.animations.length, 1, '已建立一张仍在空中的发牌补间');
  onDealEnd();
  assert.ok(isSorted(keysOf()), '数组当场有序');
  assert.equal(doneCalls, 1, '旧发牌补间被 finish 收尾 (onDone 只触发一次)');
  assert.equal(interactionState.animations.length, 0, '手牌上的旧发牌补间已移出队列');
  assertHandAtSlotPositions(); // 包括刚还在飞的 last: 第一帧渲染前就已在排序槽位
  const sortedIdx = handState.myHand.indexOf(last);
  const target = alongToWorld(MY_SEAT, handState.handSlotPos[sortedIdx]);
  const oldSlot = alongToWorld(MY_SEAT, slotAlong(13, 14));
  assert.ok(
    Math.abs(target.x - oldSlot.x) > 1e-6 || Math.abs(target.z - oldSlot.z) > 1e-6,
    '选例应让排序槽位 != 旧发牌槽位'
  );
  assert.equal(doneCalls, 1, 'finish 幂等: 不重复触发回调');
  // 跑帧 + 等 700ms (超过 verifier 基线里 600ms 定时器晚到后迟到帧的窗口):
  // 旧终点 (发牌顺序) 不得在后续帧把牌拖回去。
  runFrame();
  await sleep(700);
  runFrame();
  assert.equal(interactionState.animations.length, 0);
  assert.ok(isSorted(keysOf()));
  assertHandAtSlotPositions();
});

test('极快连续 DEAL: 最后几张同时仍在飞, 它们的回调也不会覆盖排序结果', async () => {
  reset(true);
  const hand = dealHand();
  const rotY = handTrack(MY_SEAT).rotY;
  const flying = hand.slice(-3);
  let done = 0;
  flying.forEach((o, k) => {
    o.body.position.set(7.6 - k * 0.4, STAND_TILE_Y + 0.4, 0);
    flyTileTo(o, slotAlong(11 + k, 14), rotY, () => {
      done++;
    });
  });
  assert.equal(interactionState.animations.length, 3);
  onDealEnd();
  assert.ok(isSorted(keysOf()), '数组当场有序');
  assert.equal(interactionState.animations.length, 0, '3 个手牌发牌补间都已收尾并移除');
  assert.equal(done, 3);
  assertHandAtSlotPositions();
  runFrame();
  await sleep(700);
  runFrame();
  assert.ok(isSorted(keysOf()), '过时的发牌回调没有把顺序改回发牌序');
  assertHandAtSlotPositions();
});

test('自动理牌关闭: 保持发牌顺序与发牌槽位, 不排序', () => {
  reset(false);
  const hand = dealHand();
  const ids = hand.map((o) => o.id);
  onDealEnd();
  assert.deepEqual(
    handState.myHand.map((o: any) => o.id),
    ids,
    '关闭自动理牌后不应改动手牌顺序'
  );
  assert.ok(!isSorted(keysOf()), '该样例发牌顺序本身是乱的');
  assert.equal(handState.handSlotPos.length, 14);
  hand.forEach((o, i) => {
    const p = alongToWorld(MY_SEAT, slotAlong(i, 14));
    assert.ok(Math.abs(o.body.position.x - p.x) < 1e-9 && Math.abs(o.body.position.z - p.z) < 1e-9);
  });
});

test('重连/SYNC 恢复手牌: autoSort 开启按 tileSortKey 排序 (不改原数组/ID), 关闭保持原序', () => {
  const yourHand = DEAL_ORDER.map(([type, value], i) => ({ id: 9000 + i, type, value }));
  const snapshot = yourHand.map((t) => ({ ...t }));
  const sorted = orderReconnectHand(yourHand as any, true);
  assert.notEqual(sorted, yourHand, '返回新数组, 不原地改服务端消息');
  assert.ok(isSorted(sorted.map((t: any) => tileSortKey(t))), '恢复顺序应与 DEAL_END 自动理牌一致');
  assert.deepEqual(
    sorted.map((t: any) => t.id),
    expectedOrderIds(yourHand)
  );
  assert.deepEqual(yourHand, snapshot, 'm.yourHand 原数组保持服务端顺序不变');
  assert.deepEqual(sorted.map((t: any) => t.id).sort(), yourHand.map((t: any) => t.id).sort(), 'ID 集合不变');
  const kept = orderReconnectHand(yourHand as any, false);
  assert.equal(kept, yourHand, '关闭自动理牌时原样返回');
  assert.deepEqual(
    kept.map((t: any) => t.id),
    yourHand.map((t: any) => t.id)
  );
});

test('手动整理入口保持可用: sortAndRelayoutHand(true) 排序并补间到槽位', async () => {
  reset(false);
  const hand = dealHand();
  interaction.sortAndRelayoutHand(true);
  assert.deepEqual(
    handState.myHand.map((o: any) => o.id),
    expectedOrderIds(hand)
  );
  assert.equal(interactionState.animations.length, 14, '手动整理的让位/归位补间照常排队');
  await sleep(CFG.anim.rearrange + 60);
  runFrame();
  assert.equal(interactionState.animations.length, 0);
  assertHandAtSlotPositions();
});

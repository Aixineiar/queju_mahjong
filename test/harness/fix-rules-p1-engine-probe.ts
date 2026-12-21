// ============================================================
// test/fix-rules-p1-engine-probe.ts — P1-RULES 单机引擎 RULE-06 探针
// ------------------------------------------------------------
// 用 fake setTimeout 队列驱动 LocalEngine 人类超时处理 (不真的等 60s):
//   1) 庄家发牌完成 (finishDeal) → lastDrawnTileId[dealer]=第14张 → 人类超时打第14张;
//   2) lastDrawnTileId 为空 (如碰后) 时 fallback 到手牌末张 (不再固定打 idx=0)。
// 运行: node --import ./scripts/lib/lib-resolver.mjs test/fix-rules-p1-engine-probe.ts
// ============================================================
import { LocalEngine } from '../../public/src/single-player/engine.ts';

type Any = any;
const g: Any = globalThis;
const realSetTimeout = g.setTimeout;
const realClearTimeout = g.clearTimeout;
let nextId = 1;
const queue: Array<{ id: number; fn: () => void; ms: number }> = [];
g.setTimeout = (fn: Any, ms?: Any) => {
  const id = nextId++;
  queue.push({ id, fn: () => fn(), ms: Number(ms) || 0 });
  return id;
};
g.clearTimeout = (id: Any) => {
  const i = queue.findIndex((q) => q.id === id);
  if (i >= 0) queue.splice(i, 1);
};

const T = (id: number, type: string, value: Any) => ({ id, type, value });
const results: Array<{ name: string; pass: boolean; detail: Record<string, unknown> }> = [];
const engine: Any = new LocalEngine(0, 'p1probe', () => {});
queue.length = 0; // 丢弃构造器的 welcome/dice 启动定时器
const core: Any = engine.core;

// ---------- 1) 庄家第一手超时: finishDeal 后摸切第 14 张 ----------
{
  const hand = [
    T(1, 'wan', 1),
    T(2, 'wan', 2),
    T(3, 'wan', 3),
    T(4, 'wan', 4),
    T(5, 'wan', 5),
    T(6, 'wan', 6),
    T(7, 'wan', 7),
    T(8, 'wan', 8),
    T(9, 'wan', 9),
    T(10, 'tong', 1),
    T(11, 'tong', 2),
    T(12, 'tong', 3),
    T(13, 'tong', 4),
    T(14, 'feng', '白'),
  ];
  core.phase = 'play';
  core.dealer = 0;
  core.currentTurn = -1;
  core.gameOver = false;
  core.claim = null;
  core.pendingKong = null;
  core.mustDiscardOnly = false;
  core.hands = [hand, [], [], []];
  core.handCounts = [14, 0, 0, 0];
  core.melds = [[], [], [], []];
  core.discards = [[], [], [], []];
  core.lastDiscard = null;
  core.lastDrawnTileId = [null, null, null, null];
  queue.length = 0;
  core.finishDeal([0, 1, 2, 3]);
  const lastId = hand[13].id;
  const setOk = core.lastDrawnTileId[0] === lastId;
  const timerQueued = queue.length > 0;
  let pickedId: Any = null;
  if (timerQueued) {
    queue.shift()!.fn(); // 人类 60s 出牌超时回调
    pickedId = core.discards[0]?.[0]?.id ?? null;
  }
  const pass = setOk && timerQueued && pickedId === lastId;
  results.push({
    name: 'RULE-06: LocalEngine 庄家发牌后 first timeout 摸切第14张',
    pass,
    detail: { setOk, timerQueued, lastId, pickedId, discardCount: core.discards[0]?.length ?? 0 },
  });
  core.gameOver = true;
  queue.length = 0;
}

// ---------- 2) lastDrawnTileId 缺失 (碰后) 时 fallback 手牌末张 ----------
{
  const hand = [T(101, 'wan', 2), T(102, 'tong', 5), T(103, 'tiao', 8)];
  core.phase = 'play';
  core.dealer = 1;
  core.currentTurn = 0;
  core.gameOver = false;
  core.claim = null;
  core.pendingKong = null;
  core.mustDiscardOnly = true;
  core.turnReady = true;
  core.turnDeadline = Date.now() + 60000;
  core.hands = [hand, [], [], []];
  core.handCounts = [3, 0, 0, 0];
  core.melds = [
    [],
    [{ kind: 'pong', tiles: [T(501, 'feng', '東'), T(502, 'feng', '東'), T(503, 'feng', '東')], fromSeat: 1 }],
    [],
    [],
  ];
  core.discards = [[], [], [], []];
  core.lastDiscard = null;
  core.lastDrawnTileId = [null, null, null, null];
  queue.length = 0;
  const expectedLastId = hand[hand.length - 1].id;
  const firstId = hand[0].id;
  engine.scheduleHumanActionTimer(0);
  const timerQueued = queue.length > 0;
  let pickedId: Any = null;
  if (timerQueued) {
    queue.shift()!.fn();
    pickedId = core.discards[0]?.[0]?.id ?? null;
  }
  const pass = timerQueued && pickedId === expectedLastId;
  results.push({
    name: 'RULE-06: lastDrawnTileId 为空时 LocalEngine 超时 fallback 手牌末张 (非 idx=0)',
    pass,
    detail: { timerQueued, expected: expectedLastId, pickedId, firstId },
  });
  core.gameOver = true;
  queue.length = 0;
}

g.setTimeout = realSetTimeout;
g.clearTimeout = realClearTimeout;
const allPassed = results.every((r) => r.pass);
process.stdout.write(JSON.stringify({ allPassed, results }) + '\n');
process.exit(allPassed ? 0 : 1);

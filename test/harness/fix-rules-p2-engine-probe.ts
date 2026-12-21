// ============================================================
// test/fix-rules-p2-engine-probe.ts — P2-RULES NEW-002 单机引擎探针
// ------------------------------------------------------------
// fake setTimeout 驱动 LocalEngine: host.timing.turnTimeout=0 (假设的无超时配置) 时
// SELF_OPTIONS 必须不带 remainingMs 且 deadline=0 (客户端回退无倒计时, 不立即到期);
// 恢复 60000 后仍正常带 remainingMs。
// 运行: node --import ./scripts/lib/lib-resolver.mjs test/fix-rules-p2-engine-probe.ts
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

const msgs: Any[] = [];
const engine: Any = new LocalEngine(0, 'new002', (m: Any) => msgs.push(m));
queue.length = 0;
const core: Any = engine.core;
const timing = core.host.timing;
const oldTimeout = timing.turnTimeout;
const T = (id: number, type: string, value: Any) => ({ id, type, value });

const results: Array<{ name: string; pass: boolean; detail: Record<string, unknown> }> = [];
try {
  core.phase = 'play';
  core.dealer = 0;
  core.currentTurn = 0;
  core.gameOver = false;
  core.claim = null;
  core.mustDiscardOnly = false;
  core.turnReady = true;
  core.turnDeadline = null;
  core.hands = [
    [
      T(1, 'wan', 1),
      T(2, 'wan', 1),
      T(3, 'wan', 2),
      T(4, 'wan', 2),
      T(5, 'wan', 3),
      T(6, 'wan', 3),
      T(7, 'wan', 4),
      T(8, 'wan', 4),
      T(9, 'wan', 5),
      T(10, 'wan', 5),
      T(11, 'wan', 6),
      T(12, 'wan', 6),
      T(13, 'wan', 7),
      T(14, 'wan', 7),
    ],
    [],
    [],
    [],
  ];
  core.handCounts = [14, 0, 0, 0];
  core.melds = [[], [], [], []];
  core.discards = [[], [], [], []];

  // 1) 假设配置 turnTimeout=0: 无期限, 不得发 remainingMs:0
  timing.turnTimeout = 0;
  msgs.length = 0;
  core.sendSelfOptions(0);
  const soNo = msgs.filter((m) => m.type === 'selfOptions').at(-1);
  const noTimeoutOk =
    !!soNo && soNo.canWin === true && soNo.deadline === 0 && !Object.prototype.hasOwnProperty.call(soNo, 'remainingMs');
  results.push({
    name: 'NEW-002: turnTimeout=0 时 SELF_OPTIONS 无 remainingMs 字段且 deadline=0',
    pass: noTimeoutOk,
    detail: {
      deadline: soNo?.deadline,
      hasRemainingMs: !!soNo && Object.prototype.hasOwnProperty.call(soNo, 'remainingMs'),
      remainingMs: soNo?.remainingMs,
      canWin: soNo?.canWin,
    },
  });

  // 2) 正常 60s: 仍带 remainingMs (正数) 与 deadline
  timing.turnTimeout = 60000;
  core.turnDeadline = null;
  msgs.length = 0;
  core.sendSelfOptions(0);
  const soYes = msgs.filter((m) => m.type === 'selfOptions').at(-1);
  const withTimeoutOk =
    !!soYes &&
    typeof soYes.remainingMs === 'number' &&
    soYes.remainingMs > 0 &&
    soYes.remainingMs <= 60000 &&
    typeof soYes.deadline === 'number' &&
    soYes.deadline > Date.now() - 1000;
  results.push({
    name: 'NEW-002 对照: turnTimeout=60000 时 SELF_OPTIONS 仍带正 remainingMs',
    pass: withTimeoutOk,
    detail: { deadline: soYes?.deadline, remainingMs: soYes?.remainingMs },
  });
} finally {
  timing.turnTimeout = oldTimeout;
  g.setTimeout = realSetTimeout;
  g.clearTimeout = realClearTimeout;
}

const allPassed = results.every((r) => r.pass);
process.stdout.write(JSON.stringify({ allPassed, results }) + '\n');
process.exit(allPassed ? 0 : 1);

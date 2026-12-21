// ============================================================
// test/fix-rules-engine-probe.ts — RULE-04 单机 AI 碰后门禁探针
// ------------------------------------------------------------
// LocalEngine import 了 '/lib/*.ts' 绝对路径, 必须带 scripts/lib/lib-resolver.mjs 运行:
//   node --import ./scripts/lib/lib-resolver.mjs test/fix-rules-engine-probe.ts
// 由 test/fix-rules-engine.test.ts 以子进程方式调用。
// ============================================================
import { LocalEngine } from '../../public/src/single-player/engine.ts';
import { setTimeout as sleep } from 'node:timers/promises';

type Any = any;

async function waitUntil(fn: () => boolean, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (fn()) return true;
    await sleep(5);
  }
  return fn();
}

async function bootEngine(): Promise<{ engine: Any; core: Any }> {
  const msgs: Any[] = [];
  const engine: Any = new LocalEngine(0, 'probe', (m: Any) => msgs.push(m));
  const started = await waitUntil(() => msgs.some((m) => m.type === 'phase' && m.phase === 'dice'), 4000);
  if (!started) throw new Error('LocalEngine 未进入 dice 阶段');
  // 停止构造与骰子阶段的本地超时器, 避免干扰手工摆出的局面
  engine.clearLocalTimers();
  return { engine, core: engine.core };
}

/** 摆出 "AI seat1 碰了 東 之后, 手里 11 张必须先出牌" 的局面 */
function seedPongState(core: Any, hand: Any[], opts: { mustDiscardOnly: boolean }) {
  const T = (id: number, type: string, value: Any) => ({ id, type, value });
  core.phase = 'play';
  core.dealer = 0;
  core.currentTurn = 1;
  core.gameOver = false;
  core.claim = null;
  core.pendingKong = null;
  core.kongDrawSeat = -1;
  core.mustDiscardOnly = opts.mustDiscardOnly;
  core.turnReady = true;
  core.turnDeadline = Date.now() + 60_000;
  core.hands = [[], hand, [], []];
  core.handCounts = [0, hand.length, 0, 0];
  core.melds = [
    [],
    [{ kind: 'pong', tiles: [T(900, 'feng', '東'), T(901, 'feng', '東'), T(902, 'feng', '東')], fromSeat: 0 }],
    [],
    [],
  ];
  core.discards = [[], [], [], []];
  core.lastDiscard = null;
}

const results: Array<{ name: string; pass: boolean; detail: Record<string, unknown> }> = [];
const origRandom = Math.random;
Math.random = () => 0; // 确定性: 旧实现会以 60% 阈值优先选暗杠/续杠; randInt 取最小值 (600ms)

// ---------- 0) 阳性对照: 非 mustDiscardOnly 时同一 AI 仍会选择暗杠 ----------
{
  const { engine, core } = await bootEngine();
  const hand = [
    { id: 1, type: 'wan', value: 1 },
    { id: 2, type: 'wan', value: 1 },
    { id: 3, type: 'wan', value: 1 },
    { id: 4, type: 'wan', value: 1 },
    { id: 5, type: 'tong', value: 2 },
    { id: 6, type: 'tong', value: 3 },
    { id: 7, type: 'tong', value: 4 },
    { id: 8, type: 'tiao', value: 5 },
    { id: 9, type: 'tiao', value: 6 },
    { id: 10, type: 'tiao', value: 7 },
    { id: 11, type: 'feng', value: '白' },
  ];
  seedPongState(core, hand, { mustDiscardOnly: false });
  engine.maybeAiActAfterDraw();
  const got = await waitUntil(() => core.melds[1].length > 1 || core.discards[1].length > 0, 2500);
  const pass = got && core.melds[1].length === 2 && core.melds[1][1].kind === 'ckong' && core.discards[1].length === 0;
  results.push({
    name: 'positive-control: mustDiscardOnly=false 时 AI 仍可暗杠',
    pass,
    detail: {
      melds: core.melds[1].map((m: Any) => m.kind),
      handCounts: [...core.handCounts],
      discards: core.discards[1].length,
    },
  });
  core.gameOver = true;
  core.phase = 'waiting';
}

// ---------- 1) RULE-04 暗杠: 碰后 mustDiscardOnly=true 只能出牌 ----------
{
  const { engine, core } = await bootEngine();
  const hand = [
    { id: 1, type: 'wan', value: 1 },
    { id: 2, type: 'wan', value: 1 },
    { id: 3, type: 'wan', value: 1 },
    { id: 4, type: 'wan', value: 1 },
    { id: 5, type: 'tong', value: 2 },
    { id: 6, type: 'tong', value: 3 },
    { id: 7, type: 'tong', value: 4 },
    { id: 8, type: 'tiao', value: 5 },
    { id: 9, type: 'tiao', value: 6 },
    { id: 10, type: 'tiao', value: 7 },
    { id: 11, type: 'feng', value: '白' },
  ];
  seedPongState(core, hand, { mustDiscardOnly: true });
  engine.maybeAiActAfterDraw();
  await waitUntil(() => core.discards[1].length > 0 || core.melds[1].length > 1 || core.handCounts[1] !== 11, 2500);
  const detail = {
    melds: core.melds[1].map((m: Any) => m.kind),
    handCounts: [...core.handCounts],
    discards: core.discards[1].length,
    mustDiscardOnly: core.mustDiscardOnly,
  };
  const pass =
    core.melds[1].length === 1 &&
    core.melds[1][0].kind === 'pong' &&
    core.discards[1].length === 1 &&
    core.handCounts[1] === 10;
  results.push({ name: 'RULE-04 ckong: 碰后 AI 只出牌, 不暗杠补牌', pass, detail });
  core.gameOver = true;
  core.phase = 'waiting';
}

// ---------- 2) RULE-04 续杠: 碰后 mustDiscardOnly=true 不得续杠 ----------
{
  const { engine, core } = await bootEngine();
  const hand = [
    { id: 30, type: 'feng', value: '東' },
    { id: 5, type: 'wan', value: 2 },
    { id: 6, type: 'wan', value: 3 },
    { id: 7, type: 'wan', value: 4 },
    { id: 8, type: 'tong', value: 2 },
    { id: 9, type: 'tong', value: 3 },
    { id: 10, type: 'tong', value: 4 },
    { id: 11, type: 'tiao', value: 2 },
    { id: 12, type: 'tiao', value: 3 },
    { id: 13, type: 'tiao', value: 4 },
    { id: 14, type: 'feng', value: '白' },
  ];
  seedPongState(core, hand, { mustDiscardOnly: true });
  engine.maybeAiActAfterDraw();
  await waitUntil(() => core.discards[1].length > 0 || core.melds[1].length !== 1 || core.handCounts[1] !== 11, 2500);
  const detail = {
    melds: core.melds[1].map((m: Any) => ({ kind: m.kind, n: m.tiles.length })),
    handCounts: [...core.handCounts],
    discards: core.discards[1].length,
  };
  const pass =
    core.melds[1].length === 1 &&
    core.melds[1][0].kind === 'pong' &&
    core.melds[1][0].tiles.length === 3 &&
    core.discards[1].length === 1 &&
    core.handCounts[1] === 10;
  results.push({ name: 'RULE-04 addKong: 碰后 AI 只出牌, 不续杠', pass, detail });
  core.gameOver = true;
  core.phase = 'waiting';
}

Math.random = origRandom;
const allPassed = results.every((r) => r.pass);
process.stdout.write(JSON.stringify({ allPassed, results }) + '\n');
process.exit(allPassed ? 0 : 1);

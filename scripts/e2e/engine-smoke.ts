#!/usr/bin/env node
/**
 * 单机引擎冒烟测试 — 在 Node 下直接驱动 LocalEngine 走完
 * 骰子 → 发牌 → 若干轮出牌/认领, 校验状态机不变量。
 *
 * 单机引擎必须保持可在 Node 下被导入 (它 import '/lib/*.ts' 绝对 URL,
 * Node 本身无法解析), 否则它与 server.ts 的流程实现会悄悄漂移。
 * 本脚本配合 scripts/lib/lib-resolver.mjs 完成该目标。
 *
 * 用法: node --import ./scripts/lib/lib-resolver.mjs scripts/e2e/engine-smoke.ts
 */
import { LocalEngine } from '../../public/src/single-player/engine.ts';

const HUMAN_SEAT = 0;
const MAX_DISCARDS = 8;
const GLOBAL_TIMEOUT_MS = 240_000;

const msgs: any[] = [];
const st = {
  yourSeat: -1,
  phase: 'waiting',
  dealer: -1,
  currentTurn: -1,
  hand: [] as any[],
  melds: [] as any[],
  selfOptions: null as any,
  claimOffer: null as any,
  diceTurnSeat: -1,
  gameOver: false,
  lastError: null as string | null,
  winner: -2, // -2 = 未结束, -1 = 流局, >=0 = 胡牌座位
};

function handleMsg(m: any) {
  msgs.push(m);
  switch (m.type) {
    case 'welcome':
      st.yourSeat = m.yourSeat;
      break;
    case 'phase':
      st.phase = m.phase;
      if (m.dealer !== undefined) st.dealer = m.dealer;
      if (m.turn !== undefined) st.currentTurn = m.turn;
      break;
    case 'diceTurn':
      st.diceTurnSeat = m.seat;
      break;
    case 'deal':
      if (m.toSeat === HUMAN_SEAT) st.hand.push(m.tile);
      break;
    case 'drawBc':
      if (m.bySeat === HUMAN_SEAT) st.hand.push(m.tile);
      break;
    case 'discardBc':
      if (m.bySeat === HUMAN_SEAT) {
        st.hand = st.hand.filter((t) => t.id !== m.tileId);
      }
      break;
    case 'meldBc':
      if (m.seat === HUMAN_SEAT) {
        st.melds.push(m);
        // 碰/杠的牌已从手牌取走, 用 tileId 精确剔除
        const ids = new Set((m.tiles || []).map((t: any) => t.id));
        st.hand = st.hand.filter((t) => !ids.has(t.id));
      }
      break;
    case 'selfOptions':
      st.selfOptions = m;
      break;
    case 'claimOffer':
      st.claimOffer = m;
      break;
    case 'turnChange':
      st.currentTurn = m.seat;
      st.selfOptions = null;
      st.claimOffer = null;
      break;
    case 'error':
      st.lastError = m.msg;
      break;
    case 'winBc':
      st.gameOver = true;
      st.winner = m.seat;
      break;
    default:
      break;
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(pred: () => boolean, timeout: number, label: string) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (pred()) return;
    await sleep(25);
  }
  throw new Error(`超时 (${timeout}ms): ${label}`);
}

/** 非抛出版 waitFor, 供"可能合理地不满足"的等待使用 */
async function waitUntil(pred: () => boolean, timeout: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (pred()) return true;
    await sleep(25);
  }
  return false;
}

// ---------------- 主流程 ----------------

const failures: string[] = [];
function check(cond: boolean, label: string) {
  if (cond) console.log(`  ✓ ${label}`);
  else {
    failures.push(label);
    console.log(`  ✗ ${label}`);
  }
}

async function main() {
  const engine = new LocalEngine(HUMAN_SEAT, '冒烟测试', handleMsg);
  const deadline = Date.now() + GLOBAL_TIMEOUT_MS;

  console.log('[1] 启动与入座');
  await waitFor(() => st.yourSeat >= 0, 5000, '收到 welcome');
  check(st.yourSeat === HUMAN_SEAT, `welcome.yourSeat = ${HUMAN_SEAT}`);

  console.log('[2] 骰子阶段 (AI 自动投, 人类需手动投)');
  await waitFor(() => st.phase === 'dice', 5000, '进入 dice 阶段');
  let rolls = 0;
  while (st.phase === 'dice' && Date.now() < deadline) {
    if (st.diceTurnSeat === HUMAN_SEAT) {
      engine.send({ type: 'rollDice' });
      rolls++;
      // 必须等轮到下家再继续: 引擎要等骰子动画 (1700ms) + 余量才推进 diceCursor,
      // 期间重发 rollDice 只会被判"还没轮到你投骰子"。
      await waitUntil(() => st.diceTurnSeat !== HUMAN_SEAT || st.phase !== 'dice', 6000);
    } else {
      await sleep(40);
    }
  }
  check(st.phase === 'deal', '骰子投完进入 deal 阶段');
  // DICE_ORDER = [3,0,1,2], 人类固定 seat 0 → 整轮只该轮到人类 1 次
  check(rolls === 1, `人类手动投骰恰好 1 次 (实际 ${rolls})`);

  console.log('[3] 发牌阶段');
  if (st.dealer === HUMAN_SEAT) engine.send({ type: 'startDeal' });
  await waitFor(() => st.phase === 'play', 30000, '发牌完成进入 play 阶段');
  const isDealer = st.dealer === HUMAN_SEAT;
  const expectLen = isDealer ? 14 : 13;
  check(st.hand.length === expectLen, `人类手牌 ${expectLen} 张 (庄家=${isDealer}, 实际 ${st.hand.length})`);

  console.log('[4] 出牌 / 认领循环');
  let discards = 0; // 被受理的出牌数
  let rejected = 0; // 被服务端判非法的出牌数
  let meldsTaken = 0;
  let wins = 0;

  // 打一手牌, 并**等到回合真的离开人类座位**再返回。
  // 引擎的 advanceTurn 有 950ms 延时, 期间 currentTurn 仍是人类; 若不等就重发,
  // 后续每一手都会被判"不是你的回合", 冒烟测试就退化成在测错误消息。
  async function playOneTurn(): Promise<boolean> {
    if (st.gameOver) return false;
    if (st.claimOffer) {
      const offer = st.claimOffer;
      st.claimOffer = null;
      const action = offer.options.includes('pong') ? 'pong' : 'pass';
      if (action === 'pong') meldsTaken++;
      st.lastError = null;
      engine.send({ type: 'claim', action });
      await waitUntil(() => st.currentTurn !== HUMAN_SEAT || st.gameOver || !!st.lastError, 10000);
      return true;
    }
    if (st.currentTurn !== HUMAN_SEAT || !st.hand.length) return false;
    if (st.selfOptions && st.selfOptions.canWin) {
      st.lastError = null;
      engine.send({ type: 'claim', action: 'win' });
      wins++;
      await waitUntil(() => st.gameOver || !!st.lastError, 6000);
      return true;
    }
    st.lastError = null;
    engine.send({ type: 'discard', tileId: st.hand[st.hand.length - 1].id });
    const moved = await waitUntil(
      () => st.currentTurn !== HUMAN_SEAT || st.gameOver || !!st.claimOffer || !!st.lastError,
      10000
    );
    if (st.lastError) rejected++;
    else if (moved) discards++;
    return true;
  }

  while (!st.gameOver && discards < MAX_DISCARDS && Date.now() < deadline) {
    const acted = await playOneTurn();
    if (!acted) await sleep(40);
  }

  check(discards > 0, `人类成功出牌 ${discards} 次`);
  check(rejected === 0, `出牌全部被受理 (被拒 ${rejected} 次${st.lastError ? ', 末次: ' + st.lastError : ''})`);
  // 手牌长度不变式: 暗牌张数 = (4 - 副露数) * 3 + 1 + (已摸牌 ? 1 : 0)
  const meldCount = st.melds.length;
  const base = (4 - meldCount) * 3 + 1;
  const len = st.hand.length;
  check(len === base || len === base + 1, `手牌长度不变量: ${len} ∈ {${base}, ${base + 1}} (副露 ${meldCount} 组)`);
  const discardBc = msgs.filter((m) => m.type === 'discardBc').length;
  check(discardBc >= discards, `discardBc 广播数 (${discardBc}) >= 人类成功出牌数 (${discards})`);
  check(meldsTaken === meldCount, `本地副露数 (${meldCount}) 与主动碰牌次数 (${meldsTaken}) 一致`);

  console.log('[5] 收尾: 等一局自然结束 (胡牌或流局)');
  while (!st.gameOver && Date.now() < deadline) {
    const acted = await playOneTurn();
    if (!acted) await sleep(40);
  }
  check(st.gameOver, `一局自然结束 (winner=${st.winner}, -1=流局; 自摸 ${wins} 次)`);
  if (st.gameOver) {
    const winBc = msgs.filter((m) => m.type === 'winBc').pop();
    check(!!winBc, '收到 winBc 结算广播');
    check(winBc && Array.isArray(winBc.scores) && winBc.scores.length === 4, 'winBc.scores 是 4 家快照');
  }

  console.log('\n============================================================');
  if (failures.length === 0) {
    console.log('  单机引擎冒烟测试全部通过 ✓');
  } else {
    console.log(`  ${failures.length} 项失败:`);
    failures.forEach((f) => console.log(`    - ${f}`));
  }
  console.log('============================================================');
  process.exit(failures.length > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error('\n✗ 冒烟测试执行失败:', e.message);
  console.error(e.stack);
  process.exit(1);
});

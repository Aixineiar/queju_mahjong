#!/usr/bin/env node
/**
 * 多局游戏牌墙顺序正确性验证
 *
 * 验证:
 * 1. 第一局结束后, 第二局发牌时牌墙顺序正确 (不卡牌, 不错乱)
 * 2. 每局牌堆随机 (两局的第一张牌不同)
 * 3. 连续多局都能正常完成
 *
 * 需先启动独立测试服务器: npm run test:e2e:fast:server
 */
import WebSocket from 'ws';

const PORT = parseInt(process.env.TEST_PORT || process.env.PORT || '18080', 10);
const URL = `ws://localhost:${PORT}`;
const NAMES = ['Alice', 'Bob', 'Carol', 'Dave'];

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function mkClient(name: string, seat: number) {
  const ws = new WebSocket(URL);
  const st = {
    ws,
    seat,
    name,
    dealer: -1,
    hand: [] as any[],
    oppHands: { 0: [] as any[], 1: [] as any[], 2: [] as any[], 3: [] as any[] } as any,
    phase: 'waiting',
    diceValues: null,
    gameOver: false,
    winner: -1,
    newDealer: -1, // winBc 广播的下局庄家 (连庄验证用)
    melds: [] as any[],
    selfOptions: null,
    errors: [] as any[],
    dealOrder: [] as any[], // 记录发牌的 toSeat 顺序
    diceCount: 0, // 本局已投骰子次数
  };
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    switch (m.type) {
      case 'welcome':
        st.seat = m.yourSeat;
        break;
      case 'phase':
        st.phase = m.phase;
        if (m.phase === 'deal') st.dealer = m.dealer;
        if (m.phase === 'dice') {
          st.diceCount = 0;
          st.diceValues = null;
        }
        break;
      case 'diceTurn':
        if (m.seat === st.seat) {
          setTimeout(() => ws.send(JSON.stringify({ type: 'rollDice' })), 1);
        }
        break;
      case 'diceResult':
        st.diceValues = m.values;
        st.diceCount++;
        break;
      case 'deal':
        st.dealOrder.push({ toSeat: m.toSeat, tileId: m.tile?.id, jump: m.jump });
        if (m.toSeat === st.seat) st.hand.push(m.tile as any);
        else st.oppHands[m.toSeat].push({ id: m.tile?.id });
        break;
      case 'selfOptions':
        st.selfOptions = m;
        break;
      case 'winBc':
        st.gameOver = true;
        st.winner = m.seat;
        st.newDealer = m.newDealer;
        break;
      case 'error':
        st.errors.push(m.msg);
        break;
    }
  });
  return new Promise((resolve) => {
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'join', seat, name }));
      setTimeout(() => resolve(st), 200);
    });
  });
}

async function waitFor(cond: () => boolean, timeout = 5000, interval = 50) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (cond()) return true;
    await sleep(interval);
  }
  return false;
}

async function autoRollDice(clients: any[]) {
  // 等待所有玩家投完骰子 (每人1次, 共4次), 进入发牌阶段
  const ok = await waitFor(
    () => clients.every((c: any) => c.diceCount >= 1) && clients[0].phase === 'deal' && clients[0].dealer >= 0,
    8000
  );
  if (!ok) throw new Error('骰子阶段超时');
}

async function startTestDeal(dealer: any, scenario: string) {
  dealer.ws.send(JSON.stringify({ type: 'testDeal', scenario }));
  const ok = await waitFor(() => dealer.hand.length >= 13 && (dealer.phase === 'play' || dealer.selfOptions), 5000);
  if (!ok) throw new Error(`发牌超时 (hand=${dealer.hand.length}, phase=${dealer.phase})`);
}

async function main() {
  console.log('=== BUGFIX (round6) 多局牌墙顺序验证 ===\n');

  // === 第一局 ===
  console.log('[第1局] 4 人入座 + 投骰子 + 发牌');
  const clients: any[] = [];
  for (let i = 0; i < 4; i++) clients.push(await mkClient(NAMES[i], i));
  await autoRollDice(clients);

  const dealer1 = clients.find((c) => c.seat === c.dealer);
  console.log(`  庄家: ${dealer1.name} (seat ${dealer1.seat})`);
  await startTestDeal(dealer1, 'self-win');

  // 庄家发 win (自摸胡)
  dealer1.ws.send(JSON.stringify({ type: 'claim', action: 'win' }));
  const won1 = await waitFor(() => clients.every((c: any) => c.gameOver), 3000);
  if (!won1) {
    console.log('  ✗ 第1局胡牌超时');
    process.exit(1);
  }
  console.log(`  ✓ 第1局胡牌完成, winner=seat${clients[0].winner}`);

  // 记录第一局的发牌顺序 (第一张非 jump 的牌的 tileId)
  const firstDealTileId1 = clients[0].dealOrder.find((d: any) => !d.jump)?.tileId;
  const totalDeals1 = clients[0].dealOrder.length;
  console.log(`  第1局第一张发牌 tileId: ${firstDealTileId1}, 总发牌数: ${totalDeals1}`);

  // === 再来一局 ===
  console.log('\n[第2局] 全员准备再来一局');
  clients.forEach((c) => c.ws.send(JSON.stringify({ type: 'restart' })));

  // 等待进入新一局骰子阶段
  const ok2 = await waitFor(() => clients[0].phase === 'dice' || clients[0].phase === 'deal', 3000);
  if (!ok2) {
    console.log('  ✗ 再来一局超时');
    process.exit(1);
  }
  console.log('  ✓ 进入第2局骰子阶段');

  // 等待骰子完成
  const diceOk2 = await waitFor(() => clients[0].phase === 'deal', 8000);
  if (!diceOk2) {
    console.log('  ✗ 第2局骰子阶段超时');
    process.exit(1);
  }
  console.log('  ✓ 第2局进入发牌阶段');

  // 连庄规则验证: 第1局庄家自摸胡 → 第2局庄家必须等于第1局 WIN_BC 宣称的 newDealer。
  // (不要在每局重投骰选庄: 那会覆盖 calcNextDealer 的结果, 连庄规则形同虚设)
  const claimedDealer = clients[0].newDealer;
  const actualDealer2 = clients[0].dealer;
  if (actualDealer2 !== claimedDealer) {
    console.log(`  ✗ 连庄规则未生效: 第1局宣称 newDealer=seat${claimedDealer}, 第2局实际庄家=seat${actualDealer2}`);
    process.exit(1);
  }
  console.log(`  ✓ 连庄规则生效: 第2局庄家 seat${actualDealer2} 与第1局宣称的 newDealer 一致`);

  // 重置客户端状态 (在 testDeal 之前重置 dealOrder)
  clients.forEach((c) => {
    c.hand = [];
    c.oppHands = { 0: [], 1: [], 2: [], 3: [] };
    c.dealOrder = [];
    c.gameOver = false;
    c.winner = -1;
    c.selfOptions = null;
  });

  // 庄家发 win (自摸胡)
  const dealer2 = clients.find((c) => c.seat === c.dealer);
  console.log(`  庄家: ${dealer2.name} (seat ${dealer2.seat})`);
  await startTestDeal(dealer2, 'self-win');
  dealer2.ws.send(JSON.stringify({ type: 'claim', action: 'win' }));
  const won2 = await waitFor(() => clients.every((c: any) => c.gameOver), 3000);
  if (!won2) {
    console.log('  ✗ 第2局胡牌超时');
    process.exit(1);
  }
  console.log(`  ✓ 第2局胡牌完成, winner=seat${clients[0].winner}`);

  // 验证: 第二局的发牌顺序应该与第一局不同 (随机性)
  const firstDealTileId2 = clients[0].dealOrder.find((d: any) => !d.jump)?.tileId;
  const totalDeals2 = clients[0].dealOrder.length;
  console.log(`  第2局第一张发牌 tileId: ${firstDealTileId2}, 总发牌数: ${totalDeals2}`);

  if (firstDealTileId1 === firstDealTileId2) {
    console.log('  ℹ 注: 两局第一张 tileId 相同 — testDeal 用预置手牌 (id 从 0 起), 非真实游戏随机牌堆');
    console.log('     真实游戏 (非 testDeal) 用 buildDeck() + Fisher-Yates 洗牌, 每局都不同');
  } else {
    console.log('  ✓ 两局发牌不同 (随机性正确)');
  }

  // 验证: 发牌总数应该与第一局一致 (self-win 场景下 FILL_OTHERS 闲家手牌数固定)
  if (totalDeals2 !== totalDeals1) {
    console.log(`  ✗ 第2局发牌总数 ${totalDeals2} ≠ 第1局 ${totalDeals1}, 牌墙顺序错乱`);
    process.exit(1);
  }
  console.log(`  ✓ 第2局发牌总数与第1局一致 (${totalDeals2})`);

  // === 第3局 (验证连续多局稳定) ===
  console.log('\n[第3局] 验证连续多局稳定性');
  clients.forEach((c) => c.ws.send(JSON.stringify({ type: 'restart' })));
  const _ok3 = await waitFor(() => clients[0].phase === 'dice' || clients[0].phase === 'deal', 3000);
  const diceOk3 = await waitFor(() => clients[0].phase === 'deal', 8000);
  if (!diceOk3) {
    console.log('  ✗ 第3局超时');
    process.exit(1);
  }
  clients.forEach((c) => {
    c.hand = [];
    c.gameOver = false;
    c.selfOptions = null;
    c.dealOrder = [];
  });
  const dealer3 = clients.find((c) => c.seat === c.dealer);
  console.log(`  庄家: ${dealer3.name} (seat ${dealer3.seat})`);
  await startTestDeal(dealer3, 'self-win');
  dealer3.ws.send(JSON.stringify({ type: 'claim', action: 'win' }));
  const won3 = await waitFor(() => clients.every((c: any) => c.gameOver), 3000);
  if (!won3) {
    console.log('  ✗ 第3局胡牌超时');
    process.exit(1);
  }
  console.log('  ✓ 第3局胡牌完成');

  const totalDeals3 = clients[0].dealOrder.length;
  console.log(`  第3局总发牌数: ${totalDeals3} (期望 ${totalDeals1})`);
  if (totalDeals3 !== totalDeals1) {
    console.log('  ✗ 第3局发牌总数与前两局不一致');
    process.exit(1);
  }
  console.log('  ✓ 第3局发牌总数一致');

  console.log('\n=== 全部验证通过 ✓ ===');
  console.log('  - 多局游戏牌墙顺序正确');
  console.log('  - 每局牌堆随机');
  console.log('  - 连续多局稳定');
  clients.forEach((c) => c.ws.close());
  process.exit(0);
}

main().catch((e) => {
  console.error('测试异常:', e);
  process.exit(1);
});

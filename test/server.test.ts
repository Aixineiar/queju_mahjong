// ============================================================
// 运行: node --test test/server.test.ts
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEST_SCENARIOS } from '../server/test-deck.ts';

// 由于 server.ts 在导入时会启动 HTTP 服务器, 我们用 dynamic import 并捕获导出的纯函数
const server: any = await import('../server.ts');

const {
  buildDeck,
  buildTestDeck,
  buildReconnectState,
  sanitizeText,
  originAllowed,
  playerOrderOf,
  resetRoundState,
  getState,
  drawForSeat, // 供 seedHands 构造非空局面
} = server;

// ------------------------------------------------------------
// buildDeck: 牌堆生成与洗牌
// ------------------------------------------------------------

test('buildDeck: 返回 136 张牌', () => {
  const deck = buildDeck();
  assert.strictEqual(deck.length, 136);
});

test('buildDeck: 每张牌有 id/type/value', () => {
  const deck = buildDeck();
  for (const t of deck) {
    assert.ok(typeof t.id === 'number', `id 应为 number, 实际 ${typeof t.id}`);
    assert.ok(['wan', 'tong', 'tiao', 'feng'].includes(t.type), `非法 type: ${t.type}`);
    if (t.type === 'feng') {
      assert.ok(['東', '南', '西', '北', '中', '發', '白'].includes(t.value), `非法字牌: ${t.value}`);
    } else {
      assert.ok(t.value >= 1 && t.value <= 9, `非法数字牌: ${t.value}`);
    }
  }
});

test('buildDeck: 4 副齐全 (每种牌 4 张)', () => {
  const deck = buildDeck();
  const counts: Record<string, number> = {};
  for (const t of deck) {
    const key = t.type + '|' + t.value;
    counts[key] = (counts[key] || 0) + 1;
  }
  // 27 种数字牌 (3 花色 x 9 数字) + 7 种字牌 = 34 种, 每种 4 张
  assert.strictEqual(Object.keys(counts).length, 34);
  for (const k of Object.keys(counts)) {
    assert.strictEqual(counts[k], 4, `${k} 应有 4 张, 实际 ${counts[k]}`);
  }
});

test('buildDeck: 每次 id 唯一且从 0 开始', () => {
  const deck = buildDeck();
  const ids = new Set(deck.map((t: any) => t.id));
  assert.strictEqual(ids.size, 136, 'id 应全部唯一');
});

test('buildDeck: 洗牌应产生不同顺序 (概率检验)', () => {
  const d1 = buildDeck().map((t: any) => t.id);
  const d2 = buildDeck().map((t: any) => t.id);
  // 极小概率相同, 136! 远大于 2^128, 实际不可能完全相同
  let diff = 0;
  for (let i = 0; i < d1.length; i++) if (d1[i] !== d2[i]) diff++;
  assert.ok(diff > 100, `两次洗牌应有大量位置不同, 实际差异 ${diff}`);
});

// ------------------------------------------------------------
// buildTestDeck: 测试用预置手牌
// ------------------------------------------------------------

test('buildTestDeck: 返回 preHands (4 家) + rest (剩余牌墙)', () => {
  const { preHands, rest } = buildTestDeck();
  assert.strictEqual(preHands.length, 4);
  assert.strictEqual(preHands[0].length, 14, '庄家应 14 张');
  assert.strictEqual(preHands[1].length, 13, '闲家 1 应 13 张');
  assert.strictEqual(preHands[2].length, 13, '闲家 2 应 13 张');
  assert.strictEqual(preHands[3].length, 13, '闲家 3 应 13 张');
  // 总张数 = 136
  const total = preHands.reduce((s: number, h: any) => s + h.length, 0) + rest.length;
  assert.strictEqual(total, 136);
});

test('buildTestDeck: 庄家手牌是胡牌型 (111/222/333/444万 + 55万)', () => {
  const { preHands } = buildTestDeck();
  const dealer = preHands[0];
  // 应有 4 个刻子 (111, 222, 333, 444) + 1 个对子 (55)
  const counts: Record<string, number> = {};
  for (const t of dealer) {
    const k = t.type + '|' + t.value;
    counts[k] = (counts[k] || 0) + 1;
  }
  assert.strictEqual(counts['wan|1'], 3);
  assert.strictEqual(counts['wan|2'], 3);
  assert.strictEqual(counts['wan|3'], 3);
  assert.strictEqual(counts['wan|4'], 3);
  assert.strictEqual(counts['wan|5'], 2);
});

test('buildTestDeck: 不污染模块级 TILE_COUNTS (多次调用结果一致)', () => {
  const r1 = buildTestDeck();
  const r2 = buildTestDeck();
  assert.deepStrictEqual(
    r1.preHands.map((h: any) => h.length),
    r2.preHands.map((h: any) => h.length)
  );
  assert.strictEqual(r1.rest.length, r2.rest.length);
});

// 表驱动: 遍历全部场景, 锁死「庄 14 闲各 13」契约。
// 任一场景给庄家少一张 (13 张) 都会让广播序列 (庄14+闲13×3=53 张) 第 53 次
// 取牌落空, 发牌触发「发牌中途牌墙耗尽」守卫并提前 finishDeal。
// 该断言保证未来新增/调整场景时契约不再被静默破坏。
test('buildTestDeck: 全部场景满足庄14闲13×3契约 (表驱动)', () => {
  for (const scenario of Object.keys(TEST_SCENARIOS)) {
    const { preHands, rest } = buildTestDeck(scenario);
    assert.strictEqual(preHands[0].length, 14, `[${scenario}] 庄家应 14 张`);
    for (const seat of [1, 2, 3]) {
      assert.strictEqual(preHands[seat].length, 13, `[${scenario}] 闲家${seat}应 13 张`);
    }
    const total = preHands.reduce((s: number, h: any) => s + h.length, 0) + rest.length;
    assert.strictEqual(total, 136, `[${scenario}] 总张数应守恒 136`);
    // 牌墙 rest 不得为空 (杠后补牌至少要有牌可摸)
    assert.ok(rest.length > 0, `[${scenario}] rest 不应为空`);
  }
});

// ------------------------------------------------------------
// sanitizeText: XSS 防护
// ------------------------------------------------------------

test('sanitizeText: HTML 关键字符保持原样 (存储层不转义, 渲染层 textContent 防注入)', () => {
  // 「存储即转义」叠加客户端 textContent 渲染会产生双重转义显示失真。
  // 服务端无 HTML 出口, 存储原文; 注入防护由渲染层 DOM API 承担。
  assert.strictEqual(sanitizeText('<b>x</b>'), '<b>x</b>');
  assert.strictEqual(sanitizeText('"q"'), '"q"');
  assert.strictEqual(sanitizeText("'a'"), "'a'");
  assert.strictEqual(sanitizeText('a&b'), 'a&b');
});

test('sanitizeText: 去除控制字符', () => {
  assert.strictEqual(sanitizeText('a\u0000b\u0001c'), 'abc');
  assert.strictEqual(sanitizeText('a\u007Fb'), 'ab');
  // \n \t 是合法控制字符, 不应被去除 (但 sanitizeText 会去除全部 \u0000-\u001F, 包括 \n \t)
  assert.strictEqual(sanitizeText('a\nb'), 'ab');
});

test('sanitizeText: 长度截断', () => {
  assert.strictEqual(sanitizeText('12345678901234567890', 5), '12345');
  assert.strictEqual(sanitizeText('hello', 10), 'hello');
});

test('sanitizeText: 非字符串输入安全转换', () => {
  assert.strictEqual(sanitizeText(null), '');
  assert.strictEqual(sanitizeText(undefined), '');
  assert.strictEqual(sanitizeText(123), '123');
  assert.strictEqual(sanitizeText({ a: 1 }), '[object Object]');
});

test('sanitizeText: trim 两侧空白', () => {
  assert.strictEqual(sanitizeText('  hello  '), 'hello');
});

// ------------------------------------------------------------
// originAllowed: WebSocket Origin 白名单
// ------------------------------------------------------------

test('originAllowed: 无 Origin 头 localhost 放行 (本地运维工具)', () => {
  assert.strictEqual(originAllowed({ headers: {}, socket: { remoteAddress: '127.0.0.1' } }), true);
  assert.strictEqual(originAllowed({ headers: {}, socket: { remoteAddress: '::1' } }), true);
});

test('originAllowed: 无 Origin 头非 localhost 拒绝 (防非浏览器绕过)', () => {
  assert.strictEqual(originAllowed({ headers: {}, socket: { remoteAddress: '192.168.1.5' } }), false);
});

test('originAllowed: 无 Origin 无 host 拒绝', () => {
  // 无 socket 字段 (异常请求) → false
  assert.strictEqual(originAllowed({ headers: {} }), false);
});

test('originAllowed: 同源 http 放行', () => {
  const req = { headers: { origin: 'http://localhost:8080', host: 'localhost:8080' } };
  assert.strictEqual(originAllowed(req), true);
});

test('originAllowed: 白名单内 Origin 放行, 且不受客户端可控的 Host 头影响', () => {
  // 关键安全属性: 判定只依据白名单, 完全不看 Host。Host 由客户端提供,
  // 经反代/隧道后不可信 —— 若拿它做"同源"判断, 伪造 Host 即可让任意
  // Origin 通过, 构成 CSWSH 漏洞。
  assert.strictEqual(originAllowed({ headers: { origin: 'http://localhost:8080' } }), true);
  assert.strictEqual(
    originAllowed({ headers: { origin: 'http://localhost:8080', host: 'evil.com' } }),
    true,
    '白名单内的 Origin 应放行; Host 头被忽略, 不再参与判定'
  );
});

test('originAllowed: ALLOWED_ORIGINS 可显式配置白名单', () => {
  const saved = process.env.ALLOWED_ORIGINS;
  try {
    process.env.ALLOWED_ORIGINS = 'https://mahjong.example.com, http://192.168.1.10:8080';
    assert.strictEqual(originAllowed({ headers: { origin: 'https://mahjong.example.com' } }), true);
    assert.strictEqual(originAllowed({ headers: { origin: 'http://192.168.1.10:8080' } }), true);
    // 配置白名单后, 连本机默认来源也一并收紧
    assert.strictEqual(originAllowed({ headers: { origin: 'http://localhost:8080' } }), false);
  } finally {
    if (saved === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = saved;
  }
});

test('originAllowed: 跨源拒绝', () => {
  const req = { headers: { origin: 'http://evil.com', host: 'localhost:8080' } };
  assert.strictEqual(originAllowed(req), false);
});

test('originAllowed: 不在白名单的 Origin 一律拒绝 (伪造 Host 不能放行)', () => {
  // Host 完全不参与判定: Origin 自洽也不够, 必须显式出现在白名单里。
  assert.strictEqual(
    originAllowed({ headers: { origin: 'https://example.com', host: 'example.com' } }),
    false,
    '未在 ALLOWED_ORIGINS 中配置的来源应拒绝'
  );
});

// ------------------------------------------------------------
// playerOrderOf: 发牌顺序
// ------------------------------------------------------------

test('playerOrderOf: 庄家为起点, 顺时针 4 家', () => {
  assert.deepStrictEqual(playerOrderOf(0), [0, 1, 2, 3]);
  assert.deepStrictEqual(playerOrderOf(1), [1, 2, 3, 0]);
  assert.deepStrictEqual(playerOrderOf(2), [2, 3, 0, 1]);
  assert.deepStrictEqual(playerOrderOf(3), [3, 0, 1, 2]);
});

test('playerOrderOf: 第一个总是庄家', () => {
  for (let dealer = 0; dealer < 4; dealer++) {
    assert.strictEqual(playerOrderOf(dealer)[0], dealer);
  }
});

// ------------------------------------------------------------
// resetRoundState + getState: 状态重置
// ------------------------------------------------------------

// 用导出的 drawForSeat 构造"非空的真实局面", 让下面这批断言真正有意义。
//
// 必须先构造非空局面: 若各家手牌都是空数组, "handCounts 与 hands 一致"和
// "yourHand 是请求者自己的手牌"比较的都是 [] 与 [], 实现坏成什么样都不会失败,
// 只会把覆盖率数字刷上去。
function seedHands(counts: [number, number, number, number]) {
  resetRoundState();
  for (let i = 0; i < Math.max(...counts); i++) {
    for (let seat = 0; seat < 4; seat++) {
      if (i < counts[seat]) drawForSeat(seat, false);
    }
  }
}

test('resetRoundState: 重置后状态干净 (先污染再重置)', () => {
  // 必须先造出脏状态, 否则"重置后是空的"对任何实现都成立
  seedHands([13, 13, 13, 13]);
  assert.deepStrictEqual(getState().handCounts, [13, 13, 13, 13], '前置条件: 应已发牌');
  resetRoundState();
  const s = getState();
  assert.strictEqual(s.gameOver, false);
  assert.deepStrictEqual(s.handCounts, [0, 0, 0, 0]);
  assert.deepStrictEqual(s.hands, [[], [], [], []]);
  assert.deepStrictEqual(s.melds, [[], [], [], []]);
  assert.strictEqual(s.dealer, -1);
  assert.strictEqual(s.currentTurn, -1);
});

// ------------------------------------------------------------
// buildReconnectState: 重连状态包
// ------------------------------------------------------------

test('buildReconnectState: 返回完整字段 (且值不是 undefined)', () => {
  seedHands([13, 13, 13, 13]);
  const rs = buildReconnectState(0);
  const required = [
    'phase',
    'dealer',
    'currentTurn',
    'gameOver',
    'diceResults',
    'handCounts',
    'yourHand',
    'melds',
    'claimOffer',
    'isMyTurn',
    'mustDiscardOnly',
  ];
  for (const k of required) {
    assert.ok(k in rs, `缺少字段 ${k}`);
    // 旧断言只检查 'k in rs', 值为 undefined 也能通过。这里要求字段确实有值。
    assert.notStrictEqual((rs as any)[k], undefined, `字段 ${k} 不应为 undefined`);
  }
});

test('buildReconnectState: handCounts 与各家实际手牌一致', () => {
  seedHands([13, 13, 12, 13]); // 庄家 13, 让 4 家张数不全相同
  const rs = buildReconnectState(0);
  const s = getState();
  assert.deepStrictEqual(
    rs.handCounts,
    s.hands.map((h: any) => h.length),
    'handCounts 应逐家等于实际手牌张数'
  );
  assert.deepStrictEqual(rs.handCounts, [13, 13, 12, 13]);
});

test('buildReconnectState: yourHand 是请求者自己的手牌 (按座位隔离)', () => {
  // 4 家张数刻意不同, 才能验证"给你的是你自己的那份"而不是别家的
  seedHands([13, 13, 5, 13]);
  const s = getState();

  const rs0 = buildReconnectState(0);
  assert.deepStrictEqual(
    rs0.yourHand,
    s.hands[0].map((t: any) => ({ id: t.id, type: t.type, value: t.value })),
    'seat 0 应拿到自己的手牌'
  );
  assert.strictEqual(rs0.yourHand.length, 13);

  const rs2 = buildReconnectState(2);
  assert.deepStrictEqual(
    rs2.yourHand,
    s.hands[2].map((t: any) => ({ id: t.id, type: t.type, value: t.value })),
    'seat 2 应拿到自己的手牌'
  );
  assert.strictEqual(rs2.yourHand.length, 5, 'seat 2 只发了 5 张, 不能拿到别家的 13 张');
  assert.notDeepStrictEqual(rs0.yourHand, rs2.yourHand, '不同座位的手牌不应相同');
});

test('buildReconnectState: melds 每次都是独立副本 (不共享引用)', () => {
  seedHands([13, 13, 13, 13]);
  const a = buildReconnectState(0);
  const b = buildReconnectState(0);
  // 两份重连包必须完全独立: 改一份不应影响另一份, 也不应影响服务端状态
  a.melds[0].push({ kind: 'pong', tiles: [], fromSeat: 0 } as any);
  assert.strictEqual(b.melds[0].length, 0, '改 a 不应影响 b');
  assert.strictEqual(getState().melds[0].length, 0, '改 a 不应影响服务端状态');
  assert.notStrictEqual(a.melds, b.melds, '两次调用应返回不同的数组对象');
  assert.notStrictEqual(a.melds[0], b.melds[0], '逐家数组也不应共享引用');
});

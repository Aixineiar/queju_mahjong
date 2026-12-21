// ============================================================
// test/fix-review-rules.test.ts — 审查规则内核回归 (R-02 ~ R-07)
// ------------------------------------------------------------
// 逐条覆盖 .code-review 规则分册发现:
//   R-02 暗杠脱敏: MELD_BC / 重连包对非牌主隐藏牌面 (牌主可见)
//   R-03 流局听牌扣除可见牌: 绝张/耗尽牌不再误判为听
//   R-04 无番拦截: 排除庄家身份加成后结构/花色番为 0 不结算
//   R-05 四暗刻档位: 4 暗刻 → 四暗刻 6, 与三/双暗刻档位互斥
//   R-06 抢杠和广播真实 tile: 携带真实 id/type/value, 不用 -1 占位
//   R-07 七对番型互斥: 不计断幺/无字/缺一门/混一色/五门齐
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, TILE } from '../harness/core-harness.ts';
import { calcScore, tenpai, makeTiles, type Tile, type Meld } from '../../lib/mahjong.ts';
import { PHASE, MSG } from '../../public/proto/protocol.mjs';

// 13 张听牌: 等 3 万 (对子)。零副露。
const TENPAI_WAN3 = (): Tile[] =>
  makeTiles([
    ['wan', 1],
    ['wan', 2],
    ['wan', 3],
    ['tong', 4],
    ['tong', 5],
    ['tong', 6],
    ['tiao', 7],
    ['tiao', 8],
    ['tiao', 9],
    ['tong', 2],
    ['tong', 2],
    ['tong', 2],
    ['wan', 3],
  ]);

// 13 张不听牌 (幺九/字混杂, 凑不成面子)。
const NOTEN = (): Tile[] =>
  makeTiles([
    ['wan', 1],
    ['tong', 1],
    ['tiao', 1],
    ['wan', 9],
    ['tong', 9],
    ['tiao', 9],
    ['feng', '東'],
    ['feng', '南'],
    ['feng', '西'],
    ['feng', '北'],
    ['feng', '中'],
    ['feng', '發'],
    ['feng', '白'],
  ]);

const scoreHand = (concealed: Tile[], melds: Meld[] = []) => calcScore({ concealed, melds, selfDraw: true });

// ---------------- R-02 暗杠脱敏 ----------------

test('R-02: 暗杠 MELD_BC — 牌主收真实牌面, 非牌主只收背面', () => {
  const h = createHarness();
  const core = h.core;
  core.hands[0] = [TILE(1, 'wan', 5), TILE(2, 'wan', 5), TILE(3, 'wan', 5), TILE(4, 'wan', 5)];
  core.handCounts[0] = 4;

  const ok = core.doKong(0, 'ckong', TILE(99, 'wan', 5));
  assert.equal(ok, true);

  const meldMsgs = h.ofType('meldBc');
  assert.equal(meldMsgs.length, 2, '应下发牌主/非牌主两版广播');
  const ownerView = meldMsgs.find((m) =>
    (m.tiles as Array<{ id?: number; isBack?: boolean }>).some((t) => typeof t.id === 'number')
  );
  const otherView = meldMsgs.find((m) =>
    (m.tiles as Array<{ id?: number; isBack?: boolean }>).every((t) => t.isBack === true)
  );
  assert.ok(ownerView, '牌主视图应携带真实暗杠牌面');
  assert.ok(otherView, '非牌主视图应只携带背面标记, 不带牌值/id');
});

test('R-02: 重连包 — 非牌主的暗杠牌面被脱敏, 牌主本人可见', () => {
  const h = createHarness();
  const core = h.core;
  core.hands[0] = [TILE(1, 'wan', 5), TILE(2, 'wan', 5), TILE(3, 'wan', 5), TILE(4, 'wan', 5)];
  core.handCounts[0] = 4;
  core.doKong(0, 'ckong', TILE(99, 'wan', 5));

  // 牌主本人重连: 暗杠四张真实牌面可见
  const mine = core.buildReconnectState(0);
  const mineMelds = mine.melds as Array<Array<{ tiles: Array<{ id?: number; isBack?: boolean }> }>>;
  assert.ok(
    mineMelds[0][0].tiles.every((t) => typeof t.id === 'number'),
    '牌主重连包应见真实暗杠'
  );

  // 对手重连: 暗杠只给背面, 不泄露牌值
  const other = core.buildReconnectState(1);
  const otherMelds = other.melds as Array<Array<{ tiles: Array<{ id?: number; isBack?: boolean }> }>>;
  assert.ok(
    otherMelds[0][0].tiles.every((t) => t.isBack === true),
    '对手重连包不得见暗杠牌面'
  );
});

// ---------------- R-03 流局听牌扣除可见牌 ----------------

test('R-03: 听牌判定扣除场上可见牌 — 4 张全现的绝张不再算听', () => {
  const h = createHarness();
  const core = h.core;
  core.resetRoundState(true);
  core.dealer = 0;
  core.hands[0] = TENPAI_WAN3();
  core.hands[1] = NOTEN();
  core.hands[2] = NOTEN();
  core.hands[3] = NOTEN();
  // 4 张 3 万已在弃牌堆 (场上可见), 手牌那张 3 万不可能再摸出
  for (let i = 0; i < 4; i++) core.discards[0].push({ id: 100 + i, type: 'wan', value: 3 });

  core.handleDraw();

  const drawBc = h.broadcasts.find((m) => m.type === MSG.WIN_BC && m.draw === true);
  assert.ok(drawBc, '流局应广播 WIN_BC(draw)');
  const tenpaiFlags = drawBc.tenpai as boolean[];
  assert.equal(tenpaiFlags[0], false, '绝张 3 万已耗尽, 该家不得再被判为听牌');
  assert.equal(tenpaiFlags[1], false);
});

test('R-03: 对照 — 纯函数级: 不传可见计数仍听 3 万, 传入 4 张可见后收敛为空', () => {
  const hand = TENPAI_WAN3();
  // 4 张 3 万已全部在场上可见 → 牌墙剩余 0 张 (传入的是剩余张数, 不是可见张数)
  const visible: Record<string, number> = { 'wan|3': 0 };
  const waitsRaw = tenpai(hand, 0, null);
  const waitsVis = tenpai(hand, 0, visible);
  assert.ok(
    waitsRaw.some((w) => w.type === 'wan' && w.value === 3),
    '无可见计数时应听 3 万'
  );
  assert.equal(waitsVis.length, 0, '4 张 3 万可见后不应再有听牌');
});

// ---------------- R-04 无番拦截 ----------------

test('R-04: 结构/花色番为 0 的成形牌被拦截 — 不结算、广播错误、保留牌局', () => {
  const h = createHarness();
  const core = h.core;
  core.resetRoundState(true);
  core.dealer = 0;
  // 七对手牌, 但注入一份空番结果模拟"无番成形牌"
  core.hands[0] = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 4],
    ['wan', 4],
    ['wan', 5],
    ['wan', 5],
    ['wan', 6],
    ['wan', 6],
    ['wan', 7],
    ['wan', 7],
  ]);
  h.host.calcScore = () => ({ fan: 0, breakdown: [] });

  const before = h.scores[0];
  core.doWin(0, null, -1, true);

  assert.equal(core.gameOver, false, '无番成手不得进入结算态');
  assert.equal(core.phase, PHASE.PLAY, '拦截后保留 PLAY 可行动态');
  assert.equal(h.scores[0], before, '不得入账');
  const err = h.sent.find((s) => s.msg.type === MSG.ERROR);
  assert.ok(err, '应向请求座位回错误');
});

test('R-04: 仅庄家加成 1 番不构成有效成手 (身份加成不计入成手番型)', () => {
  const h = createHarness();
  const core = h.core;
  core.resetRoundState(true);
  core.dealer = 0;
  core.hands[0] = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 4],
    ['wan', 4],
    ['wan', 5],
    ['wan', 5],
    ['wan', 6],
    ['wan', 6],
    ['wan', 7],
    ['wan', 7],
  ]);
  // 仅返回庄家加成: 结构番为 0, 必须被拦截
  h.host.calcScore = () => ({ fan: 1, breakdown: [{ name: '庄家', fan: 1, reason: '身份加成' }] });

  core.doWin(0, null, -1, true);
  assert.equal(core.gameOver, false, '仅庄家加成的牌不得结算');
});

test('R-04: 算番异常兜底 (RULE-08) 不参与无番拦截, 仍按基准 1 番结算', () => {
  const h = createHarness();
  const core = h.core;
  core.resetRoundState(true);
  core.dealer = 0;
  core.hands[0] = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 4],
    ['wan', 4],
    ['wan', 5],
    ['wan', 5],
    ['wan', 6],
    ['wan', 6],
    ['wan', 7],
    ['wan', 7],
  ]);
  h.host.calcScore = () => {
    throw new Error('boom');
  };

  core.doWin(0, null, -1, true);
  assert.equal(core.gameOver, true, '算番异常走兜底结算, 不应被拦截');
});

test('R-04: 合法成手 (七对 + 清一色 + 自摸) 正常结算', () => {
  const h = createHarness();
  const core = h.core;
  core.resetRoundState(true);
  core.dealer = 0;
  core.hands[0] = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 2],
    ['wan', 2],
    ['wan', 3],
    ['wan', 3],
    ['wan', 4],
    ['wan', 4],
    ['wan', 5],
    ['wan', 5],
    ['wan', 6],
    ['wan', 6],
    ['wan', 7],
    ['wan', 7],
  ]);

  core.doWin(0, null, -1, true);
  assert.equal(core.gameOver, true, '合法成手应结算');
  const winBc = h.broadcasts.find((m) => m.type === MSG.WIN_BC);
  assert.ok(winBc, '应广播 WIN_BC');
});

// ---------------- R-05 四暗刻档位 ----------------

test('R-05: 4 组暗刻计四暗刻 6 番, 不再叠加三/双暗刻', () => {
  const hand = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['tong', 2],
    ['tong', 2],
    ['tong', 2],
    ['tiao', 3],
    ['tiao', 3],
    ['tiao', 3],
    ['wan', 4],
    ['wan', 4],
    ['wan', 4],
    ['tong', 5],
    ['tong', 5],
  ]);
  const r = scoreHand(hand);
  const names = r.breakdown.map((b) => b.name);
  assert.ok(names.includes('四暗刻'), '4 组暗刻应计四暗刻');
  assert.ok(!names.includes('三暗刻'), '四暗刻不应再叠加三暗刻');
  assert.ok(!names.includes('双暗刻'), '四暗刻不应再叠加双暗刻');
  const sike = r.breakdown.find((b) => b.name === '四暗刻')!;
  assert.equal(sike.fan, 6, '国标四暗刻 6 番');
});

test('R-05: 3 组暗刻计三暗刻 2 番; 2 组暗刻计双暗刻 1 番 (档位互斥)', () => {
  const three = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['tong', 2],
    ['tong', 2],
    ['tong', 2],
    ['tiao', 3],
    ['tiao', 3],
    ['tiao', 3],
    ['wan', 5],
    ['wan', 6],
    ['wan', 7],
    ['wan', 8],
    ['wan', 8],
  ]);
  const r3 = scoreHand(three);
  const n3 = r3.breakdown.map((b) => b.name);
  assert.ok(n3.includes('三暗刻'));
  assert.ok(!n3.includes('四暗刻'));
  assert.ok(!n3.includes('双暗刻'));

  const two = makeTiles([
    ['wan', 1],
    ['wan', 1],
    ['wan', 1],
    ['tong', 2],
    ['tong', 2],
    ['tong', 2],
    ['wan', 4],
    ['wan', 5],
    ['wan', 6],
    ['tiao', 7],
    ['tiao', 8],
    ['tiao', 9],
    ['wan', 3],
    ['wan', 3],
  ]);
  const r2 = scoreHand(two);
  const n2 = r2.breakdown.map((b) => b.name);
  assert.ok(n2.includes('双暗刻'));
  assert.ok(!n2.includes('三暗刻'));
});

// ---------------- R-06 抢杠和真实 tile ----------------

test('R-06: 抢杠和认领窗口携带真实杠牌 (id/type/value), 不用 -1 占位', () => {
  const h = createHarness();
  const core = h.core;
  // 0 家碰 3 筒, 手里再持一张 3 筒准备续杠
  core.melds[0] = [
    { kind: 'pong', tiles: [TILE(11, 'tong', 3), TILE(12, 'tong', 3), TILE(13, 'tong', 3)], fromSeat: 0 },
  ];
  core.hands[0] = [TILE(14, 'tong', 3), TILE(15, 'wan', 5), TILE(16, 'wan', 6)];
  // 1 家听 3 筒 (对子成手)
  core.hands[1] = makeTiles([
    ['wan', 1],
    ['wan', 2],
    ['wan', 3],
    ['tong', 4],
    ['tong', 5],
    ['tong', 6],
    ['tiao', 7],
    ['tiao', 8],
    ['tiao', 9],
    ['wan', 2],
    ['wan', 2],
    ['wan', 2],
    ['tong', 3],
  ]);
  core.handCounts[1] = 13;

  const ok = core.doKong(0, 'addKong', TILE(14, 'tong', 3));
  assert.equal(ok, true);
  const offer = h.claimOffers.find((o) => o.seat === 1);
  assert.ok(offer, '抢杠和应向 1 家下发认领邀请');
  assert.equal(offer.tile.id, 14, '认领 tile 必须是真实杠牌 id, 不得用 -1 占位');
  assert.equal(offer.tile.type, 'tong');
  assert.equal(offer.tile.value, 3);
});

// ---------------- R-07 七对番型互斥 ----------------

test('R-07: 七对不计断幺/无字/缺一门/混一色/五门齐; 可与清一色/自摸叠加', () => {
  // 七对全筒子 2-8: 无 1/9/字, 仅一花色
  const hand = makeTiles([
    ['tong', 2],
    ['tong', 2],
    ['tong', 3],
    ['tong', 3],
    ['tong', 4],
    ['tong', 4],
    ['tong', 5],
    ['tong', 5],
    ['tong', 6],
    ['tong', 6],
    ['tong', 7],
    ['tong', 7],
    ['tong', 8],
    ['tong', 8],
  ]);
  const r = calcScore({ concealed: hand, melds: [], selfDraw: true });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(names.includes('七对'));
  assert.ok(names.includes('清一色'), '七对可与清一色叠加');
  assert.ok(names.includes('自摸'));
  assert.ok(!names.includes('断幺'), '七对不计断幺');
  assert.ok(!names.includes('无字'), '七对不计无字');
  assert.ok(!names.includes('缺一门'), '七对不计缺一门');
  assert.ok(!names.includes('混一色'), '七对不计混一色');
  assert.ok(!names.includes('五门齐'), '七对不计五门齐');
});

test('R-07: 七对 + 字一色 叠加 (全字对子)', () => {
  const hand = makeTiles([
    ['feng', '東'],
    ['feng', '東'],
    ['feng', '南'],
    ['feng', '南'],
    ['feng', '西'],
    ['feng', '西'],
    ['feng', '北'],
    ['feng', '北'],
    ['feng', '中'],
    ['feng', '中'],
    ['feng', '發'],
    ['feng', '發'],
    ['feng', '白'],
    ['feng', '白'],
  ]);
  const r = calcScore({ concealed: hand, melds: [], selfDraw: false });
  const names = r.breakdown.map((b) => b.name);
  assert.ok(names.includes('七对'));
  assert.ok(names.includes('字一色'));
});

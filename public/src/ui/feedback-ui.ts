// ============================================================
// ui/feedback-ui.ts — 关键时刻表现层: 胡牌结算 / 点炮归属 / 碰杠 callout
// L-08 约定: 模块在 ui/，对应样式统一在 theme/feedback.css（主题 CSS 层），由 game.html 引入。
// ------------------------------------------------------------
// 仅做 DOM 表现, 不读写规则/协议; 全部 createElement + textContent (无 innerHTML)。
// 与 ui.ts / game.css 解耦: 样式全部在 theme/feedback.css, 作用域限定到
// #winOverlay / #winCard / #winInfo / #claimBtns / #feedbackLayer。
//
// 可访问性约定:
//   · 装饰元素 (印章/光带/箭头装饰) 一律 aria-hidden; 文字语义留在 DOM 文本里;
//   · 点炮关系用「点炮者 → 胡牌者」+ 文字 "点炮" 双编码, 不只靠颜色;
//   · 碰杠 callout 层整体 aria-hidden + pointer-events:none (toast/战况日志已播报);
//   · 所有动效只做入场, 结束态即自然状态; prefers-reduced-motion 下静态可读。
// ============================================================

import { T, dirLabel, getLocale, fmtFill } from '../i18n/index.ts';

// ------------------------------------------------------------------
// 文案 (不新增 i18n 文件: 模块内置中英双语, 跟随 i18n 的 active locale)
// ------------------------------------------------------------------
interface FeedbackLabels {
  winnerKicker: string;
  pointWin: string;
  pointPay: string;
  allPay: string;
  winningTile: string;
  handTitle: string;
  fanTitle: string;
  fanCount: string;
  scoreTitle: string;
  roundDelta: string;
  winnerTag: string;
  shooterTag: string;
  shooterRole: string;
  winnerRole: string;
  dealtInArrow: string;
  sealWin: string;
  sealDraw: string;
  sealPong: string;
  sealKong: string;
  meldPong: string;
  meldKong: string;
  meldCkong: string;
  meldAddKong: string;
  fromDeal: string;
  ckongDetail: string;
  addKongDetail: string;
  prevSign: string;
  nextArrow: string;
}

const LABELS: Record<'zh' | 'en', FeedbackLabels> = {
  zh: {
    winnerKicker: '本局赢家',
    pointWin: '点炮胡',
    pointPay: '点炮者付番',
    allPay: '三家付番',
    winningTile: '和牌张',
    handTitle: '赢家手牌',
    fanTitle: '番型明细',
    fanCount: '{n} 项',
    scoreTitle: '各家总分',
    roundDelta: '本局',
    winnerTag: '赢家',
    shooterTag: '点炮',
    shooterRole: '点炮者',
    winnerRole: '胡牌者',
    dealtInArrow: '点炮',
    sealWin: '和',
    sealDraw: '流',
    sealPong: '碰',
    sealKong: '杠',
    meldPong: '碰',
    meldKong: '明杠',
    meldCkong: '暗杠',
    meldAddKong: '续杠',
    fromDeal: '{who} 打出',
    ckongDetail: '四张归位 · 补牌',
    addKongDetail: '碰后补杠 · 补牌',
    prevSign: '←',
    nextArrow: '→',
  },
  en: {
    winnerKicker: 'Winner',
    pointWin: 'Win on discard',
    pointPay: 'Shooter pays',
    allPay: 'All three pay',
    winningTile: 'Winning tile',
    handTitle: 'Winning hand',
    fanTitle: 'Fan breakdown',
    fanCount: '{n} items',
    scoreTitle: 'Running totals',
    roundDelta: 'This round',
    winnerTag: 'Winner',
    shooterTag: 'Dealt in',
    shooterRole: 'Shooter',
    winnerRole: 'Winner',
    dealtInArrow: 'Dealt in',
    sealWin: 'W',
    sealDraw: 'D',
    sealPong: 'P',
    sealKong: 'K',
    meldPong: 'Pung',
    meldKong: 'Exposed Kong',
    meldCkong: 'Concealed Kong',
    meldAddKong: 'Added Kong',
    fromDeal: '{who} discarded',
    ckongDetail: 'Four from hand · replacement draw',
    addKongDetail: 'Upgraded from pung · replacement draw',
    prevSign: '←',
    nextArrow: '→',
  },
};

/** 当前 locale 的反馈文案 (只读副本; 供单元测试/调试) */
export function feedbackLabels(): FeedbackLabels {
  return getLocale() === 'en' ? LABELS.en : LABELS.zh;
}

// ------------------------------------------------------------------
// 小工具
// ------------------------------------------------------------------
type Child = Node | string | null | undefined | false;

function mk<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function add(node: Node, ...children: Child[]): Node {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

function clampSeat(seat: unknown): number {
  const n = typeof seat === 'number' ? seat : Number(seat);
  return Number.isInteger(n) && n >= 0 && n < 4 ? n : -1;
}

// ------------------------------------------------------------------
// 胡牌 / 流局 结算
// ------------------------------------------------------------------
export interface WinHandTile {
  label: string;
  win?: boolean;
}

export interface WinReportInput {
  draw: boolean;
  selfDraw: boolean;
  winnerSeat: number;
  fromSeat: number;
  mySeat: number;
  scores?: number[] | null;
  prevScores?: number[] | null;
  fan?: number | null;
  breakdown?: { name?: string; fan?: number }[] | null;
  winningTile?: string | null;
  scoreError?: boolean;
  tenpai?: boolean[] | null;
  nextDealer?: number | null;
  repeatDealer?: boolean;
  names?: (string | null | undefined)[] | null;
  handTiles?: WinHandTile[] | null;
}

/**
 * 本局分差 = 当前累计分 − 上一张快照 (onWinBc 更新前捕获)。
 * 仅当 4 席齐全、每席差值有限、总和严格为 0 且不全为 0 时返回 — 否则 null (宁可不显示也不编造)。
 */
export function computeRoundDeltas(
  scores: number[] | null | undefined,
  prevScores: number[] | null | undefined
): number[] | null {
  if (!Array.isArray(scores) || !Array.isArray(prevScores)) return null;
  if (scores.length !== 4 || prevScores.length !== 4) return null;
  const out: number[] = [];
  let sum = 0;
  let any = false;
  for (let i = 0; i < 4; i++) {
    const a = Number(scores[i]);
    const b = Number(prevScores[i]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    const d = a - b;
    out.push(d);
    sum += d;
    if (d !== 0) any = true;
  }
  if (sum !== 0 || !any) return null;
  return out;
}

function resolveName(d: WinReportInput, seat: number): string {
  const nm = Array.isArray(d.names) && typeof d.names[seat] === 'string' ? (d.names[seat] as string).trim() : '';
  if (nm) return nm;
  if (seat === d.mySeat) return T.winYou;
  return dirLabel(seat);
}

function buildHero(d: WinReportInput, L: FeedbackLabels, method: string): HTMLElement {
  const hero = mk('header', 'fb-hero');
  hero.dataset.method = method;

  const seal = mk('div', 'fb-seal');
  seal.setAttribute('aria-hidden', 'true');
  add(seal, mk('span', 'fb-seal-ring'), mk('span', 'fb-seal-glyph', d.draw ? L.sealDraw : L.sealWin));
  add(hero, seal);

  const copy = mk('div', 'fb-hero-copy');
  if (d.draw) {
    add(copy, mk('div', 'fb-kicker', T.winDraw));
    add(copy, mk('div', 'fb-winner-name fb-draw-title', T.winInfoDraw));
    add(hero, copy);
    return hero;
  }

  const mine = d.winnerSeat === d.mySeat;
  add(copy, mk('div', 'fb-kicker', mine ? L.winnerKicker + ' · ' + T.winYou : L.winnerKicker));

  const winner = mk('div', 'fb-winner');
  add(
    winner,
    mk('span', 'fb-seat-chip', dirLabel(d.winnerSeat)),
    mk('span', 'fb-winner-name', resolveName(d, d.winnerSeat))
  );
  add(copy, winner);

  const methodRow = mk('div', 'fb-method-row');
  const selfDraw = !!d.selfDraw;
  add(methodRow, mk('span', 'fb-method-badge', selfDraw ? T.winSelfDraw : L.pointWin));
  add(methodRow, mk('span', 'fb-method-note', selfDraw ? L.allPay : L.pointPay));
  const tileLabelText = (d.winningTile || '').trim();
  if (tileLabelText) {
    const chip = mk('span', 'fb-win-tile');
    add(chip, mk('span', 'fb-win-tile-label', L.winningTile), mk('b', 'fb-win-tile-name', tileLabelText));
    add(methodRow, chip);
  }
  add(copy, methodRow);
  add(hero, copy);
  return hero;
}

function buildDuel(d: WinReportInput, L: FeedbackLabels): HTMLElement | null {
  if (d.draw || d.selfDraw) return null;
  const from = clampSeat(d.fromSeat);
  const to = clampSeat(d.winnerSeat);
  if (from < 0 || to < 0 || from === to) return null;

  const duel = mk('div', 'fb-duel');
  duel.dataset.fbDuel = '';
  duel.dataset.fromSeat = String(from);
  duel.dataset.toSeat = String(to);

  const side = (cls: string, role: string, seat: number): HTMLElement => {
    const box = mk('div', 'fb-duel-side ' + cls);
    const who = mk('span', 'fb-duel-who');
    add(who, mk('span', 'fb-duel-seat', dirLabel(seat)), mk('span', 'fb-duel-name', resolveName(d, seat)));
    add(box, mk('span', 'fb-duel-role', role), who);
    return box;
  };

  const arrow = mk('div', 'fb-duel-arrow');
  add(arrow, mk('span', 'fb-duel-arrow-label', L.dealtInArrow), mk('span', 'fb-duel-arrow-glyph', L.nextArrow));

  add(duel, side('fb-duel-shooter', L.shooterRole, from), arrow, side('fb-duel-winner', L.winnerRole, to));
  return duel;
}

function buildHand(d: WinReportInput, L: FeedbackLabels): HTMLElement | null {
  if (d.draw || !Array.isArray(d.handTiles) || d.handTiles.length === 0) return null;
  const sec = mk('section', 'fb-section fb-hand');
  add(sec, mk('h3', 'fb-section-title', L.handTitle));
  const row = mk('div', 'fb-hand-tiles');
  for (const t of d.handTiles) {
    const chip = mk('span', 'fb-hand-tile' + (t.win ? ' is-winning' : ''), t.label);
    if (t.win) {
      chip.dataset.winTile = '';
      chip.setAttribute('aria-label', fmtFill('{tile} · {label}', { tile: t.label, label: L.winningTile }));
      add(chip, mk('span', 'fb-hand-win-mark', '★'));
    }
    add(row, chip);
  }
  add(sec, row);
  return sec;
}

function buildFan(d: WinReportInput, L: FeedbackLabels): HTMLElement | null {
  const rows = Array.isArray(d.breakdown) ? d.breakdown : [];
  if (rows.length === 0) return null;
  const sec = mk('section', 'fb-section fb-fan-sec');
  const head = mk('div', 'fb-section-head');
  add(
    head,
    mk('h3', 'fb-section-title', L.fanTitle),
    mk('span', 'fb-section-meta', fmtFill(L.fanCount, { n: rows.length }))
  );
  add(sec, head);

  const table = mk('div', 'winFan');
  rows.forEach((b, i) => {
    const row = mk('div', 'winFanRow');
    row.style.setProperty('--fb-i', String(i));
    const name = mk('span', 'fname', String(b.name || ''));
    const leader = mk('span', 'leader');
    const fan = mk('span', 'ffan', (Number(b.fan) || 0) + ' ' + T.fanUnit);
    add(row, name, leader, fan);
    add(table, row);
  });
  const total = mk('div', 'winFanTotal');
  add(
    total,
    mk('span', 'winTotalLabel', T.winTotalLabel),
    mk('b', 'winTotalVal', (Number(d.fan) || 0) + ' ' + T.fanUnit)
  );
  add(table, total);
  add(sec, table);
  return sec;
}

function buildScores(d: WinReportInput, L: FeedbackLabels, method: string): HTMLElement | null {
  const scores = Array.isArray(d.scores) ? d.scores : null;
  if (!scores || scores.length === 0) return null;
  const deltas = computeRoundDeltas(scores, d.prevScores);
  const sec = mk('section', 'fb-section fb-scores-sec');
  add(sec, mk('h3', 'fb-section-title', L.scoreTitle));

  const grid = mk('div', 'winScores');
  grid.setAttribute('role', 'list');
  grid.setAttribute('aria-label', L.scoreTitle);
  const n = Math.min(4, scores.length);
  for (let s = 0; s < n; s++) {
    const v = Number(scores[s]) || 0;
    const cell = mk('div', 'wsCell');
    cell.dataset.seat = String(s);
    cell.setAttribute('role', 'listitem');
    if (s === d.mySeat) cell.classList.add('me');
    let tag = '';
    if (method !== 'draw' && s === d.winnerSeat) {
      cell.classList.add('is-winner');
      tag = L.winnerTag;
    } else if (method === 'point' && s === d.fromSeat) {
      cell.classList.add('is-shooter');
      tag = L.shooterTag;
    }
    const headRow = mk('span', 'ws-head');
    add(headRow, mk('span', 'd', dirLabel(s)));
    if (tag) {
      add(headRow, mk('span', 'ws-tag ' + (s === d.winnerSeat ? 'ws-tag-win' : 'ws-tag-shoot'), tag));
    }
    add(cell, headRow);
    add(cell, mk('span', 'delta' + (v > 0 ? ' pos' : v < 0 ? ' neg' : ''), (v > 0 ? '+' : '') + v));
    if (deltas) {
      const dv = deltas[s];
      add(
        cell,
        mk('span', 'ws-sub' + (dv > 0 ? ' pos' : dv < 0 ? ' neg' : ''), L.roundDelta + ' ' + (dv > 0 ? '+' : '') + dv)
      );
    }
    const aria = [dirLabel(s), resolveName(d, s), (v > 0 ? '+' : '') + String(v)];
    if (tag) aria.push(tag);
    if (deltas) aria.push(L.roundDelta + ' ' + (deltas[s] > 0 ? '+' : '') + deltas[s]);
    cell.setAttribute('aria-label', aria.join(' · '));
    add(grid, cell);
  }
  add(sec, grid);
  return sec;
}

function buildTenpai(d: WinReportInput): HTMLElement | null {
  if (!d.draw || !Array.isArray(d.tenpai)) return null;
  const wrap = mk('div', 'fb-tenpai');
  add(wrap, mk('span', 'fb-tenpai-title', T.tenpaiLabel));
  for (let s = 0; s < 4 && s < d.tenpai.length; s++) {
    const yes = !!d.tenpai[s];
    add(
      wrap,
      mk('span', 'fb-tenpai-chip ' + (yes ? 'is-yes' : 'is-no'), dirLabel(s) + ' ' + (yes ? T.tenpaiYes : T.tenpaiNo))
    );
  }
  return wrap;
}

function applyWinData(info: HTMLElement, d: WinReportInput, method: string, point: boolean): void {
  const seat = d.draw ? -1 : clampSeat(d.winnerSeat);
  const fromSeat = point ? clampSeat(d.fromSeat) : -1;
  info.dataset.fbMethod = method;
  info.dataset.fbSeat = String(seat);
  info.dataset.fbFromSeat = String(fromSeat);
  info.dataset.fbSelfdraw = !d.draw && !!d.selfDraw ? '1' : '0';
  const card =
    typeof (info as unknown as { closest?: (s: string) => Element | null }).closest === 'function'
      ? (info as unknown as { closest: (s: string) => Element | null }).closest('#winCard')
      : document.getElementById('winCard');
  if (card && (card as HTMLElement).dataset) {
    const c = card as HTMLElement;
    c.dataset.fbMethod = method;
    c.dataset.fbSeat = String(seat);
    c.dataset.fbFromSeat = String(fromSeat);
    c.dataset.fbSelfdraw = !d.draw && !!d.selfDraw ? '1' : '0';
  }
}

/**
 * 重建 #winInfo 的结算内容 (点炮/自摸/流局同一套层级) 并重触发 #winCard 入场动效。
 * 可重复调用 (新一局/重开): 先清空再生成, 不会叠加旧节点; 同时清掉残留的碰杠 callout。
 */
export function renderWinReport(info: HTMLElement | null | undefined, d: WinReportInput): void {
  if (!info) return;
  clearMeldCallouts();
  const L = feedbackLabels();
  const draw = !!d.draw;
  const selfDraw = !draw && !!d.selfDraw;
  const fromSeat = clampSeat(d.fromSeat);
  const toSeat = clampSeat(d.winnerSeat);
  const point = !draw && !selfDraw && fromSeat >= 0 && toSeat >= 0 && fromSeat !== toSeat;
  const method = draw ? 'draw' : point ? 'point' : selfDraw ? 'selfdraw' : 'point';

  info.textContent = '';
  applyWinData(info, d, method, point);

  const root = mk('div', 'fb-win');
  root.dataset.method = method;
  if (!draw && d.winnerSeat === d.mySeat) root.dataset.mine = '1';

  add(root, buildHero(d, L, method));
  add(root, buildDuel(d, L));
  add(root, buildHand(d, L));
  if (d.scoreError) add(root, mk('div', 'winErr', T.winScoreError));
  add(root, buildFan(d, L));
  add(root, buildScores(d, L, method));
  add(root, buildTenpai(d));

  if (typeof d.nextDealer === 'number' && d.nextDealer >= 0 && !draw) {
    add(
      root,
      mk(
        'div',
        'winNote',
        fmtFill(T.winNextDealerFmt, {
          dir: dirLabel(d.nextDealer),
          repeat: d.repeatDealer ? T.winRepeatDealer : T.winMoveDealer,
        })
      )
    );
  }
  info.appendChild(root);

  // 入场揭示 (重触发: 移除类 → 强制回流 → 加回; 若环境无布局 API 则只加类)
  const card =
    typeof (info as unknown as { closest?: (s: string) => Element | null }).closest === 'function'
      ? (info as unknown as { closest: (s: string) => Element | null }).closest('#winCard')
      : document.getElementById('winCard');
  if (card) {
    const c = card as HTMLElement;
    if (c.classList) {
      c.classList.remove('fb-reveal');
      void c.offsetWidth;
      c.classList.add('fb-reveal');
    }
  }
}

// ------------------------------------------------------------------
// 碰 / 杠 形成 callout (单槽队列, 不拦点击, 自动清理)
// ------------------------------------------------------------------
export interface MeldCalloutInput {
  seat: number;
  /** 'pong' | 'kong' | 'ckong' | 'addKong' (kong + upgrade=true 视作 addKong) */
  kind: string;
  upgrade?: boolean;
  fromSeat?: number;
  mySeat?: number;
  seatName?: string;
  fromName?: string;
  /** 已本地化的牌名 (tileLabel 的结果); 可缺省 */
  tile?: string;
}

export type MeldKind = 'pong' | 'kong' | 'ckong' | 'addKong';

export function resolveMeldKind(kind: unknown, upgrade?: boolean): MeldKind {
  if (upgrade || kind === 'addKong') return 'addKong';
  if (kind === 'ckong') return 'ckong';
  if (kind === 'kong') return 'kong';
  return 'pong';
}

/** 测试可改的时序 (毫秒): 停留 + 退场 */
export const FEEDBACK_TIMING = { holdMs: 1250, leaveMs: 240, queueMax: 2 };

let feedbackLayer: HTMLElement | null = null;
let activeCallout: HTMLElement | null = null;
let calloutQueue: MeldCalloutInput[] = [];
let calloutHoldTimer: ReturnType<typeof setTimeout> | null = null;
let calloutLeaveTimer: ReturnType<typeof setTimeout> | null = null;
let unloadBound = false;

function ensureLayer(): HTMLElement | null {
  if (typeof document === 'undefined' || !document.body) return null;
  if (feedbackLayer && feedbackLayer.isConnected) return feedbackLayer;
  const existing = document.getElementById('feedbackLayer');
  if (existing) {
    feedbackLayer = existing;
    return existing;
  }
  const layer = mk('div', 'fb-layer');
  layer.id = 'feedbackLayer';
  layer.setAttribute('aria-hidden', 'true');
  document.body.appendChild(layer);
  feedbackLayer = layer;
  return layer;
}

function dropLayerIfEmpty(): void {
  if (feedbackLayer && feedbackLayer.childElementCount === 0) {
    if (typeof feedbackLayer.remove === 'function') feedbackLayer.remove();
    else feedbackLayer.parentNode?.removeChild(feedbackLayer);
    feedbackLayer = null;
  }
}

function bindUnload(): void {
  if (unloadBound || typeof window === 'undefined' || !window.addEventListener) return;
  unloadBound = true;
  window.addEventListener('pagehide', () => clearMeldCallouts());
}

function calloutName(seat: number, name: string | undefined, L: FeedbackLabels): string {
  void L;
  const nm = (name || '').trim();
  if (nm) return dirLabel(seat) + ' · ' + nm;
  return dirLabel(seat);
}

function buildMeldCallout(ev: MeldCalloutInput, L: FeedbackLabels): HTMLElement {
  const kind = resolveMeldKind(ev.kind, ev.upgrade);
  const seat = clampSeat(ev.seat);
  const node = mk('div', 'fb-meld');
  node.dataset.kind = kind;
  node.dataset.seat = String(seat);

  const seal = mk('span', 'fb-meld-seal');
  seal.setAttribute('aria-hidden', 'true');
  add(seal, mk('span', 'fb-meld-glyph', kind === 'pong' ? L.sealPong : L.sealKong));

  const info = mk('span', 'fb-meld-info');
  add(info, mk('span', 'fb-meld-kicker', calloutName(seat, ev.seatName, L)));

  const title = mk('span', 'fb-meld-title');
  const word = { pong: L.meldPong, kong: L.meldKong, ckong: L.meldCkong, addKong: L.meldAddKong }[kind];
  add(title, mk('b', 'fb-meld-word', word));
  if (ev.tile) add(title, mk('span', 'fb-meld-tile', ev.tile));
  add(info, title);

  const from = clampSeat(ev.fromSeat);
  let detail = '';
  if (kind === 'ckong') detail = L.ckongDetail;
  else if (kind === 'addKong') detail = L.addKongDetail;
  else if (from >= 0 && from !== seat) {
    const fn = (ev.fromName || '').trim();
    detail = fmtFill(L.fromDeal, { who: fn ? dirLabel(from) + ' · ' + fn : dirLabel(from) });
  }
  if (detail) add(info, mk('span', 'fb-meld-detail', detail));

  add(node, seal, info);
  return node;
}

function removeCalloutNode(node: HTMLElement): void {
  if (typeof node.remove === 'function') node.remove();
  else node.parentNode?.removeChild(node);
}

function startNextCallout(): void {
  if (activeCallout) return;
  const next = calloutQueue.shift();
  if (!next) {
    dropLayerIfEmpty();
    return;
  }
  const layer = ensureLayer();
  if (!layer) {
    calloutQueue = [];
    return;
  }
  const node = buildMeldCallout(next, feedbackLabels());
  node.dataset.state = 'in';
  layer.appendChild(node);
  activeCallout = node;

  calloutHoldTimer = setTimeout(() => {
    calloutHoldTimer = null;
    node.dataset.state = 'out';
    node.classList.add('is-leaving');
    calloutLeaveTimer = setTimeout(() => {
      calloutLeaveTimer = null;
      removeCalloutNode(node);
      if (activeCallout === node) activeCallout = null;
      if (calloutQueue.length) startNextCallout();
      else dropLayerIfEmpty();
    }, FEEDBACK_TIMING.leaveMs);
  }, FEEDBACK_TIMING.holdMs);
}

/** 碰/杠 形成时的题字 callout: 单槽显示, 其余按序排队 (最多 2 条待播, 丢旧留新) */
export function showMeldCallout(ev: MeldCalloutInput): void {
  if (!ev || !Number.isFinite(ev.seat)) return;
  bindUnload();
  calloutQueue.push(ev);
  while (calloutQueue.length > FEEDBACK_TIMING.queueMax) calloutQueue.shift();
  if (!activeCallout) startNextCallout();
}

/** 立即清理所有碰杠 callout (新局/结算弹层/页面离开/测试) */
export function clearMeldCallouts(): void {
  if (calloutHoldTimer) {
    clearTimeout(calloutHoldTimer);
    calloutHoldTimer = null;
  }
  if (calloutLeaveTimer) {
    clearTimeout(calloutLeaveTimer);
    calloutLeaveTimer = null;
  }
  calloutQueue = [];
  if (activeCallout) {
    removeCalloutNode(activeCallout);
    activeCallout = null;
  }
  if (feedbackLayer) {
    feedbackLayer.textContent = '';
    dropLayerIfEmpty();
  }
}

/** 调试/测试用: 当前是否还有活跃的 callout */
export function activeMeldCallout(): HTMLElement | null {
  return activeCallout;
}

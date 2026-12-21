// ============================================================
// public/src/replay.ts — 战报回放页入口 (列表 / 详情 / 错误态)
// ------------------------------------------------------------
// 独立外部模块: 页面不再依赖内联 <script>。CSP 只放行带 nonce 的内联脚本,
// 而 nonce 由服务端按请求随机生成, 内联脚本无法事先持有 —— 只有外链模块
// 能同时满足 CSP 与"可执行"。页面样式与结构留在 replay.html。
// ------------------------------------------------------------
import { T, applyLocaleI18n, fanName, fmtFill, getLocale, roundMetaText } from './i18n/index.ts';
import { tileLabel } from './constants.ts';

// UI-10: 回放页和牌桌/大厅共享 mj_locale；静态标题/说明/加载态走 data-i18n，
// 动态列表/详情/错误/toast 一律取 T 字典，同时设置 <html lang>。
applyLocaleI18n();
document.documentElement.lang = getLocale() === 'en' ? 'en' : 'zh-CN';

interface RecordMeta {
  id: string;
  room?: string | null;
  reason?: string | null;
  endedAt?: number | null;
  winner?: number | null;
  fan?: number | null;
  playerNames?: (string | null)[];
  scores?: number[];
}

interface TileLike {
  id?: number;
  type: string;
  value: string | number;
}

interface MeldLike {
  tiles?: TileLike[];
}

interface ScoreDetail {
  name?: string;
  fan?: number;
}

interface RecordDetail {
  room?: string | null;
  reason?: string | null;
  endedAt?: number | null;
  version?: string | null;
  dealer?: number | null;
  meta?: { roundWind?: string; handNumber?: number; honba?: number } | null;
  players?: Array<{ name?: string | null; score?: number }>;
  lastWinBc?: {
    seat?: number;
    score?: { fan?: number; breakdown?: ScoreDetail[] } | null;
    hands?: TileLike[][];
    melds?: MeldLike[][];
  } | null;
}

const VIEW = document.getElementById('view') as HTMLElement;
const SEAT_KEYS = ['windSouth', 'windWest', 'windNorth', 'windEast'];
function seatLabel(i: number): string {
  return (i >= 0 && i < 4 && T[SEAT_KEYS[i]]) || '?';
}
function localeTag(): string {
  return getLocale() === 'en' ? 'en-US' : 'zh-CN';
}

/** 战报深链: #record=<encodeURIComponent(day/file.json)> */
function recordIdFromHash(): string | null {
  const m = /(?:^#|&)record=([^&]+)/.exec(location.hash);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

function recordUrl(id: string): string {
  return `${location.origin}${location.pathname}#record=${encodeURIComponent(id)}`;
}

/** U-09: 战报 id 形如 day/file.json, 分段 encodeURIComponent 后再拼进 fetch 路径, 保留 '/'。 */
function recordApiUrl(id: string): string {
  const segments = String(id)
    .split('/')
    .map((seg) => encodeURIComponent(seg));
  return `/api/records/${segments.join('/')}`;
}

/** 复制到剪贴板: 优先 Clipboard API, 非安全上下文 (局域网 http) 回退 execCommand */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 回退到 execCommand */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function toast(msg: string): void {
  const node = el('div', 'toast', msg);
  node.setAttribute('role', 'status');
  node.setAttribute('aria-live', 'polite');
  document.body.appendChild(node);
  setTimeout(() => node.remove(), 1800);
}

async function shareRecord(id: string): Promise<void> {
  const ok = await copyText(recordUrl(id));
  toast(ok ? T.replayCopied : T.replayCopyFail);
}

/** 下载该战报的原始 JSON (内容与 /api/records/<id>.json 完全一致) */
function downloadRecord(id: string): void {
  fetch(recordApiUrl(id))
    .then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    })
    .then((text) => {
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = id.split('/')[1] || 'record.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    })
    .catch((e: Error) => showError(fmtFill(T.replayDownloadFailFmt, { err: e.message })));
}

function el(tag: string, cls?: string | null, text?: string | number | null): HTMLElement {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
}

function fmtScore(v: number): HTMLElement {
  const s = el('span', v > 0 ? 'pos' : v < 0 ? 'neg' : '');
  s.textContent = (v > 0 ? '+' : '') + v;
  return s;
}

// ---------- 列表视图 ----------
function renderList(records: RecordMeta[]): void {
  VIEW.textContent = '';
  if (!records.length) {
    VIEW.appendChild(el('div', 'empty', T.replayEmpty));
    return;
  }
  const card = el('div', 'card');
  const table = el('table');
  table.appendChild(el('caption', 'sr-only', T.replayTableCaption));
  const thead = el('thead');
  const hr = el('tr');
  [T.replayColTime, T.replayColRoom, T.replayColResult, T.replayColFan, T.replayColScores, T.replayColShare].forEach(
    (h) => {
      const th = el('th', null, h);
      th.setAttribute('scope', 'col');
      hr.appendChild(th);
    }
  );
  thead.appendChild(hr);
  table.appendChild(thead);
  const tbody = el('tbody');
  records.forEach((r) => {
    const tr = el('tr', 'click');
    const d = r.endedAt ? new Date(r.endedAt) : null;
    const timeText = d ? d.toLocaleString(localeTag()) : '—';
    // UI-11: 结果格是真 <a href="#record=…">，Tab 可达、Enter 触发 click 冒泡到行。
    const rowLink = el('a', 'badge row-link') as HTMLAnchorElement;
    rowLink.href = '#record=' + encodeURIComponent(r.id);
    if (r.reason === 'draw') {
      rowLink.textContent = T.winDraw;
      tr.appendChild(el('td', null, timeText));
      tr.appendChild(el('td', null, r.room || T.replayRoomFallback));
      const resTd = el('td');
      resTd.appendChild(rowLink);
      tr.appendChild(resTd);
      tr.appendChild(el('td', null, '—'));
    } else {
      const winner = typeof r.winner === 'number' && r.winner >= 0 ? seatLabel(r.winner) : '—';
      rowLink.textContent = fmtFill(T.replayWinBadgeFmt, { seat: winner });
      tr.appendChild(el('td', null, timeText));
      tr.appendChild(el('td', null, r.room || T.replayRoomFallback));
      const resTd = el('td');
      resTd.appendChild(rowLink);
      tr.appendChild(resTd);
      tr.appendChild(el('td', null, r.fan != null ? fmtFill(T.replayFanFmt, { n: r.fan }) : '—'));
    }
    const scoreTd = el('td');
    (r.playerNames || []).forEach((name, i) => {
      const s: HTMLElement = el('span', null, (name || seatLabel(i)) + ' ');
      s.appendChild(fmtScore((r.scores || [])[i] || 0));
      scoreTd.appendChild(s);
      if (i < (r.playerNames || []).length - 1) scoreTd.appendChild(document.createTextNode(' · '));
    });
    tr.appendChild(scoreTd);
    // 行内分享: 复制深链, 不触发行点击 (详情) 的冒泡
    const shareTd = el('td');
    const share = el('button', 'share-icon', '⇗') as HTMLButtonElement;
    share.type = 'button';
    share.title = T.replayShareLink;
    share.setAttribute('aria-label', T.replayShareLink);
    share.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void shareRecord(r.id);
    });
    shareTd.appendChild(share);
    tr.appendChild(shareTd);
    tr.addEventListener('click', () => {
      openDetail(r.id);
    });
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  card.appendChild(table);
  VIEW.appendChild(card);
}

// ---------- 详情视图 ----------
function renderDetail(rec: RecordDetail, id?: string): void {
  VIEW.textContent = '';
  const actions = el('div', 'detail-actions');
  // UI-11: 返回列表改成真 <button>, 键盘 Tab/Enter 可达。
  const back = el('button', 'back-link', T.replayBack) as HTMLButtonElement;
  back.type = 'button';
  back.addEventListener('click', loadList);
  actions.appendChild(back);
  if (id) {
    const copyBtn = el('button', 'act-btn', T.replayCopyLink);
    copyBtn.addEventListener('click', () => void shareRecord(id));
    actions.appendChild(copyBtn);
    const dlBtn = el('button', 'act-btn', T.replayDownloadJson);
    dlBtn.addEventListener('click', () => downloadRecord(id));
    actions.appendChild(dlBtn);
  }
  VIEW.appendChild(actions);

  const head = el('div', 'card');
  const lastWin = rec.lastWinBc || {};
  const seat = typeof lastWin.seat === 'number' ? lastWin.seat : -1;
  const title = el(
    'h2',
    null,
    rec.reason === 'draw'
      ? T.winDraw
      : fmtFill(T.replayDetailWinFmt, {
          seat: seat >= 0 ? seatLabel(seat) : '?',
          fan: lastWin.score?.fan ?? '?',
        })
  );
  title.style.marginTop = '0';
  head.appendChild(title);
  const meta = el('div', 'sub');
  const d = rec.endedAt ? new Date(rec.endedAt) : null;
  const metaParts: string[] = [];
  if (rec.room) metaParts.push(fmtFill(T.replayRoomFmt, { room: rec.room }));
  if (rec.meta && rec.meta.roundWind) {
    metaParts.push(roundMetaText(rec.meta.roundWind, rec.meta.handNumber || 1, rec.meta.honba || 0));
  }
  if (d) metaParts.push(d.toLocaleString(localeTag()));
  if (rec.version) metaParts.push('v' + rec.version);
  meta.textContent = metaParts.join(' · ');
  head.appendChild(meta);
  if (lastWin.score && Array.isArray(lastWin.score.breakdown)) {
    lastWin.score.breakdown.forEach((b) => {
      const row = el('div', 'fan-row');
      row.appendChild(el('span', null, fanName(b.name || '')));
      row.appendChild(el('span', 'dots'));
      row.appendChild(el('span', null, fmtFill(T.replayFanFmt, { n: b.fan ?? 0 })));
      head.appendChild(row);
    });
    const total = el('div', 'fan-row');
    total.style.fontWeight = '700';
    total.appendChild(el('span', null, T.winTotalLabel));
    total.appendChild(el('span', 'dots'));
    total.appendChild(el('span', null, fmtFill(T.replayFanFmt, { n: lastWin.score.fan || 0 })));
    head.appendChild(total);
  }
  VIEW.appendChild(head);

  const hands = lastWin.hands || [];
  const melds = lastWin.melds || [];
  const players = rec.players || [];
  for (let s = 0; s < 4; s++) {
    const card = el('div', 'card');
    const head1 = el('div', null);
    head1.style.marginBottom = '6px';
    head1.appendChild(
      el('span', 'badge', seatLabel(s) + (players[s] && players[s].name ? ' · ' + players[s].name : ''))
    );
    if (players[s] && typeof players[s].score === 'number') {
      const sp = el('span');
      sp.style.marginLeft = '10px';
      sp.appendChild(fmtScore(players[s].score as number));
      head1.appendChild(sp);
    }
    if (rec.dealer === s) head1.appendChild(el('span', 'badge', ' ' + T.dealerTag));
    card.appendChild(head1);
    const hand = el('div', 'hand');
    hand.appendChild(el('span', 'lbl', T.replayHand));
    (hands[s] || []).forEach((t) => {
      hand.appendChild(el('span', null, tileLabel(t) + ' '));
    });
    card.appendChild(hand);
    if ((melds[s] || []).length) {
      const mrow = el('div', 'hand');
      mrow.appendChild(el('span', 'lbl', T.replayMeld));
      (melds[s] || []).forEach((md) => {
        mrow.appendChild(el('span', 'meld', (md.tiles || []).map(tileLabel).join(' ') + ' '));
      });
      card.appendChild(mrow);
    }
    VIEW.appendChild(card);
  }
}

function showError(msg: string): void {
  VIEW.textContent = '';
  VIEW.appendChild(el('div', 'err', msg));
}

function loadList(): void {
  // 回到列表时清掉深链, 刷新页面回到列表而不是又打开同一条战报
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  fetch('/api/records?limit=200')
    .then((r) => {
      if (r.status === 401) throw new Error(T.replayLoadAuth);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then((j: { records?: RecordMeta[] }) => {
      renderList(j.records || []);
    })
    .catch((e: Error) => {
      showError(fmtFill(T.replayListFailFmt, { err: e.message }));
    });
}

function openDetail(id: string): void {
  // 深链: 分享出去的链接直接打开同一条战报
  history.replaceState(null, '', recordUrl(id));
  fetch(recordApiUrl(id))
    .then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then((rec: RecordDetail) => renderDetail(rec, id))
    .catch((e: Error) => {
      showError(fmtFill(T.replayDetailFailFmt, { err: e.message }));
    });
}

// U-09: 按当前 hash 路由 — 浏览器前进/后退、列表↔详情切换后重新 openDetail/loadList,
// 不再需要刷新页面才回到列表。
function routeByHash(): void {
  const id = recordIdFromHash();
  if (id) openDetail(id);
  else loadList();
}
window.addEventListener('hashchange', routeByHash);
window.addEventListener('popstate', routeByHash);

// 首屏: 有 #record= 深链则直接打开详情, 否则列出全部战报
const deepLink = recordIdFromHash();
if (deepLink) openDetail(deepLink);
else loadList();

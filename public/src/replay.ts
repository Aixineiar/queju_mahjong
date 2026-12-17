// ============================================================
// public/src/replay.ts — 战报回放页入口 (列表 / 详情 / 错误态)
// ------------------------------------------------------------
// 独立外部模块: 页面不再依赖内联 <script>。CSP 只放行带 nonce 的内联脚本,
// 而 nonce 由服务端按请求随机生成, 内联脚本无法事先持有 —— 只有外链模块
// 能同时满足 CSP 与"可执行"。页面样式与结构留在 replay.html。
// ------------------------------------------------------------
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
  type?: string;
  value?: string | number;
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
const DIR = ['南', '西', '北', '东'];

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
  document.body.appendChild(node);
  setTimeout(() => node.remove(), 1800);
}

async function shareRecord(id: string): Promise<void> {
  const ok = await copyText(recordUrl(id));
  toast(ok ? '链接已复制' : '复制失败, 请手动复制地址栏链接');
}

/** 下载该战报的原始 JSON (内容与 /api/records/<id>.json 完全一致) */
function downloadRecord(id: string): void {
  fetch('/api/records/' + id)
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
    .catch((e: Error) => showError('战报下载失败: ' + e.message));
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
    VIEW.appendChild(el('div', 'empty', '暂无战报 — 完成一局胡牌或流局后自动生成'));
    return;
  }
  const card = el('div', 'card');
  const table = el('table');
  const thead = el('thead');
  const hr = el('tr');
  ['时间', '房间', '结果', '番数', '各家总分', ''].forEach((h) => {
    hr.appendChild(el('th', null, h));
  });
  thead.appendChild(hr);
  table.appendChild(thead);
  const tbody = el('tbody');
  records.forEach((r) => {
    const tr = el('tr', 'click');
    const d = r.endedAt ? new Date(r.endedAt) : null;
    tr.appendChild(el('td', null, d ? d.toLocaleString() : '—'));
    tr.appendChild(el('td', null, r.room || 'default'));
    if (r.reason === 'draw') {
      tr.appendChild(el('td', null, '流局'));
      tr.appendChild(el('td', null, '—'));
    } else {
      const winner = typeof r.winner === 'number' && r.winner >= 0 ? DIR[r.winner] : '—';
      const resTd = el('td');
      resTd.appendChild(el('span', 'badge', winner + ' 胡'));
      tr.appendChild(resTd);
      tr.appendChild(el('td', null, r.fan != null ? r.fan + ' 番' : '—'));
    }
    const scoreTd = el('td');
    (r.playerNames || []).forEach((name, i) => {
      const s: HTMLElement = el('span', null, (name || DIR[i]) + ' ');
      s.appendChild(fmtScore((r.scores || [])[i] || 0));
      scoreTd.appendChild(s);
      if (i < (r.playerNames || []).length - 1) scoreTd.appendChild(document.createTextNode(' · '));
    });
    tr.appendChild(scoreTd);
    // 行内分享: 复制深链, 不触发行点击 (详情) 的冒泡
    const shareTd = el('td');
    const share = el('button', 'share-icon', '⇗');
    share.title = '复制该战报链接';
    share.setAttribute('aria-label', '复制该战报链接');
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
  const back = el('div', 'back-link', '← 返回列表');
  back.addEventListener('click', loadList);
  actions.appendChild(back);
  if (id) {
    const copyBtn = el('button', 'act-btn', '复制链接');
    copyBtn.addEventListener('click', () => void shareRecord(id));
    actions.appendChild(copyBtn);
    const dlBtn = el('button', 'act-btn', '下载 JSON');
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
    rec.reason === 'draw' ? '流局' : (DIR[seat] || '?') + ' 胡牌 · ' + (lastWin.score ? lastWin.score.fan : '?') + ' 番'
  );
  title.style.marginTop = '0';
  head.appendChild(title);
  const meta = el('div', 'sub');
  const d = rec.endedAt ? new Date(rec.endedAt) : null;
  const metaParts: string[] = [];
  if (rec.room) metaParts.push('房间 ' + rec.room);
  if (rec.meta) {
    metaParts.push((rec.meta.roundWind || '') + '圈' + (rec.meta.handNumber || '') + '局 · 本' + (rec.meta.honba || 0));
  }
  if (d) metaParts.push(d.toLocaleString());
  if (rec.version) metaParts.push('v' + rec.version);
  meta.textContent = metaParts.join(' · ');
  head.appendChild(meta);
  if (lastWin.score && Array.isArray(lastWin.score.breakdown)) {
    lastWin.score.breakdown.forEach((b) => {
      const row = el('div', 'fan-row');
      row.appendChild(el('span', null, b.name));
      row.appendChild(el('span', 'dots'));
      row.appendChild(el('span', null, (b.fan ?? 0) + ' 番'));
      head.appendChild(row);
    });
    const total = el('div', 'fan-row');
    total.style.fontWeight = '700';
    total.appendChild(el('span', null, '合计'));
    total.appendChild(el('span', 'dots'));
    total.appendChild(el('span', null, (lastWin.score.fan || 0) + ' 番'));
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
    head1.appendChild(el('span', 'badge', DIR[s] + (players[s] && players[s].name ? ' · ' + players[s].name : '')));
    if (players[s] && typeof players[s].score === 'number') {
      const sp = el('span');
      sp.style.marginLeft = '10px';
      sp.appendChild(fmtScore(players[s].score as number));
      head1.appendChild(sp);
    }
    if (rec.dealer === s) head1.appendChild(el('span', 'badge', ' 庄'));
    card.appendChild(head1);
    const hand = el('div', 'hand');
    hand.appendChild(el('span', 'lbl', '暗手'));
    (hands[s] || []).forEach((t) => {
      hand.appendChild(el('span', null, tileLabel(t) + ' '));
    });
    card.appendChild(hand);
    if ((melds[s] || []).length) {
      const mrow = el('div', 'hand');
      mrow.appendChild(el('span', 'lbl', '副露'));
      (melds[s] || []).forEach((md) => {
        mrow.appendChild(el('span', 'meld', (md.tiles || []).map(tileLabel).join('') + ' '));
      });
      card.appendChild(mrow);
    }
    VIEW.appendChild(card);
  }
}

function tileLabel(t: TileLike | null | undefined): string {
  if (!t) return '';
  if (t.type === 'feng') return String(t.value ?? '');
  const suit = ({ wan: '万', tong: '筒', tiao: '条' } as Record<string, string>)[t.type || ''] || '';
  return String(t.value ?? '') + suit;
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
      if (r.status === 401) throw new Error('需要鉴权: 服务端已设置 ROOMS_API_TOKEN');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then((j: { records?: RecordMeta[] }) => {
      renderList(j.records || []);
    })
    .catch((e: Error) => {
      showError('战报列表加载失败: ' + e.message);
    });
}

function openDetail(id: string): void {
  // 深链: 分享出去的链接直接打开同一条战报
  history.replaceState(null, '', recordUrl(id));
  fetch('/api/records/' + id)
    .then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then((rec: RecordDetail) => renderDetail(rec, id))
    .catch((e: Error) => {
      showError('战报加载失败: ' + e.message);
    });
}

// 首屏: 有 #record= 深链则直接打开详情, 否则列出全部战报
const deepLink = recordIdFromHash();
if (deepLink) openDetail(deepLink);
else loadList();

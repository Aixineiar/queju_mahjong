// ============================================================
// fix-ui-p1-hint-only.test.ts — NEW-003 非限时“继续”条 最小 Fake DOM 回归
// ------------------------------------------------------------
// 直接驱动真实 ui.ts: hintOnly 时 role=group / 不聚焦 / 无快捷键 / 无 assertive;
// 同一路径的限时条仍 alertdialog + 自动聚焦首选 (P0 UI-02 回归)。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../../public/src/i18n/index.ts';
import { showClaimBar, hideClaimBar } from '../../public/src/ui.ts';

class MiniClassList {
  set = new Set<string>();
  add(...names: string[]) {
    for (const n of names) if (n) this.set.add(n);
  }
  remove(...names: string[]) {
    for (const n of names) this.set.delete(n);
  }
  contains(n: string) {
    return this.set.has(n);
  }
  toggle(n: string, force?: boolean) {
    const on = force === undefined ? !this.set.has(n) : !!force;
    if (on) this.set.add(n);
    else this.set.delete(n);
    return on;
  }
}

let currentDoc: MiniDocument;
class MiniEl {
  tagName: string;
  id = '';
  className = '';
  children: MiniEl[] = [];
  parentElement: MiniEl | null = null;
  classList = new MiniClassList();
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  hidden = false;
  disabled = false;
  onclick: (() => void) | null = null;
  private _text = '';
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get textContent() {
    return this._text;
  }
  set textContent(v: string) {
    this._text = v == null ? '' : String(v);
    for (const c of this.children) c.parentElement = null;
    this.children = [];
  }
  appendChild(c: MiniEl) {
    c.parentElement = this;
    this.children.push(c);
    return c;
  }
  append(...nodes: MiniEl[]) {
    for (const n of nodes) this.appendChild(n);
  }
  contains(node: MiniEl | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  get isConnected(): boolean {
    let cur: MiniEl | null = this.parentElement;
    while (cur?.parentElement) cur = cur.parentElement;
    return cur === currentDoc.documentElement;
  }
  setAttribute(n: string, v: string) {
    this.attrs.set(n, String(v));
  }
  getAttribute(n: string) {
    return this.attrs.has(n) ? this.attrs.get(n)! : null;
  }
  removeAttribute(n: string) {
    this.attrs.delete(n);
  }
  hasAttribute(n: string) {
    return this.attrs.has(n);
  }
  focus(_opts?: unknown) {
    if (!this.disabled) currentDoc.activeElement = this;
  }
  click() {
    if (!this.disabled) this.onclick?.();
  }
}

class MiniDocument {
  documentElement = new MiniEl('html');
  body = new MiniEl('body');
  activeElement: MiniEl | null = null;
  byId = new Map<string, MiniEl>();
  constructor() {
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }
  createElement(tag: string) {
    return new MiniEl(tag);
  }
  getElementById(id: string) {
    const stack: MiniEl[] = [this.documentElement];
    while (stack.length) {
      const n = stack.pop()!;
      if (n.id === id) return n;
      for (const c of n.children) stack.push(c);
    }
    return null;
  }
  querySelector(_s: string) {
    return null;
  }
}

function mount(tag: string, id: string, parent?: MiniEl): MiniEl {
  const e = currentDoc.createElement(tag);
  e.id = id;
  (parent || currentDoc.body).appendChild(e);
  return e;
}

setLocale('zh');
const dom = new MiniDocument();
currentDoc = dom;
(globalThis as any).document = dom;
(globalThis as any).window = {
  matchMedia: () => ({ matches: false }),
  innerWidth: 1280,
  innerHeight: 800,
  addEventListener: () => {},
};

const prev = mount('button', 'prevAction');
prev.textContent = '整理';
const bar = mount('div', 'claimBar');
const sub = mount('div', 'claimSub', bar);
const btns = mount('div', 'claimBtns', bar);
const live = mount('div', 'claimLive');

test('NEW-003: 非限时听牌“继续”条 hintOnly — role=group, 不抢焦点, 无快捷键/无 assertive, 无倒计时', () => {
  dom.activeElement = prev;
  const events: string[] = [];
  showClaimBar([{ label: '继续', cls: 'pass', onClick: () => events.push('continue') }], '打3万听9万', null, {
    hintOnly: true,
  });
  assert.ok(bar.classList.contains('show'));
  assert.equal(bar.getAttribute('role'), 'group');
  assert.equal(bar.getAttribute('aria-label'), '听牌提示');
  assert.equal(bar.getAttribute('aria-modal'), null, '非 alertdialog 不应保留 aria-modal');
  assert.equal(dom.activeElement, prev, 'hintOnly 不得把焦点从上一控件抢走');
  assert.equal(btns.children.length, 1);
  assert.equal(btns.children[0].getAttribute('aria-keyshortcuts'), null, 'hintOnly 不注册数字/Esc 快捷键');
  assert.equal(live.textContent, '', '不得写 assertive live 播报');
  assert.equal(sub.textContent, '打3万听9万', '无倒计时后缀');
  // 按钮仍是真实 button, 可被用户 Tab/Enter 访问
  assert.equal(btns.children[0].tagName, 'BUTTON');
});

test('NEW-003 对照: 同一 showClaimBar 的限时条仍 alertdialog + 自动聚焦首选 + live + 快捷键', () => {
  try {
    showClaimBar(
      [
        { label: '自摸胡', cls: 'win', onClick: () => {} },
        { label: '过', cls: 'pass', onClick: () => {} },
      ],
      '可操作',
      { remainingMs: 8000 }
    );
    assert.equal(bar.getAttribute('role'), 'alertdialog');
    assert.equal(bar.getAttribute('aria-modal'), 'false');
    assert.equal(dom.activeElement, btns.children[0], '限时条自动聚焦首选按钮');
    assert.equal(btns.children[0].getAttribute('aria-keyshortcuts'), '1');
    assert.equal(btns.children[1].getAttribute('aria-keyshortcuts'), '2 Escape');
    assert.match(live.textContent, /剩余 8 秒/);
    assert.match(sub.textContent, /（8s）$/);
  } finally {
    hideClaimBar();
  }
  assert.equal(bar.classList.contains('show'), false);
});

// ============================================================
// fix-ui-p0-claim-a11y.test.ts — P0-FIX-02 (UI-01/UI-02) 操作条 DOM 回归
// ------------------------------------------------------------
// 不引入新依赖: 用最小 Fake DOM 直接驱动真实 public/src/ui.ts 的 showClaimBar /
// hideClaimBar / startTurnCountdown / handleClaimShortcut + initHud 监听注册。
// 覆盖: 出现即聚焦首选按钮、aria-keyshortcuts、assertive live 文案、数字/Esc
// 快捷键、关闭归还焦点、到点只禁用不消失、钟偏 ±20s 下 remainingMs 倒计时正常。
// 真实浏览器的 Tab 顺序/读屏/重连整链路未在 Node 中运行 (见回执未验证限制)。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setLocale } from '../../public/src/i18n/index.ts';
import {
  showClaimBar,
  hideClaimBar,
  initHud,
  startTurnCountdown,
  stopTurnCountdown,
  syncTurnClock,
} from '../../public/src/ui.ts';
import { gameState } from '../../public/src/state/game-state.ts';
import { PHASE } from '../../public/src/constants.ts';

let activeDoc: FakeDocument | null = null;

class FakeClassList {
  private set = new Set<string>();
  add(...names: string[]): void {
    for (const n of names) if (n) this.set.add(n);
  }
  remove(...names: string[]): void {
    for (const n of names) this.set.delete(n);
  }
  contains(name: string): boolean {
    return this.set.has(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const on = force === undefined ? !this.set.has(name) : !!force;
    if (on) this.set.add(name);
    else this.set.delete(name);
    return on;
  }
}

class FakeElement {
  tagName: string;
  id = '';
  className = '';
  title = '';
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  readonly classList = new FakeClassList();
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly listeners: Record<string, Array<(e: any) => void>> = {};
  hidden = false;
  disabled = false;
  isContentEditable = false;
  onclick: (() => void) | null = null;
  private _text = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get textContent(): string {
    return this._text;
  }
  set textContent(v: string) {
    this._text = v == null ? '' : String(v);
    for (const c of this.children) c.parentElement = null;
    this.children = [];
    // 真实浏览器: 焦点节点被移出 DOM 后 activeElement 回落到 body
    if (activeDoc && activeDoc.activeElement !== activeDoc.body && !activeDoc.body.contains(activeDoc.activeElement)) {
      activeDoc.activeElement = activeDoc.body;
    }
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  contains(node: FakeElement | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  get isConnected(): boolean {
    let cur: FakeElement | null = this.parentElement;
    while (cur?.parentElement) cur = cur.parentElement;
    return !!activeDoc && cur === activeDoc.documentElement;
  }
  setAttribute(name: string, value: unknown): void {
    this.attrs.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  addEventListener(type: string, fn: (e: any) => void): void {
    (this.listeners[type] ??= []).push(fn);
  }
  focus(_opts?: unknown): void {
    if (this.disabled) return;
    if (activeDoc) activeDoc.activeElement = this;
  }
  blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = activeDoc.body;
  }
  click(): void {
    if (this.disabled) return;
    if (this.onclick) this.onclick();
    for (const fn of this.listeners.click ?? []) fn({ target: this });
  }
}

class FakeDocument {
  documentElement: FakeElement;
  body: FakeElement;
  activeElement: FakeElement;
  readonly listeners: Record<string, Array<(e: any) => void>> = {};

  constructor() {
    this.documentElement = new FakeElement('html');
    this.body = new FakeElement('body');
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }
  getElementById(id: string): FakeElement | null {
    const stack: FakeElement[] = [this.documentElement];
    while (stack.length) {
      const n = stack.pop()!;
      if (n.id === id) return n;
      for (const c of n.children) stack.push(c);
    }
    return null;
  }
  querySelector(_sel: string): null {
    return null;
  }
  querySelectorAll<T = FakeElement>(_sel: string): T[] {
    return [];
  }
  addEventListener(type: string, fn: (e: any) => void): void {
    (this.listeners[type] ??= []).push(fn);
  }
  removeEventListener(): void {}
  dispatchKey(key: string, init: Record<string, any> = {}): any {
    const ev: any = {
      key,
      target: init.target ?? this.activeElement ?? this.body,
      defaultPrevented: false,
      repeat: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      preventDefault() {
        ev.defaultPrevented = true;
      },
      stopPropagation() {},
      ...init,
    };
    for (const fn of [...(this.listeners.keydown ?? [])]) fn(ev);
    return ev;
  }
}

// ---- 搭建最小页面结构, 调用真实 initHud() (注册 keydown / 渲染 4 行玩家) ----
const dom = new FakeDocument();
activeDoc = dom;
(globalThis as any).document = dom;
(globalThis as any).window = {
  innerWidth: 1280,
  innerHeight: 800,
  matchMedia: (_q: string) => ({ matches: false }),
  addEventListener: () => {},
  removeEventListener: () => {},
};
const ls = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => ls.get(k) ?? null,
  setItem: (k: string, v: string) => ls.set(k, String(v)),
  removeItem: (k: string) => ls.delete(k),
};

function makeEl(tag: string, id: string, parent: FakeElement = dom.body): FakeElement {
  const e = dom.createElement(tag);
  e.id = id;
  parent.appendChild(e);
  return e;
}

const prevFocus = makeEl('button', 'prevFocus');
prevFocus.textContent = '上一控件';
const claimBar = makeEl('div', 'claimBar');
const claimSub = makeEl('div', 'claimSub', claimBar);
const claimBtns = makeEl('div', 'claimBtns', claimBar);
const claimLive = makeEl('div', 'claimLive');
claimLive.setAttribute('aria-live', 'assertive');
const countdownWrap = makeEl('div', 'countdownWrap');
const countdownText = makeEl('span', 'countdownText', countdownWrap);
const countdownBar = makeEl('span', 'countdownBar', countdownWrap);
const playersBox = makeEl('div', 'playersBox');

setLocale('zh');
initHud();

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function fourClaimButtons(events: string[]) {
  return [
    { label: '胡', cls: 'win', onClick: () => events.push('win') },
    { label: '杠', onClick: () => events.push('kong') },
    { label: '碰', onClick: () => events.push('pong') },
    { label: '过', cls: 'pass', onClick: () => events.push('pass') },
  ];
}

test('UI-02: 操作条出现即聚焦首选按钮 + live/aria-keyshortcuts + 数字键触发 + 关闭归还焦点', () => {
  prevFocus.focus();
  assert.equal(dom.activeElement, prevFocus);
  const events: string[] = [];
  showClaimBar(fourClaimButtons(events), '西 打出 4万', { remainingMs: 8000 });
  assert.ok(claimBar.classList.contains('show'), '操作条可见');
  assert.equal(dom.activeElement, claimBtns.children[0], '焦点直接落在首选按钮(胡)');
  assert.equal(claimBtns.children[0].textContent, '胡');
  assert.equal(claimBtns.children[0].getAttribute('aria-keyshortcuts'), '1');
  assert.equal(claimBtns.children[1].getAttribute('aria-keyshortcuts'), '2');
  assert.equal(claimBtns.children[2].getAttribute('aria-keyshortcuts'), '3');
  assert.equal(claimBtns.children[3].getAttribute('aria-keyshortcuts'), '4 Escape');
  assert.equal(claimBar.getAttribute('aria-label'), '操作选择');
  assert.match(claimSub.textContent, /（8s）$/);
  assert.match(claimLive.textContent, /剩余 8 秒/);
  assert.match(claimLive.textContent, /按数字键 1–4 选择，Esc 过/);
  assert.match(claimLive.textContent, /胡 \/ 杠 \/ 碰 \/ 过/);

  const ev = dom.dispatchKey('2');
  assert.equal(ev.defaultPrevented, true, '数字快捷键命中后阻止默认行为');
  assert.deepEqual(events, ['kong']);
  assert.equal(claimBar.classList.contains('show'), false, '选择后收起');
  assert.equal(dom.activeElement, prevFocus, '关闭后焦点还给出现前的控件');
  assert.equal(claimLive.textContent, '');
});

test('UI-02: Esc 触发“过”, 关闭后归还焦点', () => {
  prevFocus.focus();
  const events: string[] = [];
  showClaimBar(fourClaimButtons(events), '西 打出 4万', { remainingMs: 5000 });
  const ev = dom.dispatchKey('Escape');
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(events, ['pass']);
  assert.equal(claimBar.classList.contains('show'), false);
  assert.equal(dom.activeElement, prevFocus);
});

test('UI-01: Date.now 偏快 +20s / 偏慢 -20s 时, remainingMs 路径仍显示 (8s) 且不瞬失', () => {
  const realNow = Date.now;
  try {
    prevFocus.focus();
    const events: string[] = [];
    Date.now = () => realNow() + 20_000;
    showClaimBar(fourClaimButtons(events), '西 打出 4万', { remainingMs: 8000, deadline: realNow() + 8000 });
    assert.ok(claimBar.classList.contains('show'), '钟快 20s: 不因旧 deadline 瞬失');
    assert.match(claimSub.textContent, /（8s）$/);
    assert.equal(dom.activeElement, claimBtns.children[0]);

    Date.now = () => realNow() - 20_000;
    showClaimBar(fourClaimButtons(events), '西 打出 4万', { remainingMs: 8000, deadline: realNow() + 8000 });
    assert.match(claimSub.textContent, /（8s）$/);
    assert.ok(claimBar.classList.contains('show'));
    dom.dispatchKey('1');
    assert.deepEqual(events, ['win']);
    assert.equal(dom.activeElement, prevFocus);
  } finally {
    Date.now = realNow;
    hideClaimBar();
  }
});

test('UI-01: 到点只标过期/禁用按钮, 不自动隐藏; 权威 hideClaimBar 才收起', async () => {
  prevFocus.focus();
  const events: string[] = [];
  const btns = [
    { label: '自摸胡', cls: 'win', onClick: () => events.push('selfWin') },
    { label: '过', cls: 'pass', onClick: () => events.push('pass') },
  ];
  showClaimBar(btns, '可操作', { remainingMs: 100 });
  assert.match(claimSub.textContent, /（1s）$/);
  await sleep(320);
  assert.ok(claimBar.classList.contains('show'), '到点不自动消失, 等权威消息');
  assert.ok(claimBar.classList.contains('expired'), '到点标 expired');
  assert.ok(
    claimBtns.children.every((b) => b.disabled),
    '到点按钮视觉/实际禁用'
  );
  assert.match(claimSub.textContent, /（0s）$/);
  assert.equal(claimLive.textContent, '操作时间到。');
  const ev = dom.dispatchKey('1');
  assert.notEqual(ev.defaultPrevented, true);
  assert.deepEqual(events, [], '过期后快捷键不再触发操作');
  hideClaimBar();
  assert.equal(claimBar.classList.contains('show'), false);
  assert.equal(dom.activeElement, prevFocus);
});

test('UI-05: startTurnCountdown(remainingMs) 按剩余 15s 启动, 不受 Date.now ±20s 影响', () => {
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 20_000;
    startTurnCountdown(15_000);
    assert.ok(countdownWrap.classList.contains('show'));
    assert.equal(countdownWrap.getAttribute('aria-hidden'), 'false');
    assert.equal(countdownText.textContent, '出牌 15s');
    assert.ok(Math.abs(parseFloat(countdownBar.style.width) - 25) < 0.1, `width≈25% got ${countdownBar.style.width}`);
    Date.now = () => realNow() - 20_000;
    assert.equal(countdownText.textContent, '出牌 15s');
    stopTurnCountdown();
    assert.equal(countdownWrap.classList.contains('show'), false);
  } finally {
    Date.now = realNow;
    stopTurnCountdown();
  }
});

test('UI-05: syncTurnClock(remainingMs) 用服务端剩余时间, null 则清掉行计时', () => {
  const prevPhase = gameState.phase;
  const prevTurn = gameState.currentTurn;
  try {
    gameState.phase = PHASE.PLAY;
    gameState.currentTurn = 0;
    syncTurnClock(17_000);
    const nameRow = playersBox.children[0].children[1].children[0];
    const timeNode = nameRow.children[6];
    assert.equal(timeNode.hidden, false);
    assert.equal(timeNode.textContent, '17s', '不是满 60s');
    syncTurnClock(null);
    assert.equal(timeNode.hidden, true, '无在跑计时器 (例如认领窗) 时不显示 60s');
  } finally {
    gameState.phase = prevPhase;
    gameState.currentTurn = prevTurn;
    syncTurnClock(null);
  }
});

test('UI-02 静态标记: claimBar=alertdialog/describedby, claimLive=assertive, 滚动容器移出 Tab 序', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const html = fs.readFileSync(path.join(root, 'public', 'game.html'), 'utf8');
  assert.match(html, /id="claimBar"[^>]*role="alertdialog"[^>]*aria-describedby="claimSub"/);
  assert.match(html, /id="claimLive"[^>]*role="alert"[^>]*aria-live="assertive"[^>]*aria-atomic="true"/);
  assert.match(html, /id="leftBody"[^>]*tabindex="-1"/);
  assert.match(html, /id="rightBody"[^>]*tabindex="-1"/);
  assert.match(html, /id="logFeed"[^>]*tabindex="-1"/);
});

test('P0 回归: remainingMs=8000 的 live 初始秒数与显示区一致 (浮点回程不得变成 9)', () => {
  const origPerfNow = performance.now;
  try {
    // 该 x 使 (x + 8000) - x === 8000.000000000002 (ceil 为 9); 第二次取 now 略增 0.05ms 后显示区为 8。
    const x = 15161.351330833239;
    let t = x;
    (performance as any).now = () => {
      const v = t;
      t += 0.05;
      return v;
    };
    prevFocus.focus();
    showClaimBar(fourClaimButtons([]), '西 打出 4万', { remainingMs: 8000 });
    assert.match(claimSub.textContent, /（8s）$/);
    assert.match(claimLive.textContent, /剩余 8 秒/);
    assert.doesNotMatch(claimLive.textContent, /剩余 9 秒/);
    hideClaimBar();
  } finally {
    (performance as any).now = origPerfNow;
    hideClaimBar();
  }
});

// ============================================================
// test/i18n.test.ts — 文案字典完整性 + 运行时 locale 切换
// ------------------------------------------------------------
// 两道门禁:
//   1. EN 必须覆盖 ZH 的全部 key (en 缺 key 时运行时静默回退中文,
//      只靠肉眼永远发现不了); 源码里 T./ZH./data-i18n 引用的 key 必须
//      存在于 ZH (拼写错误/删键留下的悬空引用)
//   2. 运行时字典代理 T 必须随 setLocale 立即切换 (不再是模块加载期快照),
//      这样切 en 后 toast/按钮/日志/结算等动态文案才会跟着变
// 该测试在 Node 下导入: 字典模块不得依赖 DOM 顶层副作用。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZH } from '../../public/src/i18n/zh.ts';
import { EN } from '../../public/src/i18n/en.ts';
import { T, t, activeDict, getLocale, setLocale, phaseName, roundMetaText } from '../../public/src/i18n/index.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = path.join(ROOT, 'public', 'src');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (entry.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

/** 收集源码里静态引用的文案 key (字典定义文件自身除外) */
function referencedKeys(): Set<string> {
  const keys = new Set<string>();
  const files = [...walk(SRC), path.join(ROOT, 'public', 'game.html'), path.join(ROOT, 'public', 'index.html')];
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    if (file.endsWith(`${path.sep}zh.ts`) || file.endsWith(`${path.sep}en.ts`)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    // 注释里会用 T.xxx / ZH.foo 举反例, 不计入引用集合
    const text = file.endsWith('.html')
      ? raw
      : raw
          .split('\n')
          .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
          .join('\n')
          .replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of text.matchAll(/\b(?:T|ZH|_ZH)\.([A-Za-z_$][\w$]*)/g)) keys.add(m[1]);
    for (const m of text.matchAll(/data-i18n(?:-ph|-title|-aria)?="([^"]+)"/g)) keys.add(m[1]);
  }
  return keys;
}

test('i18n: EN 覆盖 ZH 的全部 key', () => {
  const missing = Object.keys(ZH).filter((k) => !(k in EN));
  assert.deepEqual(missing, [], `EN 缺失 key: ${missing.join(', ')}`);
});

test('i18n: 源码引用的 key 均存在于 ZH', () => {
  const missing = [...referencedKeys()].filter((k) => !(k in ZH));
  assert.deepEqual(missing, [], `源码引用了不存在的 key: ${missing.join(', ')}`);
});

test('i18n: T 是运行时字典代理 — 切 en 后动态文案立即变英文', () => {
  const prev = getLocale();
  try {
    setLocale('en');
    assert.equal(getLocale(), 'en');
    assert.equal(T.claimPong, 'Pung');
    assert.equal(T.claimSelfWin, 'Self-draw Win');
    assert.equal(T.btnDiscard, 'Discard');
    assert.equal(T.winTitle, 'Win');
    assert.equal(t('claimKong'), 'Kong');
    assert.equal(activeDict().phasePlay, 'Playing');

    setLocale('zh');
    assert.equal(T.claimPong, '碰');
    assert.equal(T.btnDiscard, '打出');
    assert.equal(t('claimKong'), '杠');
  } finally {
    setLocale(prev);
  }
});

test('i18n: 阶段名 / 圈局文案随 locale 变化', () => {
  const prev = getLocale();
  try {
    setLocale('zh');
    assert.equal(phaseName('play'), '出牌');
    assert.equal(roundMetaText('东', 1, 0), '东圈一局·本0');

    setLocale('en');
    assert.equal(phaseName('play'), 'Playing');
    assert.equal(phaseName('dice'), 'Dice');
    assert.equal(roundMetaText('东', 1, 0), 'East · Round 1 · Honba 0');
    assert.equal(roundMetaText('南', 4, 2), 'South · Round 4 · Honba 2');
  } finally {
    setLocale(prev);
  }
});

test('i18n: 未知 key 回退 key 本身 (不返回 undefined)', () => {
  assert.equal(t('noSuchKey'), 'noSuchKey');
});

test('i18n: en 字典不含空串 / 未翻译占位的空值', () => {
  const empty = Object.entries(EN)
    .filter(([, v]) => typeof v !== 'string' || v.trim() === '')
    .map(([k]) => k);
  assert.deepEqual(empty, [], `EN 存在空文案: ${empty.join(', ')}`);
  const emptyZh = Object.entries(ZH)
    .filter(([, v]) => typeof v !== 'string' || v.trim() === '')
    .map(([k]) => k);
  assert.deepEqual(emptyZh, [], `ZH 存在空文案: ${emptyZh.join(', ')}`);
});

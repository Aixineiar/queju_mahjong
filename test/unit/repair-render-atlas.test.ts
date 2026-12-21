// ============================================================
// test/repair-render-atlas.test.ts — R-FIX-01 / MOD-05 图集资产管线回归
// ------------------------------------------------------------
// 校验 scripts/bake/bake-manifest.json 与交付图集/34 张派生母版的一致性:
//   · 交付 WebP 尺寸 2304×1536、34 格有效、末 2 格空白、SHA-256/字节数与 manifest 一致
//   · 母版来自交付图集解码派生 (kind=derived-from-delivered-atlas), 不谎称原始矢量
//   · scripts/bake/bake-tile-atlas.py --check 可重烘复现 (需要 Python+Pillow, 无则跳过并注明)
// 只读校验, 不修改资产。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ASSET = path.join(ROOT, 'public', 'assets', 'tiles-atlas.webp');
const MANIFEST_PATH = path.join(ROOT, 'scripts', 'bake', 'bake-manifest.json');
const SRC_DIR = path.join(ROOT, 'scripts', 'assets', 'tiles-source');

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 解析 WebP (RIFF) 头部尺寸; 支持 VP8X / VP8 (有损) / VP8L (无损) */
function webpSize(buf: Buffer): { width: number; height: number } {
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF', 'RIFF 头');
  assert.equal(buf.toString('ascii', 8, 12), 'WEBP', 'WEBP 标识');
  let off = 12;
  while (off + 8 <= buf.length) {
    const fourcc = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const p = off + 8;
    if (fourcc === 'VP8X') {
      return { width: 1 + buf.readUIntLE(p + 4, 3), height: 1 + buf.readUIntLE(p + 7, 3) };
    }
    if (fourcc === 'VP8 ') {
      // frame tag 3B + start code 9d 01 2a (3B), 随后 14bit 宽/高 (低 14 位)
      assert.equal(buf[p + 3], 0x9d);
      assert.equal(buf[p + 4], 0x01);
      assert.equal(buf[p + 5], 0x2a);
      return { width: buf.readUInt16LE(p + 6) & 0x3fff, height: buf.readUInt16LE(p + 8) & 0x3fff };
    }
    if (fourcc === 'VP8L') {
      const bits = buf.readUInt32LE(p + 1);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    off = p + size + (size & 1);
  }
  throw new Error('WebP 中未找到 VP8/VP8X/VP8L 帧');
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));

test('MOD-05: 交付图集 WebP 为 2304×1536 且哈希/字节数与 bake manifest 一致', () => {
  const buf = fs.readFileSync(ASSET);
  assert.deepEqual(webpSize(buf), { width: 2304, height: 1536 });
  assert.equal(manifest.asset, 'public/assets/tiles-atlas.webp');
  assert.equal(manifest.width, 2304);
  assert.equal(manifest.height, 1536);
  assert.equal(manifest.cols, 9);
  assert.equal(manifest.rows, 4);
  assert.equal(manifest.cellWidth, 256);
  assert.equal(manifest.cellHeight, 384);
  assert.equal(manifest.format, 'WEBP');
  assert.equal(manifest.bytes, buf.length);
  assert.equal(manifest.sha256, sha256(buf));
  assert.equal(manifest.encoder.quality, 95);
  assert.equal(manifest.encoder.method, 6);
});

test('MOD-05: manifest 记录 36 格 — 34 格非空 + 末 2 格空白', () => {
  assert.equal(manifest.cells.length, 36);
  assert.equal(manifest.validCells, 34);
  assert.deepEqual(manifest.blankCells, [34, 35]);
  for (let i = 0; i < 34; i++) {
    const c = manifest.cells[i];
    assert.equal(c.index, i);
    assert.equal(c.blank, false);
    assert.ok(c.stdDev >= 20, `格 ${i} 应含牌面图案 (stdDev=${c.stdDev})`);
    assert.ok(c.maxLuma - c.minLuma >= 60, `格 ${i} 应含明暗对比`);
  }
  for (const i of [34, 35]) {
    const c = manifest.cells[i];
    assert.equal(c.blank, true);
    assert.equal(c.type, null);
    assert.ok(c.stdDev <= 0.5, `空格 ${i} 应为均匀底色 (stdDev=${c.stdDev})`);
  }
  // 34 个有效格的牌型/牌值覆盖: 万/筒/条各 1-9 + 字牌 7 种
  assert.deepEqual(
    manifest.cells.slice(0, 9).map((c: any) => c.value),
    [1, 2, 3, 4, 5, 6, 7, 8, 9]
  );
  assert.deepEqual(
    manifest.cells.slice(27, 34).map((c: any) => c.value),
    ['東', '南', '西', '北', '中', '發', '白']
  );
});

test('MOD-05: 34 张母版在库且如实标注为交付图集派生 (非原始矢量)', () => {
  assert.equal(manifest.source.kind, 'derived-from-delivered-atlas');
  assert.ok(manifest.source.dir === 'scripts/assets/tiles-source');
  assert.ok(manifest.source.note.includes('非原始矢量'), 'manifest 必须声明非原始矢量');
  assert.ok(manifest.source.note.includes('不在仓库'), 'manifest 必须声明原始矢量素材不在库');
  assert.equal(manifest.source.files.length, 34);
  for (const item of manifest.source.files) {
    const p = path.join(SRC_DIR, item.file);
    assert.ok(fs.existsSync(p), `母版存在: ${item.file}`);
    const buf = fs.readFileSync(p);
    assert.equal(buf.slice(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG 签名');
    assert.equal(buf.readUInt32BE(16), 256, '母版宽 256');
    assert.equal(buf.readUInt32BE(20), 384, '母版高 384');
    assert.equal(sha256(buf), item.sha256, `母版哈希 ${item.file}`);
    assert.equal(buf.length, item.bytes);
  }
  // 母版源码也不得残留旧的「矢量素材 PNG 直接存在」宣称
  const py = fs.readFileSync(path.join(ROOT, 'scripts', 'bake', 'bake-tile-atlas.py'), 'utf8');
  assert.ok(py.includes('derived-from-delivered-atlas'));
  assert.ok(py.includes('非原始'), '脚本注释须写明派生母版非原始素材');
});

test('MOD-05: bake --check 可复现 (有 Python/Pillow 时执行; 否则跳过)', (t) => {
  const probe = spawnSync('python', ['-c', 'import PIL'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    t.skip('环境无 python + Pillow, 跳过实际重烘校验 (manifest/哈希断言仍已执行)');
    return;
  }
  const r = spawnSync('python', ['scripts/bake/bake-tile-atlas.py', '--check'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, `bake --check 应通过: ${r.stdout}\n${r.stderr}`);
});

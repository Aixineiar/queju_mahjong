// ============================================================
// test/tex-facade.test.ts — Tex 门面完整性 (材质域拆分后)
// ------------------------------------------------------------
// Tex 由 tex/{common,tile,wood,fabric,ceramic,metal,art,misc}.ts 的片段
// Object.assign 合并而成: 任一域漏导出, 调用方会在运行期拿到 undefined。
// 门面本身是纯模块 (DOM 只在方法体内使用), 可在 Node 下直接导入断言。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Tex } from '../../public/src/tex.ts';
import { TEX_PUBLIC_METHODS } from '../../public/src/tex/types.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('Tex: 全部对外方法在合并后都存在且是函数', () => {
  const missing = TEX_PUBLIC_METHODS.filter(
    (name) => typeof (Tex as unknown as Record<string, unknown>)[name] !== 'function'
  );
  assert.deepEqual(missing, [], `Tex 门面缺少方法: ${missing.join(', ')}`);
});

test('Tex: 纯数据方法可直接调用 (拆分后 this 语义不变)', () => {
  const uv = Tex.getFaceUV('wan', 1);
  assert.equal(uv.repeatX, 1 / 9, '图集 9 列');
  assert.equal(uv.repeatY, 1 / 4, '图集 4 行');
  assert.equal(uv.offsetX, 0);
  // 白板是最后一行最后一列 (索引 33) → offsetY 落在首行
  const bai = Tex.getFaceUV('feng', '白');
  assert.ok(bai.offsetY >= 0 && bai.offsetY < 1);
});

test('Tex: 牌面图集素材路径仍指向 public/assets (拆分后相对路径已修正)', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'public', 'assets', 'tiles-atlas.webp')), '素材图集应存在');
  const tileSrc = fs.readFileSync(path.join(ROOT, 'public', 'src', 'tex', 'tile.ts'), 'utf8');
  assert.ok(tileSrc.includes("'../../assets/tiles-atlas.webp'"), '从 tex/ 子目录访问 assets 需要上移两层');
});

test('Tex: 拆分后的域模块不再直接导出 any 门面', () => {
  const facade = fs.readFileSync(path.join(ROOT, 'public', 'src', 'tex.ts'), 'utf8');
  assert.ok(facade.includes('import type { TexApi }'), '门面应使用显式接口');
  assert.ok(!facade.includes('const Tex: any'), '门面不得再声明为 any');
});

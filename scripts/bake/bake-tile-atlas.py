# -*- coding: utf-8 -*-
# ============================================================
# bake-tile-atlas.py — 由仓库内 34 张牌面母版合成运行时牌面图集
# ------------------------------------------------------------
# 现状 (MOD-05/MO-05 修复):
#   输入: scripts/assets/tiles-source/*.png —— 34 张 256×384 牌面母版
#         (00-wan-1.png … 33-feng-bai.png, 9 列 × 4 行布局与运行时一致)
#   输出: public/assets/tiles-atlas.webp (2304×1536, WebP quality=95, method=6)
#         scripts/bake/bake-manifest.json (尺寸 / 每格统计 / 34 张母版哈希 / 成品 SHA-256)
#
# 诚实声明 (请勿删):
#   · 原始矢量素材《矢量全套麻将_爱给网_aigei_com.png》不在仓库, 无法从原始矢量
#     重新提取字形/重绘。这里的 34 张母版是用 --extract 从"交付的"
#     tiles-atlas.webp 解码派生而来 (kind=derived-from-delivered-atlas),
#     属于「受控中间母版」而非恢复原始源素材; 再次烘焙是一次 WebP 重编码,
#     不恢复已丢失的矢量细节, 也不能提高分辨率。
#   · 本脚本已不再执行旧的「矢量白底图 → 抠字形 → 羊皮纸/边框重排」提取步骤;
#     那一步缺源素材不可复现 (旧脚本硬编码的 bbox 表已随源素材一起失效)。
#
# 用法 (cwd = 仓库根):
#   python scripts/bake/bake-tile-atlas.py                 # 烘焙并写入交付物 + manifest
#   python scripts/bake/bake-tile-atlas.py --check         # 重新烘焙到临时目录, 与 manifest/交付物逐字节+像素校验 (不改文件)
#   python scripts/bake/bake-tile-atlas.py --extract <src.webp>   # 从已有图集派生 34 张母版 (一次性; 不参与常规烘焙)
#
# 依赖: Python 3 + Pillow (需要 WebP 编解码支持)。
# ============================================================
import argparse
import hashlib
import json
import os
import shutil
import sys
import tempfile
from PIL import Image, ImageChops, ImageStat

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))

# --- 图集规格 (对齐 public/src/tex/tile.ts) ---
COLS, ROWS = 9, 4
CW, CH = 256, 384
AW, AH = COLS * CW, ROWS * CH  # 2304 × 1536
VALID_CELLS = 34               # 0..33 有效; 34/35 留空
BLANK_RGB = (245, 234, 217)    # #f5ead9 空白格底色 (原交付图集实测)
WEBP_QUALITY = 95
WEBP_METHOD = 6

SRC_DIR = os.path.join(ROOT, 'scripts', 'assets', 'tiles-source')
ASSET = os.path.join(ROOT, 'public', 'assets', 'tiles-atlas.webp')
MANIFEST = os.path.join(HERE, 'bake-manifest.json')

# atlas 索引 → (type, value/label, 母版文件名)
KEYS = []
for _v in range(1, 10):
    KEYS.append(('wan', _v, 'wan', str(_v), f'{len(KEYS):02d}-wan-{_v}.png'))
for _v in range(1, 10):
    KEYS.append(('tong', _v, 'tong', str(_v), f'{len(KEYS):02d}-tong-{_v}.png'))
for _v in range(1, 10):
    KEYS.append(('tiao', _v, 'tiao', str(_v), f'{len(KEYS):02d}-tiao-{_v}.png'))
for _ch, _slug in [('東', 'dong'), ('南', 'nan'), ('西', 'xi'), ('北', 'bei'), ('中', 'zhong'), ('發', 'fa'), ('白', 'bai')]:
    KEYS.append(('feng', _ch, 'feng', _ch, f'{len(KEYS):02d}-feng-{_slug}.png'))
assert len(KEYS) == VALID_CELLS


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def master_path(index):
    return os.path.join(SRC_DIR, KEYS[index][4])


def extract_masters(src_path):
    """从交付图集解码派生 34 张母版 PNG (非原始矢量素材; 仅一次性派生用)。"""
    src = Image.open(src_path).convert('RGB')
    if src.size != (AW, AH):
        raise SystemExit(f'源图集尺寸应为 {AW}x{AH}, 实际 {src.size}')
    os.makedirs(SRC_DIR, exist_ok=True)
    for idx in range(VALID_CELLS):
        col, row = idx % COLS, idx // COLS
        cell = src.crop((col * CW, row * CH, (col + 1) * CW, (row + 1) * CH))
        cell.save(master_path(idx), format='PNG', optimize=True)
    print(f'[extract] 从 {os.path.relpath(src_path, ROOT)} 派生 {VALID_CELLS} 张母版 → {os.path.relpath(SRC_DIR, ROOT)}')
    print('[extract] 注意: 这是由交付 WebP 解码的派生母版, 不是原始矢量素材。')


def load_masters():
    missing = [KEYS[i][4] for i in range(VALID_CELLS) if not os.path.isfile(master_path(i))]
    if missing:
        raise SystemExit(
            '缺少牌面母版: ' + ', '.join(missing[:6]) + (f' 等 {len(missing)} 个' if len(missing) > 6 else '') + '\n'
            '可先运行 --extract 从既有交付图集派生 (仅限当前仓库基线), 或补齐 scripts/assets/tiles-source/。'
        )
    imgs = []
    for i in range(VALID_CELLS):
        im = Image.open(master_path(i))
        if im.size != (CW, CH):
            raise SystemExit(f'母版尺寸错误: {KEYS[i][4]} = {im.size}, 应为 {(CW, CH)}')
        imgs.append(im.convert('RGB'))
    return imgs


def compose_atlas(imgs):
    atlas = Image.new('RGB', (AW, AH), BLANK_RGB)
    for idx in range(VALID_CELLS):
        col, row = idx % COLS, idx // COLS
        atlas.paste(imgs[idx], (col * CW, row * CH))
    return atlas


def cell_stats(atlas, idx):
    col, row = idx % COLS, idx // COLS
    cell = atlas.crop((col * CW, row * CH, (col + 1) * CW, (row + 1) * CH))
    gray = cell.convert('L')
    st = ImageStat.Stat(gray)
    ext = gray.getextrema()
    return {
        'index': idx,
        'type': KEYS[idx][0] if idx < VALID_CELLS else None,
        'value': KEYS[idx][1] if idx < VALID_CELLS else None,
        'meanLuma': round(st.mean[0], 2),
        'stdDev': round(st.stddev[0], 2),
        'minLuma': int(ext[0]),
        'maxLuma': int(ext[1]),
        'blank': idx >= VALID_CELLS,
    }


def build_manifest(atlas_bytes, out_bytes_path, atlas_img):
    files = []
    for i in range(VALID_CELLS):
        p = master_path(i)
        files.append({'index': i, 'file': KEYS[i][4], 'sha256': sha256_file(p), 'bytes': os.path.getsize(p)})
    cells = [cell_stats(atlas_img, i) for i in range(COLS * ROWS)]
    return {
        'schema': 1,
        'generatedBy': 'scripts/bake/bake-tile-atlas.py',
        'asset': 'public/assets/tiles-atlas.webp',
        'width': AW,
        'height': AH,
        'cols': COLS,
        'rows': ROWS,
        'cellWidth': CW,
        'cellHeight': CH,
        'format': 'WEBP',
        'encoder': {'library': 'Pillow ' + Image.__version__, 'quality': WEBP_QUALITY, 'method': WEBP_METHOD},
        'bytes': len(atlas_bytes),
        'sha256': sha256_file(out_bytes_path),
        'validCells': VALID_CELLS,
        'blankCells': [34, 35],
        'cells': cells,
        'source': {
            'kind': 'derived-from-delivered-atlas',
            'note': '34 张母版由交付的 public/assets/tiles-atlas.webp 解码派生, 非原始矢量素材; '
                    '原始《矢量全套麻将_爱给网_aigei_com.png》不在仓库, 无法从矢量重新烘焙。',
            'dir': 'scripts/assets/tiles-source',
            'files': files,
        },
    }


def bake_to(directory):
    imgs = load_masters()
    atlas_img = compose_atlas(imgs)
    out_path = os.path.join(directory, 'tiles-atlas.webp')
    atlas_img.save(out_path, format='WEBP', quality=WEBP_QUALITY, method=WEBP_METHOD)
    with open(out_path, 'rb') as f:
        data = f.read()
    manifest = build_manifest(data, out_path, atlas_img)
    return out_path, data, manifest


def write_outputs(out_path, data, manifest):
    os.makedirs(os.path.dirname(ASSET), exist_ok=True)
    shutil.copyfile(out_path, ASSET)
    with open(MANIFEST, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print(f'[bake] wrote {os.path.relpath(ASSET, ROOT)} ({len(data)} B, sha256 {manifest["sha256"]})')
    print(f'[bake] wrote {os.path.relpath(MANIFEST, ROOT)} ({len(manifest["cells"])} cells, {manifest["validCells"]} valid)')


def check():
    if not os.path.isfile(ASSET) or not os.path.isfile(MANIFEST):
        raise SystemExit('[check] 缺少交付 WebP 或 manifest, 先运行烘焙')
    with open(MANIFEST, 'r', encoding='utf-8') as f:
        saved = json.load(f)
    tmp = tempfile.mkdtemp(prefix='queju-bake-check-')
    try:
        out_path, data, manifest = bake_to(tmp)
        actual_asset_sha = sha256_file(ASSET)
        errs = []
        if actual_asset_sha != saved.get('sha256'):
            errs.append(f'交付 WebP sha256 {actual_asset_sha} != manifest {saved.get("sha256")}')
        if manifest['sha256'] != saved.get('sha256'):
            errs.append(f'重烘 sha256 {manifest["sha256"]} != manifest {saved.get("sha256")} (Pillow/libwebp 版本或母版变化)')
        if manifest['bytes'] != saved.get('bytes'):
            errs.append(f'重烘字节数 {manifest["bytes"]} != manifest {saved.get("bytes")}')
        if manifest != saved:
            # 找出差异字段便于定位
            diff_keys = [k for k in manifest if manifest.get(k) != saved.get(k)]
            if diff_keys:
                errs.append('manifest 字段差异: ' + ', '.join(diff_keys))
        # 像素级对照 (重烘输出 vs 交付成品)
        a = Image.open(out_path).convert('RGB')
        b = Image.open(ASSET).convert('RGB')
        if a.size != b.size:
            errs.append(f'尺寸不一致: {a.size} vs {b.size}')
        else:
            diff = ImageChops.difference(a, b)
            stat = ImageStat.Stat(diff)
            mad = sum(stat.mean) / 3.0
            if mad > 0:
                errs.append(f'像素差非零: MAD={mad:.4f}')
        # 源母版哈希对照
        for item in manifest['source']['files']:
            p = os.path.join(SRC_DIR, item['file'])
            if not os.path.isfile(p) or sha256_file(p) != item['sha256']:
                errs.append(f'母版哈希不符: {item["file"]}')
        if errs:
            print('[check] FAIL')
            for e in errs:
                print('  -', e)
            raise SystemExit(1)
        print(f'[check] OK: 重烘结果与 manifest/交付物逐字节一致 ({manifest["bytes"]} B, {manifest["width"]}x{manifest["height"]}, {manifest["validCells"]} 有效格 + 2 空白格)')
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    ap = argparse.ArgumentParser(description='由 34 张派生母版烘焙牌面 WebP 图集与 manifest (MOD-05/MO-05)')
    ap.add_argument('--extract', metavar='ATLAS_WEBP', help='从已有交付图集派生 34 张母版 PNG (一次性; 非原始矢量素材)')
    ap.add_argument('--check', action='store_true', help='重新烘焙到临时目录并与交付物/manifest 校验, 不修改文件')
    args = ap.parse_args()
    if args.extract:
        extract_masters(os.path.abspath(args.extract))
        return
    if args.check:
        check()
        return
    tmp = tempfile.mkdtemp(prefix='queju-bake-')
    try:
        out_path, data, manifest = bake_to(tmp)
        write_outputs(out_path, data, manifest)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    main()

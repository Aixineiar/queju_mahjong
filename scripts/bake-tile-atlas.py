# -*- coding: utf-8 -*-
# ============================================================
# bake-tile-atlas.py — 从矢量麻将素材图烘焙牌面纹理图集
# ------------------------------------------------------------
# 输入: 矢量全套麻将素材 PNG (34 张牌面, 白底 + 彩色图案)
# 输出: public/assets/tiles-atlas.png (2304x1536, 9列x4行)
#        每格 256x384 = 羊皮纸底 + 边框 + 从素材抠出的彩色图案
# 布局与 public/src/tex.ts::tileKeyToAtlasIndex 完全一致:
#   行0: 萬 1-9  行1: 筒 1-9  行2: 条 1-9  行3: 東南西北中發白
# 重新生成: python scripts/bake-tile-atlas.py
# ============================================================
import os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '..', '..', '矢量全套麻将_爱给网_aigei_com.png')
OUT = os.path.join(HERE, '..', 'public', 'assets', 'tiles-atlas.png')

# --- 图集规格 (对齐 tex.ts) ---
COLS, ROWS = 9, 4
CW, CH = 256, 384                # 单格尺寸
AW, AH = COLS * CW, ROWS * CH    # 2304 x 1536

# --- 素材中每张牌的包围盒 (通过非白像素投影自动探测得到) ---
# 每行: (y0, y1) 与各牌的 (x0, x1)
R = {
    0: ((0, 471),    [(8, 366), (396, 754), (787, 1145), (1176, 1535), (1564, 1922)]),
    1: ((511, 981),  [(8, 366), (396, 754), (787, 1145), (1176, 1535)]),
    2: ((1087, 1561),[(8, 366), (396, 754), (787, 1145), (1182, 1540), (1588, 1946)]),
    3: ((1634, 2112),[(1, 360), (396, 754), (795, 1153), (1182, 1540)]),
    4: ((2237, 2713),[(3, 362), (421, 779), (827, 1185), (1244, 1602), (1673, 2031), (2108, 2467), (2583, 2941)]),
    5: ((2769, 3239),[(3, 361), (389, 748), (776, 1135), (1163, 1521), (1550, 1908)]),
    6: ((3281, 3757),[(3, 361), (389, 748), (776, 1135), (1159, 1517)]),
}

def bbox(row, col):
    (y0, y1), cols = R[row]
    x0, x1 = cols[col]
    return (x0, y0, x1, y1)

# --- 牌 → 素材位置 映射 ---
# 萬: 素材行5(1-5) 行6(6-9)
WAN = {v: (5, v - 1) if v <= 5 else (6, v - 6) for v in range(1, 10)}
# 筒: 素材行0(1-5) 行1(6-9)
TONG = {v: (0, v - 1) if v <= 5 else (1, v - 6) for v in range(1, 10)}
# 条: 素材顺序与牌值不同, 逐一映射 (1=鸟, 8=WM 编织纹)
TIAO = {
    1: (3, 3), 2: (2, 2), 3: (2, 4), 4: (2, 3), 5: (3, 0),
    6: (3, 1), 7: (3, 2), 8: (2, 1), 9: (2, 0),
}
# 字牌: 素材行4 = 中 發 東 南 西 北 白
FENG = {'中': (4, 0), '發': (4, 1), '東': (4, 2), '南': (4, 3),
        '西': (4, 4), '北': (4, 5), '白': (4, 6)}

# atlas 索引 (对齐 tex.ts::tileKeyToAtlasIndex)
def atlas_index(kind, key):
    if kind == 'wan':  return key - 1              # 0-8
    if kind == 'tong': return 9 + (key - 1)        # 9-17
    if kind == 'tiao': return 18 + (key - 1)       # 18-26
    if kind == 'feng':
        return 27 + ['東', '南', '西', '北', '中', '發', '白'].index(key)
    raise ValueError(kind)

# --- 羊皮纸底 + 边框 (复刻 tex.ts::_drawFaceToAtlas 的背景) ---
def parchment_cell():
    cell = Image.new('RGB', (CW, CH))
    px = cell.load()
    # 竖直渐变 #fbf3e0 -> #f4ead8(0.5) -> #e8dcc0
    top, mid, bot = (0xfb, 0xf3, 0xe0), (0xf4, 0xea, 0xd8), (0xe8, 0xdc, 0xc0)
    for y in range(CH):
        t = y / (CH - 1)
        if t < 0.5:
            u = t / 0.5; a, b = top, mid
        else:
            u = (t - 0.5) / 0.5; a, b = mid, bot
        c = tuple(int(a[i] + (b[i] - a[i]) * u) for i in range(3))
        for x in range(CW):
            px[x, y] = c
    # 边框 rgba(80,60,40,.25) lw4 + 顶部高光条 rgba(80,60,40,.08)
    ov = Image.new('RGBA', (CW, CH), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    d.rectangle([10, 10, CW - 11, CH - 11], outline=(80, 60, 40, 64), width=4)
    d.rectangle([20, 18, CW - 20, 18 + 6], fill=(80, 60, 40, 20))
    return Image.alpha_composite(cell.convert('RGBA'), ov)

# --- 从素材裁片抠出彩色图案 (白底 -> 透明) ---
def extract_symbol(crop):
    # 内缩去掉素材自带的圆角边框 (~6%)
    w, h = crop.size
    inset = int(round(min(w, h) * 0.06))
    crop = crop.crop((inset, inset, w - inset, h - inset)).convert('RGB')
    px = crop.load()
    w, h = crop.size
    out = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    op = out.load()
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            # alpha = 非白程度; 纯白 -> 0, 饱和色/黑 -> 255
            a = 255 - min(r, g, b)
            a = min(255, int(a * 1.35))
            if a < 12:
                continue
            op[x, y] = (r, g, b, a)
    # 裁到图案实际内容
    bb = out.getbbox()
    return out.crop(bb) if bb else out

def place(atlas, idx, symbol):
    col, row = idx % COLS, idx // COLS
    ox, oy = col * CW, row * CH
    cell = parchment_cell()
    # 缩放图案到内容区 (宽<=200, 高<=310), 居中
    sw, sh = symbol.size
    scale = min(200 / sw, 310 / sh)
    nw, nh = max(1, int(sw * scale)), max(1, int(sh * scale))
    sym = symbol.resize((nw, nh), Image.LANCZOS)
    cx, cy = (CW - nw) // 2, (CH - nh) // 2
    cell.alpha_composite(sym, (cx, cy))
    atlas.paste(cell.convert('RGB'), (ox, oy))

def main():
    src = Image.open(SRC).convert('RGB')
    atlas = Image.new('RGB', (AW, AH), (0xf4, 0xea, 0xd8))

    def do(kind, key, row, col):
        crop = src.crop(bbox(row, col))
        sym = extract_symbol(crop)
        place(atlas, atlas_index(kind, key), sym)

    for v, (r, c) in WAN.items():  do('wan', v, r, c)
    for v, (r, c) in TONG.items(): do('tong', v, r, c)
    for v, (r, c) in TIAO.items(): do('tiao', v, r, c)
    for ch, (r, c) in FENG.items(): do('feng', ch, r, c)

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    atlas.save(OUT)
    print('wrote', os.path.abspath(OUT), atlas.size)

if __name__ == '__main__':
    main()

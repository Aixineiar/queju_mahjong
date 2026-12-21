// ============================================================
// scripts/gates/platform-gates-image.ts — 无第三方依赖的 PNG 编解码与像素级视觉比较
// ------------------------------------------------------------
// 仅用 node:zlib 实现，供 visual-regression.ts 与 platform-gates-selftest.ts 使用:
//   - decodePng: 支持 8-bit 灰度/RGB/灰度+Alpha/RGBA、非隔行; 校验每个 chunk 的 CRC;
//                支持全部 5 种 PNG 行过滤器 (None/Sub/Up/Average/Paeth)。
//   - encodePng: RGBA 编码 (用于自测与差异图输出)。
//   - compareRgba / comparePngBuffers: 逐像素容差比较 + 8×8 分块 SSIM + 平均绝对误差。
//   - makeDiffImage: 生成红标差异图 (仅标出超过单通道容差的像素)。
// 门禁必须基于真实像素/结构差异，禁止仅比较文件大小。
// ------------------------------------------------------------
import zlib from 'node:zlib';

export interface RgbaImage {
  width: number;
  height: number;
  /** RGBA, 每像素 4 字节，长度必须为 width*height*4 */
  data: Uint8Array;
}

export interface DecodedPng {
  width: number;
  height: number;
  /** 原图通道数 (1/2/3/4) */
  channels: number;
  bitDepth: number;
  colorType: number;
  /** 统一展开后的 RGBA 像素 (长度 width*height*4) */
  data: Uint8Array;
}

export interface VisualThresholds {
  /** 单通道差容忍度 (0-255)：任一通道差值 > 该值的像素计为差异像素 */
  pixelThreshold: number;
  /** 差异像素占比上限 (0-1)，例如 0.001 = 0.1% */
  maxDiffRatio: number;
  /** 分块 SSIM 下限 (0-1) */
  minSsim: number;
}

export interface ImageComparison {
  comparable: boolean;
  passed: boolean;
  reasons: string[];
  width: number;
  height: number;
  baselineWidth: number;
  baselineHeight: number;
  totalPixels: number;
  differingPixels: number;
  /** 差异像素占比 (0-1) */
  pixelDiffRatio: number;
  /** 差异像素百分比 (0-100) */
  pixelDiffPct: number;
  /** RGB 三通道平均绝对误差 (0-255) */
  meanAbsError: number;
  /** 单像素最大通道差 (含 Alpha) */
  maxChannelDelta: number;
  /** 8×8 分块 luma SSIM 的像素加权均值 */
  ssim: number;
  /** 最差分块 SSIM (诊断用，不单独作为门禁条件) */
  worstBlockSsim: number;
  thresholds: VisualThresholds;
}

export const DEFAULT_VISUAL_THRESHOLDS: VisualThresholds = {
  pixelThreshold: 8,
  maxDiffRatio: 0.001,
  minSsim: 0.995,
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'latin1');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function assertImageShape(image: RgbaImage, label: string): void {
  if (!image || !Number.isInteger(image.width) || !Number.isInteger(image.height)) {
    throw new Error(`${label}: 图像尺寸非法`);
  }
  if (image.width <= 0 || image.height <= 0) throw new Error(`${label}: 图像尺寸必须为正`);
  if (!(image.data instanceof Uint8Array)) throw new Error(`${label}: 像素数据必须是 Uint8Array`);
  if (image.data.length !== image.width * image.height * 4) {
    throw new Error(
      `${label}: RGBA 数据长度 ${image.data.length} 不等于 width*height*4=${image.width * image.height * 4}`
    );
  }
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export type PngFilterType = 0 | 1 | 2 | 3 | 4;

/**
 * 把 RGBA 图像编码为 PNG。filterType 默认 0 (None)；其他过滤器类型主要用于自测解码器。
 */
export function encodePng(image: RgbaImage, opts: { filterType?: PngFilterType } = {}): Buffer {
  assertImageShape(image, 'encodePng');
  const { width, height, data } = image;
  const filterType = opts.filterType ?? 0;
  if (![0, 1, 2, 3, 4].includes(filterType)) throw new Error(`encodePng: 不支持的过滤器类型 ${filterType}`);
  const stride = width * 4;
  const bpp = 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const rowIn = y * stride;
    const rowOut = y * (stride + 1);
    raw[rowOut] = filterType;
    for (let x = 0; x < stride; x++) {
      const cur = data[rowIn + x];
      const left = x >= bpp ? data[rowIn + x - bpp] : 0;
      const up = y > 0 ? data[rowIn - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? data[rowIn - stride + x - bpp] : 0;
      let predicted = 0;
      if (filterType === 1) predicted = left;
      else if (filterType === 2) predicted = up;
      else if (filterType === 3) predicted = (left + up) >> 1;
      else if (filterType === 4) predicted = paethPredictor(left, up, upLeft);
      raw[rowOut + 1 + x] = (cur - predicted) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace: none
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * 解码 PNG 为 RGBA。对截断/CRC 错误/不支持的格式抛出带原因的错误。
 */
export function decodePng(input: Uint8Array | Buffer): DecodedPng {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('PNG 解码失败: 文件签名不是 PNG');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let sawIhdr = false;
  let sawIend = false;
  const idatParts: Buffer[] = [];
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('latin1', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) throw new Error(`PNG 解码失败: ${type} chunk 越界 (声明长度 ${length})`);
    const expectedCrc = buf.readUInt32BE(dataEnd);
    const actualCrc = crc32(buf.subarray(offset + 4, dataEnd));
    if (expectedCrc !== actualCrc) throw new Error(`PNG 解码失败: ${type} chunk CRC 校验不一致`);
    const data = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      if (length !== 13) throw new Error('PNG 解码失败: IHDR 长度必须为 13');
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      const compression = data[10];
      const filterMethod = data[11];
      const interlace = data[12];
      if (compression !== 0 || filterMethod !== 0) throw new Error('PNG 解码失败: 不支持的压缩/过滤方法');
      if (interlace !== 0) throw new Error('PNG 解码失败: 不支持隔行扫描 (interlaced) PNG');
      if (bitDepth !== 8) throw new Error(`PNG 解码失败: 仅支持 8-bit 位深，实际 ${bitDepth}`);
      if (![0, 2, 4, 6].includes(colorType)) {
        throw new Error(`PNG 解码失败: 仅支持灰度/RGB/灰度+Alpha/RGBA (colorType 0/2/4/6)，实际 ${colorType}`);
      }
      if (width <= 0 || height <= 0) throw new Error('PNG 解码失败: 宽高必须为正');
      sawIhdr = true;
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
    offset = dataEnd + 4;
  }
  if (!sawIhdr) throw new Error('PNG 解码失败: 缺少 IHDR');
  if (idatParts.length === 0) throw new Error('PNG 解码失败: 缺少 IDAT');
  if (!sawIend) throw new Error('PNG 解码失败: 缺少 IEND (文件可能被截断)');

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const stride = width * channels;
  const expectedInflated = height * (stride + 1);
  let inflated: Buffer;
  try {
    inflated = zlib.inflateSync(Buffer.concat(idatParts));
  } catch (err: any) {
    throw new Error(`PNG 解码失败: IDAT zlib 解压失败 (${err && err.message ? err.message : err})`);
  }
  if (inflated.length !== expectedInflated) {
    throw new Error(`PNG 解码失败: 解压后字节数 ${inflated.length} 不等于期望 ${expectedInflated}`);
  }

  const bpp = channels;
  const pixels = new Uint8Array(height * stride);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[pos++];
    const rowStart = y * stride;
    const prevStart = rowStart - stride;
    for (let x = 0; x < stride; x++) {
      const f = inflated[pos + x];
      const a = x >= bpp ? pixels[rowStart + x - bpp] : 0;
      const b = y > 0 ? pixels[prevStart + x] : 0;
      const c = y > 0 && x >= bpp ? pixels[prevStart + x - bpp] : 0;
      let value: number;
      if (filter === 0) value = f;
      else if (filter === 1) value = f + a;
      else if (filter === 2) value = f + b;
      else if (filter === 3) value = f + ((a + b) >> 1);
      else if (filter === 4) value = f + paethPredictor(a, b, c);
      else throw new Error(`PNG 解码失败: 未知行过滤器类型 ${filter} (第 ${y} 行)`);
      pixels[rowStart + x] = value & 0xff;
    }
    pos += stride;
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, p = 0, q = 0; i < width * height; i++, p += channels, q += 4) {
    if (channels === 4) {
      rgba[q] = pixels[p];
      rgba[q + 1] = pixels[p + 1];
      rgba[q + 2] = pixels[p + 2];
      rgba[q + 3] = pixels[p + 3];
    } else if (channels === 3) {
      rgba[q] = pixels[p];
      rgba[q + 1] = pixels[p + 1];
      rgba[q + 2] = pixels[p + 2];
      rgba[q + 3] = 255;
    } else if (channels === 2) {
      rgba[q] = pixels[p];
      rgba[q + 1] = pixels[p];
      rgba[q + 2] = pixels[p];
      rgba[q + 3] = pixels[p + 1];
    } else {
      rgba[q] = pixels[p];
      rgba[q + 1] = pixels[p];
      rgba[q + 2] = pixels[p];
      rgba[q + 3] = 255;
    }
  }
  return { width, height, channels, bitDepth, colorType, data: rgba };
}

export function normalizeVisualThresholds(thresholds?: Partial<VisualThresholds>): VisualThresholds {
  const t = { ...DEFAULT_VISUAL_THRESHOLDS, ...(thresholds || {}) };
  if (!Number.isFinite(t.pixelThreshold) || t.pixelThreshold < 0 || t.pixelThreshold > 255) {
    throw new Error(`视觉阈值 pixelThreshold 非法: ${t.pixelThreshold} (应在 0-255)`);
  }
  if (!Number.isFinite(t.maxDiffRatio) || t.maxDiffRatio < 0 || t.maxDiffRatio > 1) {
    throw new Error(`视觉阈值 maxDiffRatio 非法: ${t.maxDiffRatio} (应在 0-1)`);
  }
  if (!Number.isFinite(t.minSsim) || t.minSsim < 0 || t.minSsim > 1) {
    throw new Error(`视觉阈值 minSsim 非法: ${t.minSsim} (应在 0-1)`);
  }
  return t;
}

function roundTo(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/**
 * 逐像素比较两张 RGBA 图并计算 8×8 分块 SSIM。
 */
export function compareRgba(
  baseline: RgbaImage,
  current: RgbaImage,
  thresholds?: Partial<VisualThresholds>
): ImageComparison {
  assertImageShape(baseline, 'baseline');
  assertImageShape(current, 'current');
  const th = normalizeVisualThresholds(thresholds);
  if (baseline.width !== current.width || baseline.height !== current.height) {
    const total = baseline.width * baseline.height;
    return {
      comparable: false,
      passed: false,
      reasons: ['dimensions-differ'],
      width: current.width,
      height: current.height,
      baselineWidth: baseline.width,
      baselineHeight: baseline.height,
      totalPixels: total,
      differingPixels: total,
      pixelDiffRatio: 1,
      pixelDiffPct: 100,
      meanAbsError: 255,
      maxChannelDelta: 255,
      ssim: 0,
      worstBlockSsim: 0,
      thresholds: th,
    };
  }
  const { width, height } = current;
  const totalPixels = width * height;
  const a = baseline.data;
  const b = current.data;
  const lumaA = new Float64Array(totalPixels);
  const lumaB = new Float64Array(totalPixels);
  let differingPixels = 0;
  let sumAbs = 0;
  let maxChannelDelta = 0;
  for (let i = 0, p = 0; i < totalPixels; i++, p += 4) {
    const dr = Math.abs(a[p] - b[p]);
    const dg = Math.abs(a[p + 1] - b[p + 1]);
    const db = Math.abs(a[p + 2] - b[p + 2]);
    const da = Math.abs(a[p + 3] - b[p + 3]);
    const dmax = Math.max(dr, dg, db, da);
    if (dmax > maxChannelDelta) maxChannelDelta = dmax;
    if (dmax > th.pixelThreshold) differingPixels++;
    sumAbs += dr + dg + db;
    lumaA[i] = 0.299 * a[p] + 0.587 * a[p + 1] + 0.114 * a[p + 2];
    lumaB[i] = 0.299 * b[p] + 0.587 * b[p + 1] + 0.114 * b[p + 2];
  }
  const pixelDiffRatio = differingPixels / totalPixels;
  // 8×8 分块 luma SSIM (C1=(0.01*255)^2, C2=(0.03*255)^2)
  const c1 = 6.5025;
  const c2 = 58.5225;
  const block = 8;
  let ssimWeighted = 0;
  let weightSum = 0;
  let worstBlockSsim = 1;
  let hasBlock = false;
  for (let by = 0; by < height; by += block) {
    const bh = Math.min(block, height - by);
    for (let bx = 0; bx < width; bx += block) {
      const bw = Math.min(block, width - bx);
      const n = bw * bh;
      let sumX = 0;
      let sumY = 0;
      let sumXX = 0;
      let sumYY = 0;
      let sumXY = 0;
      for (let y = 0; y < bh; y++) {
        const base = (by + y) * width + bx;
        for (let x = 0; x < bw; x++) {
          const vx = lumaA[base + x];
          const vy = lumaB[base + x];
          sumX += vx;
          sumY += vy;
          sumXX += vx * vx;
          sumYY += vy * vy;
          sumXY += vx * vy;
        }
      }
      const muX = sumX / n;
      const muY = sumY / n;
      const varX = Math.max(0, sumXX / n - muX * muX);
      const varY = Math.max(0, sumYY / n - muY * muY);
      const cov = sumXY / n - muX * muY;
      const numerator = (2 * muX * muY + c1) * (2 * cov + c2);
      const denominator = (muX * muX + muY * muY + c1) * (varX + varY + c2);
      const s = denominator === 0 ? 1 : numerator / denominator;
      ssimWeighted += s * n;
      weightSum += n;
      if (s < worstBlockSsim) worstBlockSsim = s;
      hasBlock = true;
    }
  }
  const ssim = hasBlock ? ssimWeighted / weightSum : 1;
  const reasons: string[] = [];
  if (pixelDiffRatio > th.maxDiffRatio) reasons.push('pixel-diff-ratio-exceeded');
  if (ssim < th.minSsim) reasons.push('ssim-below-min');
  return {
    comparable: true,
    passed: reasons.length === 0,
    reasons,
    width,
    height,
    baselineWidth: baseline.width,
    baselineHeight: baseline.height,
    totalPixels,
    differingPixels,
    pixelDiffRatio: roundTo(pixelDiffRatio, 6),
    pixelDiffPct: roundTo(pixelDiffRatio * 100, 4),
    meanAbsError: roundTo(sumAbs / (totalPixels * 3), 4),
    maxChannelDelta,
    ssim: roundTo(ssim, 6),
    worstBlockSsim: roundTo(worstBlockSsim, 6),
    thresholds: th,
  };
}

/** 解码两张 PNG 并逐像素比较。 */
export function comparePngBuffers(
  baselinePng: Uint8Array | Buffer,
  currentPng: Uint8Array | Buffer,
  thresholds?: Partial<VisualThresholds>
): ImageComparison {
  const a = decodePng(baselinePng);
  const b = decodePng(currentPng);
  return compareRgba(a, b, thresholds);
}

/**
 * 生成差异可视化图: 超过 pixelThreshold 的像素标红 (255,48,48)，其余为暗化灰度底图。
 * 尺寸不一致时返回 null。
 */
export function makeDiffImage(
  baseline: RgbaImage,
  current: RgbaImage,
  pixelThreshold = DEFAULT_VISUAL_THRESHOLDS.pixelThreshold
): RgbaImage | null {
  assertImageShape(baseline, 'baseline');
  assertImageShape(current, 'current');
  if (baseline.width !== current.width || baseline.height !== current.height) return null;
  const { width, height } = current;
  const out = new Uint8Array(width * height * 4);
  const a = baseline.data;
  const b = current.data;
  for (let i = 0, p = 0; i < width * height; i++, p += 4) {
    const dmax = Math.max(
      Math.abs(a[p] - b[p]),
      Math.abs(a[p + 1] - b[p + 1]),
      Math.abs(a[p + 2] - b[p + 2]),
      Math.abs(a[p + 3] - b[p + 3])
    );
    if (dmax > pixelThreshold) {
      out[p] = 255;
      out[p + 1] = 48;
      out[p + 2] = 48;
      out[p + 3] = 255;
    } else {
      const gray = Math.round((0.299 * b[p] + 0.587 * b[p + 1] + 0.114 * b[p + 2]) * 0.35);
      out[p] = gray;
      out[p + 1] = gray;
      out[p + 2] = gray;
      out[p + 3] = 255;
    }
  }
  return { width, height, data: out };
}

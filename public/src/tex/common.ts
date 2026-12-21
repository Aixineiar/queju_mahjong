// ============================================================
// tex/common.ts — Tex 材质域: common
// ------------------------------------------------------------
// 由 tex.ts 门面合并为统一的 Tex 对象; 方法内部通过 this 互相调用,
// 合并后 this 指向完整 Tex (与拆分前的单对象语义一致)。
// ============================================================
import * as THREE from 'three';

/** common 域方法集合 (返回片段, 由 tex.ts 的 Object.assign 合并) */
export function texCommon(): any {
  return {
    // ==================================================================
    // v8 场景质感升级 · 程序化 PBR 分层纹理 (颜色 / 法线 / 粗糙度)
    // ------------------------------------------------------------------
    // 设计约束 (见 docs/SCENE-CONTRACT.md §5):
    //   · 本段只「追加」新函数, 上方既有纹理 (makeWood 的旧实现保留在
    //     _woodCacheData / makeFelt / makePlaster / makeRug / makeScroll 等)
    //     一律不动, 只补它们的法线 / 粗糙度 companion;
    //   · 每张图内部缓存, 重复调用返回同一实例 (materials.ts 只用 rep() 克隆
    //     UV 变换, 共享底层 image, 不会重复占显存);
    //   · 颜色图 sRGBColorSpace; 法线 / 粗糙度图保持线性 (不设 colorSpace);
    //   · 需要平铺的图案全部「环绕绘制」: 特征跨出画布时在另一侧补画 + 整周期
    //     三角函数, 保证 repeat 平铺时看不到接缝;
    //   · 程序化随机数用固定种子的 mulberry32 —— 颜色图 / 高度图 / 粗糙度图必须
    //     共享同一组特征坐标, 否则凹凸和纹路对不上; 固定种子也让每次刷新一致。
    // ==================================================================

    /** 单张纹理缓存 */
    _texCache: new Map<string, THREE.CanvasTexture>(),
    /** 图层组缓存 (color / normal / rough) */
    _texSetCache: new Map<string, any>(),

    /** 固定种子伪随机 (mulberry32): 同一 seed → 同一序列 */
    _rng(seed: number) {
      let a = seed >>> 0;
      return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    },

    /** 新建离屏画布 (返回 canvas 与 2d 上下文) */
    /**
     * 创建离屏 canvas + 2D 上下文。
     *
     * willReadFrequently: true 是**必须**的 —— _grain() 与 _normalFromCanvas() 都会
     * 对整幅画布做 getImageData/putImageData。不加这个标志时, 浏览器把 canvas
     * 放在 GPU 上, 每次 readback 都要 GPU→CPU 同步拷贝并触发管线刷新,
     * 实测 1024×512 的 _grain 单次从 ~2ms 恶化到 ~1750ms (百倍级),
     * 直接导致 buildTable 从 40ms 涨到 4.2s、首屏白屏 11s。
     * 加上之后 canvas 常驻 CPU 内存, 像素级读写接近零成本。
     */
    _canvas(W: number, H: number) {
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx = c.getContext('2d', { willReadFrequently: true }) as any;
      return { c, ctx };
    },

    /** 颜色贴图收尾: 平铺 + 各向异性 + sRGB */
    _colorTex(c: HTMLCanvasElement, repeat = true) {
      const t = new THREE.CanvasTexture(c);
      if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
      // 16× 各向异性: 地面/桌面在斜视角下靠它保持纹理锐度, 否则远端的木纹会
      // 糊成一片 (mip 选择过早), 近处又会有摩尔纹。
      t.anisotropy = 16;
      t.colorSpace = THREE.SRGBColorSpace;
      return t;
    },

    /** 灰度数据贴图收尾 (法线 / 粗糙度): 保持线性, 不设 colorSpace */
    _grayTex(c: HTMLCanvasElement, repeat = true) {
      const t = new THREE.CanvasTexture(c);
      if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 16;
      return t;
    },

    /**
     * 3×3 环绕绘制: 特征跨越画布边界时在另一侧补画, 保证 repeat 平铺无缝。
     * r = 特征的包围半径 (像素); 完全落在画布外的偏移直接跳过以省开销。
     */
    _wrap9(W: number, H: number, x: number, y: number, r: number, fn: (px: number, py: number) => void) {
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          const px = x + i * W;
          const py = y + j * H;
          if (px + r < 0 || px - r > W || py + r < 0 || py - r > H) continue;
          fn(px, py);
        }
      }
    },

    /** 带缓存的单张纹理 */
    _cached(key: string, build: () => THREE.CanvasTexture): THREE.CanvasTexture {
      const hit = this._texCache.get(key);
      if (hit) return hit;
      const tex = build();
      this._texCache.set(key, tex);
      return tex;
    },

    /** 带缓存的图层组 */
    _setCached(key: string, build: () => any) {
      const hit = this._texSetCache.get(key);
      if (hit) return hit;
      const set = build();
      this._texSetCache.set(key, set);
      return set;
    },

    /** 释放 common 域缓存的全部纹理 (场景销毁/重装配; 由门面 dispose 统一调用)。 */
    _disposeCaches() {
      for (const tex of this._texCache.values()) tex.dispose();
      this._texCache.clear();
      for (const set of this._texSetCache.values()) {
        if (set && typeof set === 'object') {
          for (const v of Object.values(set)) {
            if (v && typeof (v as THREE.Texture).dispose === 'function') (v as THREE.Texture).dispose();
          }
        }
      }
      this._texSetCache.clear();
    },

    /** 给灰度画布叠加逐像素细噪 (模拟砂粒 / 绢面 / 毛面), 直接改 ImageData */
    _speckle(ctx: any, W: number, H: number, amount: number, alpha = 1) {
      const img = ctx.getImageData(0, 0, W, H);
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        if (alpha < 1 && Math.random() > alpha) continue;
        const n = (Math.random() - 0.5) * amount;
        const v0 = d[i] + n;
        const v = v0 < 0 ? 0 : v0 > 255 ? 255 : v0;
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
      }
      ctx.putImageData(img, 0, 0);
    },

    // ==================================================================
    // 场景/桌子 程序化纹理 (中式茶室: 木纹 / 绒布 / 地板 / 墙纸 / 地毯 / 字画 / 灯笼)
    // ==================================================================

    // 通用: 对灰度高度图做 Sobel 求导, 生成切线空间法线贴图。
    // 木纹/绒布等凹凸感都来自这里, 避免手工逐像素写 RGB 法线的可读性灾难。
    _normalFromCanvas(hc: HTMLCanvasElement, strength: number): THREE.CanvasTexture {
      const W = hc.width,
        H = hc.height;
      const sctx = hc.getContext('2d', { willReadFrequently: true })!;
      const src = sctx.getImageData(0, 0, W, H).data;
      const out = document.createElement('canvas');
      out.width = W;
      out.height = H;
      const octx = out.getContext('2d', { willReadFrequently: true })!;
      const img = octx.createImageData(W, H);
      const d = img.data;
      const hAt = (x: number, y: number) => {
        const xi = (x + W) % W,
          yi = (y + H) % H;
        return src[(yi * W + xi) * 4] / 255; // 高度图取 R 通道即可
      };
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const dx =
            hAt(x + 1, y - 1) +
            2 * hAt(x + 1, y) +
            hAt(x + 1, y + 1) -
            (hAt(x - 1, y - 1) + 2 * hAt(x - 1, y) + hAt(x - 1, y + 1));
          const dy =
            hAt(x - 1, y + 1) +
            2 * hAt(x, y + 1) +
            hAt(x + 1, y + 1) -
            (hAt(x - 1, y - 1) + 2 * hAt(x, y - 1) + hAt(x + 1, y - 1));
          let nx = -dx * strength,
            ny = -dy * strength,
            nz = 1;
          const len = Math.hypot(nx, ny, nz);
          nx /= len;
          ny /= len;
          nz /= len;
          const i = (y * W + x) * 4;
          d[i] = (nx * 0.5 + 0.5) * 255;
          d[i + 1] = (ny * 0.5 + 0.5) * 255;
          d[i + 2] = (nz * 0.5 + 0.5) * 255;
          d[i + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
      const tex = new THREE.CanvasTexture(out);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = 16;
      return tex; // 法线贴图保持线性空间 (不设 SRGB)
    },

    // 细颗粒噪点 (乘法), 给任何底色加材质颗粒感
    _grain(ctx: any, W: number, H: number, amount: number, alpha = 1) {
      const img = ctx.getImageData(0, 0, W, H);
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        if (Math.random() > alpha) continue;
        const n = (Math.random() - 0.5) * amount;
        d[i] = Math.max(0, Math.min(255, d[i] + n));
        d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
        d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
      }
      ctx.putImageData(img, 0, 0);
    },
  };
}

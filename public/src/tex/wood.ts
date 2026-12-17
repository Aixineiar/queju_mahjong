// ============================================================
// tex/wood.ts — Tex 材质域: wood
// ------------------------------------------------------------
// 由 tex.ts 门面合并为统一的 Tex 对象; 方法内部通过 this 互相调用,
// 合并后 this 指向完整 Tex (与拆分前的单对象语义一致)。
// ============================================================
import * as THREE from 'three';

/** wood 域方法集合 (返回片段, 由 tex.ts 的 Object.assign 合并) */
export function texWood(): any {
  return {
    // 胡桃木纹: 横向纹理 (长条桌框 UV 直接 repeat 沿长度方向), 同步生成法线图。
    // 色图与高度图在同一循环里绘制, 保证凹凸与纹路严格对齐。
    // 说明: 参数是 v8 新增 (materials.ts 按木种取图)。默认 'walnut' → 无参调用
    // 的行为与旧版一致 (旧版就是 _woodCacheData() 的胡桃木), 只是 walnut 这一档
    // 换成了下方 _buildWood 的高精度版本 (长纤维/山形纹/木节/毛孔 + 粗糙度图)。
    _woodCache: null as any,
    makeWood(kind: string = 'walnut'): THREE.CanvasTexture {
      return this._woodSet(kind).color;
    },
    makeWoodNormal(kind: string = 'walnut'): THREE.CanvasTexture {
      return this._woodSet(kind).normal;
    },
    _woodCacheData() {
      if (this._woodCache) return this._woodCache;
      const W = 1024,
        H = 512;
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      const hc = document.createElement('canvas');
      hc.width = W;
      hc.height = H;
      const hctx: any = hc.getContext('2d', { willReadFrequently: true });
      hctx.fillStyle = '#808080';
      hctx.fillRect(0, 0, W, H);
      // 底色: 深胡桃水平渐变 (纹理坐标: x = 沿木纹方向)
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#6e441f');
      g.addColorStop(0.35, '#83521f');
      g.addColorStop(0.65, '#774a1d');
      g.addColorStop(1, '#5f3a18');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      // 长纤维纹: 数十条水平波浪线, 同时写入颜色 (明/暗) 与高度 (浅浮雕)
      for (let i = 0; i < 110; i++) {
        const y0 = Math.random() * H;
        const amp = 3 + Math.random() * 10;
        const freq = 0.006 + Math.random() * 0.014;
        const phase = Math.random() * Math.PI * 2;
        const dark = Math.random() < 0.62;
        const a = 0.05 + Math.random() * 0.16;
        ctx.strokeStyle = dark ? `rgba(30,15,4,${a})` : `rgba(168,116,66,${a * 0.7})`;
        ctx.lineWidth = 0.5 + Math.random() * 2.4;
        ctx.beginPath();
        for (let x = 0; x <= W; x += 8) {
          const y = y0 + Math.sin(x * freq + phase) * amp + Math.sin(x * freq * 3.7 + phase * 2) * amp * 0.3;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        if (dark) {
          hctx.strokeStyle = `rgba(${Math.round(128 - a * 400)},128,128,1)`;
          hctx.lineWidth = ctx.lineWidth;
          hctx.beginPath();
          for (let x = 0; x <= W; x += 8) {
            const y = y0 + Math.sin(x * freq + phase) * amp + Math.sin(x * freq * 3.7 + phase * 2) * amp * 0.3;
            if (x === 0) hctx.moveTo(x, y);
            else hctx.lineTo(x, y);
          }
          hctx.stroke();
        }
      }
      // 山形纹 (cathedral grain): 板端生长轮的抛物线弧
      for (let i = 0; i < 5; i++) {
        const cx = Math.random() * W,
          cy = Math.random() * H;
        const tilt = (Math.random() - 0.5) * 0.6;
        for (let r = 8; r < 90; r += 6) {
          const a = 0.05 + (1 - r / 90) * 0.06;
          ctx.strokeStyle = `rgba(38,20,6,${a})`;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.ellipse(cx, cy, r * 1.7, r * 0.55, tilt, Math.PI * 1.05, Math.PI * 1.95);
          ctx.stroke();
          hctx.strokeStyle = 'rgba(70,128,128,1)';
          hctx.lineWidth = 1.6;
          hctx.beginPath();
          hctx.ellipse(cx, cy, r * 1.7, r * 0.55, tilt, Math.PI * 1.05, Math.PI * 1.95);
          hctx.stroke();
        }
      }
      // 木节: 同心椭圆
      for (let i = 0; i < 3; i++) {
        const kx = Math.random() * W,
          ky = H * 0.2 + Math.random() * H * 0.6;
        for (let r = 16; r > 0; r -= 2) {
          ctx.strokeStyle = `rgba(30,15,5,${0.06 + (16 - r) * 0.012})`;
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.ellipse(kx, ky, r * 1.5, r * 0.9, 0.3, 0, Math.PI * 2);
          ctx.stroke();
          hctx.strokeStyle = `rgba(${Math.round(128 - (16 - r) * 5)},128,128,1)`;
          hctx.lineWidth = 1.3;
          hctx.beginPath();
          hctx.ellipse(kx, ky, r * 1.5, r * 0.9, 0.3, 0, Math.PI * 2);
          hctx.stroke();
        }
      }
      this._grain(ctx, W, H, 14);
      const color = new THREE.CanvasTexture(c);
      color.wrapS = color.wrapT = THREE.RepeatWrapping;
      color.anisotropy = 8;
      color.colorSpace = THREE.SRGBColorSpace;
      const normal = this._normalFromCanvas(hc, 1.6);
      this._woodCache = { color, normal };
      return this._woodCache;
    },

    // ------------------------------------------------------------------
    // 木料: 4 个木种 × (颜色 / 法线 / 粗糙度)
    // ------------------------------------------------------------------
    /** 木种归一化: 未知值一律回退 walnut (无参调用 = walnut, 与旧版等价) */
    _woodKind(kind: string) {
      return kind === 'rosewood' || kind === 'cherry' || kind === 'ebony' ? kind : 'walnut';
    },

    /** 木种配色表 */
    _woodPal(kind: string) {
      const pal: any = {
        walnut: {
          base: '#6b4420',
          fiberDark: 'rgba(28,14,4,',
          fiberLight: 'rgba(176,124,72,',
          cathedral: 'rgba(38,20,6,',
          pore: 'rgba(22,10,2,',
          roughBase: '#d2d2d2',
          planks: 0,
        },
        rosewood: {
          base: '#4e2018',
          fiberDark: 'rgba(20,6,4,',
          fiberLight: 'rgba(152,74,54,',
          cathedral: 'rgba(28,8,6,',
          pore: 'rgba(14,4,2,',
          roughBase: '#d0d0d0',
          planks: 0,
        },
        // 樱桃木只被地板使用: 自带拼板缝与逐板色差, 平铺后直接是长条地板
        cherry: {
          base: '#a97a48',
          fiberDark: 'rgba(56,30,10,',
          fiberLight: 'rgba(214,166,112,',
          cathedral: 'rgba(70,38,14,',
          pore: 'rgba(46,24,8,',
          roughBase: '#d6d6d6',
          planks: 4,
        },
        ebony: {
          base: '#241a13',
          fiberDark: 'rgba(8,4,2,',
          fiberLight: 'rgba(96,78,62,',
          cathedral: 'rgba(10,6,4,',
          pore: 'rgba(4,2,1,',
          roughBase: '#c4c4c4',
          planks: 0,
        },
      };
      return pal[kind] || pal.walnut;
    },

    /**
     * 预生成木纹特征 (只用一次随机序列): 长纤维 / 山形纹 / 木节 / 毛孔 / 板缝。
     * 坐标全部归一化到 [0,1), 这样同一组特征可以按不同分辨率重绘 ——
     * 颜色图 1024×512、高度图 512×256、粗糙度图 256×128 共用同一套坐标,
     * 凹凸与纹路严格对齐。
     */
    _woodFeat(kind: string, seed: number) {
      const rnd = this._rng(seed);
      const dense = kind === 'ebony' ? 150 : kind === 'rosewood' ? 130 : 112;
      const fibers: any[] = [];
      for (let i = 0; i < dense; i++) {
        fibers.push({
          y: rnd(),
          // 振幅按 H 归一化; 频率用「整周期数」保证 x 方向首尾同相 → 无缝
          amp: 0.004 + rnd() * 0.022,
          k: 1 + Math.floor(rnd() * 3),
          ph: rnd() * Math.PI * 2,
          k2: 3 + Math.floor(rnd() * 7),
          ph2: rnd() * Math.PI * 2,
          w: 0.5 + rnd() * 2.3,
          dark: rnd() < 0.64,
          a: 0.05 + rnd() * 0.16,
        });
      }
      const cathedrals: any[] = [];
      const nCat = 4 + Math.floor(rnd() * 3);
      for (let i = 0; i < nCat; i++) {
        cathedrals.push({
          x: rnd(),
          y: rnd(),
          rx: 0.1 + rnd() * 0.13,
          ry: 0.03 + rnd() * 0.055,
          tilt: (rnd() - 0.5) * 0.7,
          rings: 7 + Math.floor(rnd() * 5),
        });
      }
      const knots: any[] = [];
      const nKnot = 2 + Math.floor(rnd() * 2);
      for (let i = 0; i < nKnot; i++) {
        knots.push({
          x: rnd(),
          y: rnd(),
          rx: 0.018 + rnd() * 0.032,
          ry: 0.012 + rnd() * 0.026,
          rot: (rnd() - 0.5) * 0.8,
          rings: 7,
        });
      }
      const pores: any[] = [];
      for (let i = 0; i < 820; i++) {
        pores.push({
          x: rnd(),
          y: rnd(),
          len: 0.004 + rnd() * 0.012,
          // 毛孔顺着纤维走, 只允许小幅偏角
          ang: (rnd() - 0.5) * 0.26,
          w: 0.6 + rnd() * 0.9,
          a: 0.1 + rnd() * 0.22,
        });
      }
      // 板面大尺度色斑 (染色不均 / 受光差异)
      const blobs: any[] = [];
      for (let i = 0; i < 14; i++) {
        blobs.push({
          x: rnd(),
          y: rnd(),
          r: 0.1 + rnd() * 0.22,
          dark: rnd() < 0.55,
          a: 0.03 + rnd() * 0.05,
        });
      }
      // 拼板缝 (仅 cherry): 沿 u 方向的整幅横缝, v 取 1/planks 的整数倍 → 平铺无缝
      const planks: any[] = [];
      const np = this._woodPal(kind).planks | 0;
      for (let i = 0; i < np; i++) planks.push({ v: i / np, tone: (rnd() - 0.5) * 0.1 });
      return { fibers, cathedrals, knots, pores, blobs, planks, np };
    },

    /**
     * 把同一组木纹特征绘制到指定图层 (color / height / rough 任意组合)。
     * 所有几何量都以 W/H 归一化后重算, 因此不同分辨率下纹路完全重合。
     */
    _paintWood(W: number, H: number, feat: any, pal: any, t: any) {
      const { color, height, rough } = t;
      const S = W / 1024; // 线宽缩放基准
      const px = (u: number) => u * W;
      const py = (v: number) => v * H;
      if (color) {
        color.fillStyle = pal.base;
        color.fillRect(0, 0, W, H);
      }
      if (height) {
        height.fillStyle = '#808080';
        height.fillRect(0, 0, W, H);
      }
      if (rough) {
        rough.fillStyle = pal.roughBase;
        rough.fillRect(0, 0, W, H);
      }
      // --- 拼板缝 (cherry 地板): 逐板色差 + 缝线凹槽 ---
      if (feat.planks.length) {
        for (const pk of feat.planks) {
          const y0 = py(pk.v);
          if (color) {
            color.fillStyle = pk.tone > 0 ? `rgba(255,226,180,${pk.tone})` : `rgba(24,10,2,${-pk.tone})`;
            color.fillRect(0, y0, W, H / feat.np);
          }
          // 板缝: 一条暗线 + 紧邻的高光, 高度图上是一条深槽
          const lw = Math.max(1, 2.2 * S);
          if (color) {
            color.fillStyle = 'rgba(16,8,2,.55)';
            color.fillRect(0, y0 - lw * 0.5, W, lw);
            color.fillStyle = 'rgba(214,176,126,.18)';
            color.fillRect(0, y0 + lw * 0.5, W, Math.max(1, lw * 0.7));
          }
          if (height) {
            height.fillStyle = 'rgb(96,96,96)';
            height.fillRect(0, y0 - lw * 0.5, W, lw);
            height.fillStyle = 'rgb(158,158,158)';
            height.fillRect(0, y0 + lw * 0.5, W, Math.max(1, lw * 0.7));
          }
          if (rough) {
            rough.fillStyle = 'rgba(255,255,255,.25)';
            rough.fillRect(0, y0 - lw * 0.5, W, lw);
          }
        }
      }
      // --- 大尺度色斑 ---
      for (const b of feat.blobs) {
        const r = px(b.r);
        this._wrap9(W, H, px(b.x), py(b.y), r, (cx: number, cy: number) => {
          if (color) {
            const g = color.createRadialGradient(cx, cy, 0, cx, cy, r);
            g.addColorStop(0, b.dark ? `rgba(26,12,4,${b.a})` : `rgba(196,148,98,${b.a * 0.85})`);
            g.addColorStop(1, 'rgba(0,0,0,0)');
            color.fillStyle = g;
            color.beginPath();
            color.arc(cx, cy, r, 0, Math.PI * 2);
            color.fill();
          }
          if (height) {
            const g = height.createRadialGradient(cx, cy, 0, cx, cy, r);
            g.addColorStop(0, b.dark ? 'rgba(118,118,118,.5)' : 'rgba(142,142,142,.5)');
            g.addColorStop(1, 'rgba(128,128,128,0)');
            height.fillStyle = g;
            height.beginPath();
            height.arc(cx, cy, r, 0, Math.PI * 2);
            height.fill();
          }
          if (rough) {
            const g = rough.createRadialGradient(cx, cy, 0, cx, cy, r);
            g.addColorStop(0, b.dark ? 'rgba(150,150,150,.35)' : 'rgba(255,255,255,.3)');
            g.addColorStop(1, 'rgba(128,128,128,0)');
            rough.fillStyle = g;
            rough.beginPath();
            rough.arc(cx, cy, r, 0, Math.PI * 2);
            rough.fill();
          }
        });
      }
      // --- 长纤维: 水平波浪线, 同时写颜色(明暗) / 高度(浅浮雕) / 粗糙度 ---
      for (const f of feat.fibers) {
        const yBase = py(f.y);
        const amp = f.amp * H;
        const lw = Math.max(0.55, f.w * S);
        const step = Math.max(4, W / 72);
        // 只有振幅能把线推到画布外时才需要上下补画 (保证纵向平铺无缝)
        const dys: number[] = [0];
        if (yBase - amp - lw < 0) dys.push(H);
        if (yBase + amp + lw > H) dys.push(-H);
        for (const dy of dys) {
          const path = (c: any) => {
            c.beginPath();
            for (let x = 0; x <= W; x += step) {
              const u = x / W;
              const y =
                yBase +
                dy +
                Math.sin(u * Math.PI * 2 * f.k + f.ph) * amp +
                Math.sin(u * Math.PI * 2 * f.k2 + f.ph2) * amp * 0.32;
              if (x === 0) c.moveTo(x, y);
              else c.lineTo(x, y);
            }
            c.stroke();
          };
          if (color) {
            color.strokeStyle = (f.dark ? pal.fiberDark : pal.fiberLight) + f.a + ')';
            color.lineWidth = lw;
            path(color);
          }
          if (height) {
            height.strokeStyle = f.dark ? 'rgb(106,106,106)' : 'rgb(152,152,152)';
            height.lineWidth = lw;
            path(height);
          }
          if (rough) {
            rough.strokeStyle = f.dark ? 'rgba(255,255,255,.10)' : 'rgba(0,0,0,.07)';
            rough.lineWidth = lw;
            path(rough);
          }
        }
      }
      // --- 山形纹 (cathedral grain): 板端生长轮被切出的同心弧 ---
      for (const cd of feat.cathedrals) {
        const cx = px(cd.x);
        const cy = py(cd.y);
        for (let i = 1; i <= cd.rings; i++) {
          const tt = i / cd.rings;
          const rx = cd.rx * W * tt;
          const ry = cd.ry * H * tt;
          const a = 0.045 + (1 - tt) * 0.075;
          const lw = Math.max(0.7, 1.5 * S);
          this._wrap9(W, H, cx, cy, Math.max(rx, ry) + lw, (ex: number, ey: number) => {
            if (color) {
              color.strokeStyle = pal.cathedral + a + ')';
              color.lineWidth = lw;
              color.beginPath();
              color.ellipse(ex, ey, rx, ry, cd.tilt, Math.PI * 1.02, Math.PI * 1.98);
              color.stroke();
            }
            if (height) {
              height.strokeStyle = 'rgb(112,112,112)';
              height.lineWidth = lw;
              height.beginPath();
              height.ellipse(ex, ey, rx, ry, cd.tilt, Math.PI * 1.02, Math.PI * 1.98);
              height.stroke();
            }
            if (rough) {
              rough.strokeStyle = 'rgba(0,0,0,.08)';
              rough.lineWidth = lw;
              rough.beginPath();
              rough.ellipse(ex, ey, rx, ry, cd.tilt, Math.PI * 1.02, Math.PI * 1.98);
              rough.stroke();
            }
          });
        }
      }
      // --- 木节: 同心椭圆 + 深色节心 ---
      for (const kn of feat.knots) {
        const cx = px(kn.x);
        const cy = py(kn.y);
        for (let i = kn.rings; i >= 1; i--) {
          const tt = i / kn.rings;
          const rx = kn.rx * W * tt;
          const ry = kn.ry * H * tt;
          const a = 0.06 + (1 - tt) * 0.1;
          const lw = Math.max(0.7, 1.3 * S);
          this._wrap9(W, H, cx, cy, Math.max(rx, ry) + lw, (ex: number, ey: number) => {
            if (color) {
              color.strokeStyle = pal.cathedral + a + ')';
              color.lineWidth = lw;
              color.beginPath();
              color.ellipse(ex, ey, rx, ry, kn.rot, 0, Math.PI * 2);
              color.stroke();
            }
            if (height) {
              height.strokeStyle = 'rgb(108,108,108)';
              height.lineWidth = lw;
              height.beginPath();
              height.ellipse(ex, ey, rx, ry, kn.rot, 0, Math.PI * 2);
              height.stroke();
            }
          });
        }
        // 节心: 一小团深色 (高度上是凹坑)
        const kr = kn.rx * W * 0.7;
        this._wrap9(W, H, cx, cy, kr, (ex: number, ey: number) => {
          if (color) {
            const g = color.createRadialGradient(ex, ey, 0, ex, ey, kr);
            g.addColorStop(0, pal.cathedral + '0.55)');
            g.addColorStop(1, pal.cathedral + '0)');
            color.fillStyle = g;
            color.beginPath();
            color.arc(ex, ey, kr, 0, Math.PI * 2);
            color.fill();
          }
          if (height) {
            const g = height.createRadialGradient(ex, ey, 0, ex, ey, kr);
            g.addColorStop(0, 'rgba(104,104,104,.75)');
            g.addColorStop(1, 'rgba(128,128,128,0)');
            height.fillStyle = g;
            height.beginPath();
            height.arc(ex, ey, kr, 0, Math.PI * 2);
            height.fill();
          }
        });
      }
      // --- 毛孔: 沿纤维方向的细小凹痕 (批量成两条路径, 避免上万次 stroke) ---
      if (color || height || rough) {
        if (color) {
          color.strokeStyle = pal.pore + '0.2)';
          color.lineWidth = Math.max(0.5, 0.9 * S);
          color.beginPath();
        }
        if (height) {
          height.strokeStyle = 'rgb(116,116,116)';
          height.lineWidth = Math.max(0.5, 0.9 * S);
          height.beginPath();
        }
        if (rough) {
          rough.strokeStyle = 'rgba(255,255,255,.16)';
          rough.lineWidth = Math.max(0.5, 0.9 * S);
          rough.beginPath();
        }
        for (const p of feat.pores) {
          const x = px(p.x);
          const y = py(p.y);
          const len = p.len * W;
          const dx = Math.cos(p.ang) * len;
          const dy = Math.sin(p.ang) * len;
          this._wrap9(W, H, x, y, len, (sx: number, sy: number) => {
            if (color) {
              color.moveTo(sx, sy);
              color.lineTo(sx + dx, sy + dy);
            }
            if (height) {
              height.moveTo(sx, sy);
              height.lineTo(sx + dx, sy + dy);
            }
            if (rough) {
              rough.moveTo(sx, sy);
              rough.lineTo(sx + dx, sy + dy);
            }
          });
        }
        if (color) color.stroke();
        if (height) height.stroke();
        if (rough) rough.stroke();
      }
    },

    /** 木料三图组: 颜色 1024×512 / 法线(高度 512×256) / 粗糙度 256×128 */
    _woodSet(kind: string) {
      const k = this._woodKind(kind);
      return this._setCached(`wood:${k}`, () => {
        const pal = this._woodPal(k);
        const seeds: any = { walnut: 20260418, rosewood: 771133, cherry: 513077, ebony: 99173 };
        const feat = this._woodFeat(k, seeds[k] || 20260418);
        const cc = this._canvas(1024, 512);
        this._paintWood(1024, 512, feat, pal, { color: cc.ctx });
        this._grain(cc.ctx, 1024, 512, 13);
        const hc = this._canvas(512, 256);
        this._paintWood(512, 256, feat, pal, { height: hc.ctx });
        const rc = this._canvas(256, 128);
        this._paintWood(256, 128, feat, pal, { rough: rc.ctx });
        return {
          color: this._colorTex(cc.c),
          normal: this._normalFromCanvas(hc.c, 1.5),
          rough: this._grayTex(rc.c),
        };
      });
    },

    /** 木纹颜色贴图 (kind 默认 walnut = 旧版行为) */
    makeWoodRough(kind: string = 'walnut'): THREE.CanvasTexture {
      return this._woodSet(kind).rough;
    },
  };
}

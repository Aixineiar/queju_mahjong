// ============================================================
// tex/fabric.ts — Tex 材质域: fabric
// ------------------------------------------------------------
// 由 tex.ts 门面合并为统一的 Tex 对象; 方法内部通过 this 互相调用,
// 合并后 this 指向完整 Tex (与拆分前的单对象语义一致)。
// ============================================================
import * as THREE from 'three';

/** fabric 域方法集合 (返回片段, 由 tex.ts 的 Object.assign 合并) */
export function texFabric(): any {
  return {
    // 台面绒布: 墨绿呢面 + 纤维噪点; 法线用细织纹 (经纬浮点)
    _feltCache: null as any,
    makeFelt(): THREE.CanvasTexture {
      return this._feltCacheData().color;
    },
    makeFeltNormal(): THREE.CanvasTexture {
      return this._feltCacheData().normal;
    },
    _feltCacheData() {
      if (this._feltCache) return this._feltCache;
      const W = 512,
        H = 512;
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      // 纯色底: 不用渐变 (repeat 平铺时斜向渐变会在每块绒布上留下可见的方格接缝)
      ctx.fillStyle = '#1a6340';
      ctx.fillRect(0, 0, W, H);
      // 纤维丝: 大量短线, 随机方向轻微偏绿/偏暗
      for (let i = 0; i < 2600; i++) {
        const x = Math.random() * W,
          y = Math.random() * H;
        const ang = Math.random() * Math.PI * 2,
          len = 2 + Math.random() * 5;
        const light = Math.random() < 0.5;
        ctx.strokeStyle = light
          ? `rgba(110,196,148,${0.04 + Math.random() * 0.07})`
          : `rgba(6,36,20,${0.04 + Math.random() * 0.09})`;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
        ctx.stroke();
      }
      this._grain(ctx, W, H, 14);
      const color = new THREE.CanvasTexture(c);
      color.wrapS = color.wrapT = THREE.RepeatWrapping;
      color.anisotropy = 8;
      color.colorSpace = THREE.SRGBColorSpace;
      // 织纹高度图: 细密编织 (每 2px 一格, 经纬交替明暗), 供法线图生成细腻布纹
      const hc = document.createElement('canvas');
      hc.width = hc.height = 128;
      const hctx: any = hc.getContext('2d', { willReadFrequently: true });
      hctx.fillStyle = '#808080';
      hctx.fillRect(0, 0, 128, 128);
      for (let y = 0; y < 128; y += 2) {
        for (let x = 0; x < 128; x += 2) {
          const warp = ((x / 2 + y / 2) & 1) === 0;
          const v = warp ? 142 : 114;
          hctx.fillStyle = `rgb(${v},${v},${v})`;
          hctx.fillRect(x, y, 2, 2);
        }
      }
      this._grain(hctx, 128, 128, 34);
      const normal = this._normalFromCanvas(hc, 1.6);
      this._feltCache = { color, normal };
      return this._feltCache;
    },

    // 绒布压边条: 深绿底 + 双金线 + 暗纹, 沿长度 repeat (非重复方向只有 1 格)
    makeFeltBorder() {
      const W = 512,
        H = 128,
        c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#14522f');
      g.addColorStop(0.5, '#0f4427');
      g.addColorStop(1, '#0b3a20');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      // 暗回纹 (沿长度方向的重复几何纹)
      ctx.strokeStyle = 'rgba(190,150,90,0.14)';
      ctx.lineWidth = 3;
      for (let x = 24; x < W; x += 64) {
        ctx.strokeRect(x, H / 2 - 12, 28, 24);
        ctx.strokeRect(x + 8, H / 2 - 5, 12, 10);
      }
      // 双金线
      const goldLine = (y: number, w: number, a: number) => {
        const lg = ctx.createLinearGradient(0, y - w, 0, y + w);
        lg.addColorStop(0, 'rgba(255,222,140,0)');
        lg.addColorStop(0.5, `rgba(238,196,110,${a})`);
        lg.addColorStop(1, 'rgba(255,222,140,0)');
        ctx.fillStyle = lg;
        ctx.fillRect(0, y - w, W, w * 2);
      };
      goldLine(H * 0.24, 2.5, 0.85);
      goldLine(H * 0.76, 2.5, 0.85);
      goldLine(H * 0.3, 1, 0.4);
      goldLine(H * 0.7, 1, 0.4);
      this._grain(ctx, W, H, 12);
      const tex = new THREE.CanvasTexture(c);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = 8;
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    },

    // 骰盅盘底: 绛红绒 + 径向暗角 + 中心「雀」暗纹 (单张, 不 repeat)
    makeTrayFelt() {
      const S = 512,
        c = document.createElement('canvas');
      c.width = c.height = S;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#6f2a1c';
      ctx.fillRect(0, 0, S, S);
      for (let i = 0; i < 1400; i++) {
        const x = Math.random() * S,
          y = Math.random() * S;
        const ang = Math.random() * Math.PI * 2,
          len = 2 + Math.random() * 4;
        ctx.strokeStyle = Math.random() < 0.5 ? 'rgba(255,160,130,0.07)' : 'rgba(36,6,3,0.09)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
        ctx.stroke();
      }
      // 径向暗角
      const v = ctx.createRadialGradient(S / 2, S / 2, S * 0.15, S / 2, S / 2, S * 0.72);
      v.addColorStop(0, 'rgba(0,0,0,0)');
      v.addColorStop(1, 'rgba(0,0,0,0.38)');
      ctx.fillStyle = v;
      ctx.fillRect(0, 0, S, S);
      // 中心暗字
      ctx.font = `bold ${S * 0.42}px "KaiTi","STKaiti",serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(255,190,150,0.09)';
      ctx.fillText('雀', S / 2, S * 0.54);
      const tex = new THREE.CanvasTexture(c);
      tex.anisotropy = 8;
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    },

    // 中式地毯: 靛青地 + 赭石回纹边 + 中央团花 (直角外形, 四周 alpha 透明)
    makeRug() {
      const W = 1024,
        H = 768,
        c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      const M = 26;
      // 直角外形: 直接整幅矩形, 无圆角路径
      // 外框 (赭石, 压暗避免喧宾夺主)
      const og = ctx.createLinearGradient(0, 0, 0, H);
      og.addColorStop(0, '#6e3a20');
      og.addColorStop(1, '#5a2e17');
      ctx.fillStyle = og;
      ctx.fillRect(M, M, W - 2 * M, H - 2 * M);
      // 回纹带 (小尺寸低对比, 远看是织物纹理而非卡通图形)
      ctx.strokeStyle = 'rgba(214,188,142,0.38)';
      ctx.lineWidth = 2.5;
      const bw = 46;
      for (let x = M + 12; x < W - M - 12; x += 18) {
        for (const y of [M + bw / 2, H - M - bw / 2]) {
          ctx.strokeRect(x, y - 5, 7, 10);
          ctx.strokeRect(x + 7, y - 2.5, 5, 5);
        }
      }
      for (let y = M + 12; y < H - M - 12; y += 18) {
        for (const x of [M + bw / 2, W - M - bw / 2]) {
          ctx.strokeRect(x - 5, y, 10, 7);
          ctx.strokeRect(x - 2.5, y + 7, 5, 5);
        }
      }
      // 内场 (靛青)
      ctx.save();
      ctx.beginPath();
      ctx.rect(M + bw, M + bw, W - 2 * (M + bw), H - 2 * (M + bw));
      ctx.clip();
      ctx.fillStyle = '#222c44';
      ctx.fillRect(M + bw, M + bw, W - 2 * (M + bw), H - 2 * (M + bw));
      // 内边细金线
      ctx.strokeStyle = 'rgba(214,182,120,0.38)';
      ctx.lineWidth = 2.5;
      ctx.strokeRect(M + bw + 8, M + bw + 8, W - 2 * (M + bw) - 16, H - 2 * (M + bw) - 16);
      // 中央团花: 同心菱形 (低饱和)
      const cx = W / 2,
        cy = H / 2;
      for (let i = 5; i >= 1; i--) {
        const s = i * 42;
        ctx.beginPath();
        ctx.moveTo(cx, cy - s);
        ctx.lineTo(cx + s * 1.35, cy);
        ctx.lineTo(cx, cy + s);
        ctx.lineTo(cx - s * 1.35, cy);
        ctx.closePath();
        ctx.fillStyle = i % 2 === 1 ? '#8e4429' : '#c9b48c';
        ctx.fill();
        ctx.strokeStyle = 'rgba(34,22,12,0.3)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(cx, cy, 30, 0, Math.PI * 2);
      ctx.fillStyle = '#222c44';
      ctx.fill();
      // 四角如意云头 (简化圆弧)
      for (const [sx, sy] of [
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1],
      ]) {
        const px = cx + sx * (W / 2 - M - bw - 110),
          py = cy + sy * (H / 2 - M - bw - 88);
        ctx.beginPath();
        ctx.arc(px, py, 40, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(214,182,120,0.28)';
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(px, py, 22, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(142,68,41,0.45)';
        ctx.fill();
      }
      ctx.restore();
      this._grain(ctx, W, H, 14, 0.6);
      const tex = new THREE.CanvasTexture(c);
      tex.anisotropy = 8;
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    },

    // ------------------------------------------------------------------
    // 织物: 绒布 / 压边条 / 地毯 / 流苏 / 绸面
    // ------------------------------------------------------------------
    /**
     * 绒布粗糙度: 底色是「很粗糙」(亮), 只有经纬浮点的凸起处略微压暗 ——
     * 这样 sheen 高光会顺着织纹方向闪, 而不是整片糊成一块塑料布。
     */
    makeFeltRough(): THREE.CanvasTexture {
      return this._cached('felt:rough', () => {
        const W = 512;
        const H = 512;
        const { c, ctx } = this._canvas(W, H);
        ctx.fillStyle = '#efefef';
        ctx.fillRect(0, 0, W, H);
        // 织纹: 每 8px 一格 (= 法线图 128px/2px 格的同一密度), 经纬交替
        for (let y = 0; y < H; y += 8) {
          for (let x = 0; x < W; x += 8) {
            const warp = ((x / 8 + y / 8) & 1) === 0;
            ctx.fillStyle = warp ? 'rgba(255,255,255,.35)' : 'rgba(214,214,214,.35)';
            ctx.fillRect(x, y, 8, 8);
          }
        }
        // 纤维方向的高光条 (随机短线, 与颜色图的纤维同尺度)
        for (let i = 0; i < 1800; i++) {
          const x = Math.random() * W;
          const y = Math.random() * H;
          const ang = Math.random() * Math.PI * 2;
          const len = 3 + Math.random() * 9;
          ctx.strokeStyle = Math.random() < 0.5 ? 'rgba(255,255,255,.18)' : 'rgba(196,196,196,.16)';
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
          ctx.stroke();
        }
        // 压痕/磨损: 大而淡的暗块 (更光滑), 环绕绘制保证平铺
        for (let i = 0; i < 8; i++) {
          const bx = Math.random() * W;
          const by = Math.random() * H;
          const br = 40 + Math.random() * 90;
          this._wrap9(W, H, bx, by, br, (x: number, y: number) => {
            const g = ctx.createRadialGradient(x, y, 0, x, y, br);
            g.addColorStop(0, 'rgba(176,176,176,.22)');
            g.addColorStop(1, 'rgba(176,176,176,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(x, y, br, 0, Math.PI * 2);
            ctx.fill();
          });
        }
        this._speckle(ctx, W, H, 26);
        return this._grayTex(c);
      });
    },

    /** 压边条法线: 双金线是「绣上去的凸线」, 暗回纹略凸, 布面有细织纹 */
    makeFeltBorderNormal(): THREE.CanvasTexture {
      return this._cached('feltBorder:normal', () => {
        const W = 512;
        const H = 128;
        const { c, ctx } = this._canvas(W, H);
        ctx.fillStyle = '#808080';
        ctx.fillRect(0, 0, W, H);
        // 布面细织纹 (2px 格, 与绒布同一密度感)
        for (let y = 0; y < H; y += 2) {
          for (let x = 0; x < W; x += 2) {
            const v = ((x / 2 + y / 2) & 1) === 0 ? 132 : 124;
            ctx.fillStyle = `rgb(${v},${v},${v})`;
            ctx.fillRect(x, y, 2, 2);
          }
        }
        // 暗回纹: 绣线凸起 (与颜色图完全同坐标: x=24 起每 64 一格)
        ctx.strokeStyle = 'rgb(150,150,150)';
        ctx.lineWidth = 2.4;
        for (let x = 24; x < W; x += 64) {
          ctx.strokeRect(x, H / 2 - 12, 28, 24);
          ctx.strokeRect(x + 8, H / 2 - 5, 12, 10);
        }
        // 双金线: 两粗两细, 粗线凸得更高
        const goldLine = (y: number, w: number, v: number) => {
          const lg = ctx.createLinearGradient(0, y - w, 0, y + w);
          lg.addColorStop(0, 'rgba(128,128,128,0)');
          lg.addColorStop(0.5, `rgb(${v},${v},${v})`);
          lg.addColorStop(1, 'rgba(128,128,128,0)');
          ctx.fillStyle = lg;
          ctx.fillRect(0, y - w, W, w * 2);
        };
        goldLine(H * 0.24, 3, 196);
        goldLine(H * 0.76, 3, 196);
        goldLine(H * 0.3, 1.4, 160);
        goldLine(H * 0.7, 1.4, 160);
        return this._normalFromCanvas(c, 1.15);
      });
    },

    /**
     * 地毯法线: 按 makeRug 的几何 (外框 / 回纹带 / 内场 / 团花 / 四角云头) 建高度图。
     * 分辨率取一半 (512×384), 只求低频起伏 —— 绒面高频质感交给 roughness。
     */
    makeRugNormal(): THREE.CanvasTexture {
      return this._cached('rug:normal', () => {
        const W = 512;
        const H = 384;
        const { c, ctx } = this._canvas(W, H);
        const sx = W / 1024; // makeRug 是 1024×768, 这里等比缩放
        const sy = H / 768;
        const M = 26 * sx;
        const bw = 46 * sx;
        ctx.fillStyle = 'rgb(126,126,126)';
        ctx.fillRect(0, 0, W, H);
        // 外框 (略高)
        ctx.fillStyle = 'rgb(140,140,140)';
        ctx.fillRect(M, M, W - 2 * M, H - 2 * M);
        // 回纹带: 一圈略凸的窄边 (压在地毯边缘的「圈绒」)
        ctx.fillStyle = 'rgb(132,132,132)';
        ctx.fillRect(M + 6 * sx, M + 6 * sy, W - 2 * (M + 6 * sx), H - 2 * (M + 6 * sy));
        // 内场 (平绒, 略低)
        ctx.fillStyle = 'rgb(122,122,122)';
        ctx.fillRect(M + bw, M + bw, W - 2 * (M + bw), H - 2 * (M + bw));
        // 内边细金线 (凸)
        ctx.strokeStyle = 'rgb(150,150,150)';
        ctx.lineWidth = 1.6;
        ctx.strokeRect(M + bw + 4, M + bw + 4, W - 2 * (M + bw) - 8, H - 2 * (M + bw) - 8);
        // 中央团花: 同心菱形逐层高差 + 中心圆 (与 makeRug 同参数)
        const cx = W / 2;
        const cy = H / 2;
        for (let i = 5; i >= 1; i--) {
          const s = i * 42 * sx;
          ctx.beginPath();
          ctx.moveTo(cx, cy - s);
          ctx.lineTo(cx + s * 1.35, cy);
          ctx.lineTo(cx, cy + s);
          ctx.lineTo(cx - s * 1.35, cy);
          ctx.closePath();
          ctx.fillStyle = i % 2 === 1 ? 'rgb(138,138,138)' : 'rgb(128,128,128)';
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(cx, cy, 15 * sx, 0, Math.PI * 2);
        ctx.fillStyle = 'rgb(118,118,118)';
        ctx.fill();
        // 四角如意云头: 环形凸起
        for (const [dx, dy] of [
          [1, 1],
          [-1, 1],
          [1, -1],
          [-1, -1],
        ]) {
          const pxx = cx + dx * (W / 2 - M - bw - 55 * sx);
          const pyy = cy + dy * (H / 2 - M - bw - 44 * sy);
          ctx.beginPath();
          ctx.arc(pxx, pyy, 20 * sx, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgb(142,142,142)';
          ctx.lineWidth = 2.2;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(pxx, pyy, 11 * sx, 0, Math.PI * 2);
          ctx.fillStyle = 'rgb(146,146,146)';
          ctx.fill();
        }
        // 绒面高频: 短绒颗粒 (法线强度低, 只贡献细腻的绒感)
        this._speckle(ctx, W, H, 34);
        return this._normalFromCanvas(c, 1.35);
      });
    },

    /**
     * 地毯流苏 (alpha 图): 透明底 + 一排竖向穗子, 顶端一条实的包边。
     * 材质用 alphaTest=0.35 + DoubleSide, 所以穗子要画得够实, 边缘可以略虚。
     */
    makeRugFringe(): THREE.CanvasTexture {
      return this._cached('rug:fringe', () => {
        const W = 256;
        const H = 256;
        const { c, ctx } = this._canvas(W, H);
        ctx.clearRect(0, 0, W, H);
        // 顶端包边 (地毯本体压住流苏的那一段)
        const band = 26;
        const bg = ctx.createLinearGradient(0, 0, 0, band);
        bg.addColorStop(0, '#6e3a20');
        bg.addColorStop(1, '#5a2e17');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, band);
        ctx.fillStyle = 'rgba(214,182,120,.4)';
        ctx.fillRect(0, band - 3, W, 2);
        // 穗子: 沿宽度均匀分布 + 抖动, 长度错落, 末端渐细
        const n = 64;
        for (let i = 0; i < n; i++) {
          const x0 = ((i + Math.random() * 0.8) / n) * W;
          const w = 1.4 + Math.random() * 1.8;
          const len = band + (H - band) * (0.62 + Math.random() * 0.38);
          const sway = (Math.random() - 0.5) * 7;
          const light = Math.random() < 0.5;
          const g = ctx.createLinearGradient(0, band, 0, len);
          if (light) {
            g.addColorStop(0, 'rgba(228,206,158,0.95)');
            g.addColorStop(0.65, 'rgba(206,180,132,0.85)');
            g.addColorStop(1, 'rgba(180,152,108,0)');
          } else {
            g.addColorStop(0, 'rgba(200,172,124,0.95)');
            g.addColorStop(0.65, 'rgba(168,138,96,0.8)');
            g.addColorStop(1, 'rgba(140,112,76,0)');
          }
          ctx.strokeStyle = g;
          ctx.lineWidth = w;
          ctx.lineCap = 'round';
          this._wrap9(W, H, x0, 0, w + Math.abs(sway) + 4, (x: number) => {
            ctx.beginPath();
            ctx.moveTo(x, band - 2);
            ctx.quadraticCurveTo(x + sway * 0.5, band + (len - band) * 0.5, x + sway, len);
            ctx.stroke();
          });
        }
        // 少量散落绒毛, 打散整齐的梳齿感
        for (let i = 0; i < 160; i++) {
          const x = Math.random() * W;
          const y = band + Math.random() * (H - band);
          ctx.strokeStyle = `rgba(214,190,146,${0.1 + Math.random() * 0.2})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + (Math.random() - 0.5) * 6, y + 4 + Math.random() * 8);
          ctx.stroke();
        }
        const t = new THREE.CanvasTexture(c);
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = 8;
        t.colorSpace = THREE.SRGBColorSpace;
        return t;
      });
    },

    /**
     * 绸面 (坐垫/锦缎): 缎纹底 + 45° 细斜纹 + 低对比团花纹 + 织金点。
     * 颜色画得偏亮偏中性 —— materials.ts 会用 color '#cfa98c' 乘上去。
     */
    makeSilk(): THREE.CanvasTexture {
      return this._cached('silk:color', () => {
        const W = 512;
        const H = 512;
        const { c, ctx } = this._canvas(W, H);
        ctx.fillStyle = '#e6d7bf';
        ctx.fillRect(0, 0, W, H);
        // 缎纹斜线: 45°, 间距 6px, 亮/暗交替 (斜线方向必须整除平铺周期)
        for (let d = -H; d < W + H; d += 6) {
          ctx.strokeStyle = ((d / 6) & 1) === 0 ? 'rgba(255,255,255,.16)' : 'rgba(176,148,110,.14)';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(d, 0);
          ctx.lineTo(d + H, H);
          ctx.stroke();
        }
        // 团花纹样: 环绕排布的如意云头 (低对比提花)
        const motif = (mx: number, my: number, r: number) => {
          this._wrap9(W, H, mx, my, r * 1.5, (x: number, y: number) => {
            ctx.strokeStyle = 'rgba(198,164,120,.28)';
            ctx.lineWidth = 2.4;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.stroke();
            // 四瓣卷云
            for (let k = 0; k < 4; k++) {
              const a = (k * Math.PI) / 2;
              ctx.beginPath();
              ctx.arc(x + Math.cos(a) * r * 0.62, y + Math.sin(a) * r * 0.62, r * 0.34, 0, Math.PI * 2);
              ctx.stroke();
            }
            ctx.beginPath();
            ctx.arc(x, y, r * 0.2, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(198,164,120,.3)';
            ctx.fill();
          });
        };
        for (let gy = 0; gy < 4; gy++) {
          for (let gx = 0; gx < 4; gx++) {
            motif((gx + 0.5) * (W / 4), (gy + 0.5) * (H / 4), 26);
          }
        }
        // 织金点
        for (let i = 0; i < 260; i++) {
          const x = Math.random() * W;
          const y = Math.random() * H;
          ctx.fillStyle = `rgba(212,176,110,${0.12 + Math.random() * 0.2})`;
          ctx.beginPath();
          ctx.arc(x, y, 0.7 + Math.random() * 1.3, 0, Math.PI * 2);
          ctx.fill();
        }
        this._grain(ctx, W, H, 8, 0.6);
        return this._colorTex(c);
      });
    },

    /** 绸面法线: 斜纹棱 + 提花浮雕, 强度克制 (绸子是柔光不是麻布) */
    makeSilkNormal(): THREE.CanvasTexture {
      return this._cached('silk:normal', () => {
        const W = 256;
        const H = 256;
        const { c, ctx } = this._canvas(W, H);
        ctx.fillStyle = '#808080';
        ctx.fillRect(0, 0, W, H);
        // 45° 斜纹 (与颜色图同一间距比例: 6/512 → 3/256)
        for (let d = -H; d < W + H; d += 3) {
          ctx.strokeStyle = ((d / 3) & 1) === 0 ? 'rgb(142,142,142)' : 'rgb(118,118,118)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(d, 0);
          ctx.lineTo(d + H, H);
          ctx.stroke();
        }
        // 提花: 团花凸起 (与颜色图同 4×4 网格)
        for (let gy = 0; gy < 4; gy++) {
          for (let gx = 0; gx < 4; gx++) {
            const mx = (gx + 0.5) * (W / 4);
            const my = (gy + 0.5) * (H / 4);
            const r = 13;
            this._wrap9(W, H, mx, my, r * 1.5, (x: number, y: number) => {
              ctx.strokeStyle = 'rgb(154,154,154)';
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              ctx.arc(x, y, r, 0, Math.PI * 2);
              ctx.stroke();
              for (let k = 0; k < 4; k++) {
                const a = (k * Math.PI) / 2;
                ctx.beginPath();
                ctx.arc(x + Math.cos(a) * r * 0.62, y + Math.sin(a) * r * 0.62, r * 0.34, 0, Math.PI * 2);
                ctx.stroke();
              }
            });
          }
        }
        return this._normalFromCanvas(c, 1.0);
      });
    },

    /**
     * 竹材: 竖向纤维 + 竹节 (环形凸起 + 节间色差 + 节下的白粉)。
     * UV 约定: v 沿竹竿长度方向 (竖向纤维), u 绕圆周 —— 与 materials.ts
     * repeat (3,3) 的用法一致 (竹帘/竹筐都是细长件, 平铺密度够)。
     */
    makeBamboo(): THREE.CanvasTexture {
      return this._cached('bamboo:color', () => {
        const W = 256;
        const H = 512;
        const { c, ctx } = this._canvas(W, H);
        // 底色: 竹青偏黄
        ctx.fillStyle = '#c8b678';
        ctx.fillRect(0, 0, W, H);
        // 节间: 每段色差 (竹节把竿分成若干段)
        const segs = 4;
        for (let s = 0; s < segs; s++) {
          const y0 = (s / segs) * H;
          const shade = 0.9 + Math.random() * 0.2;
          ctx.fillStyle = `rgba(${Math.round(196 * shade)},${Math.round(178 * shade)},${Math.round(112 * shade)},.55)`;
          ctx.fillRect(0, y0, W, H / segs);
        }
        // 竖向纤维: 大量细竖线
        for (let i = 0; i < 520; i++) {
          const x = Math.random() * W;
          const w = 0.6 + Math.random() * 1.8;
          ctx.strokeStyle =
            Math.random() < 0.6
              ? `rgba(126,104,52,${0.06 + Math.random() * 0.12})`
              : `rgba(240,226,176,${0.05 + Math.random() * 0.1})`;
          ctx.lineWidth = w;
          ctx.beginPath();
          for (let y = 0; y <= H; y += 16) ctx.lineTo(x + Math.sin(y * 0.02 + i) * 0.8, y);
          ctx.stroke();
        }
        // 竹节: 横向环带 (暗环 + 上缘高光 + 下缘积灰白)
        for (let s = 0; s < segs; s++) {
          const y = (s / segs) * H;
          for (const yy of [y, y - H]) {
            if (yy < -20 || yy > H + 20) continue;
            ctx.fillStyle = 'rgba(88,68,30,.5)';
            ctx.fillRect(0, yy - 3, W, 6);
            ctx.fillStyle = 'rgba(250,238,196,.34)';
            ctx.fillRect(0, yy - 5, W, 2);
            ctx.fillStyle = 'rgba(232,224,200,.24)';
            ctx.fillRect(0, yy + 3, W, 3);
          }
        }
        // 竹青斑 (表皮的花斑)
        for (let i = 0; i < 40; i++) {
          const x = Math.random() * W;
          const y = Math.random() * H;
          const r = 2 + Math.random() * 9;
          ctx.fillStyle = `rgba(110,96,44,${0.06 + Math.random() * 0.1})`;
          ctx.beginPath();
          ctx.ellipse(x, y, r, r * 2.2, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        this._grain(ctx, W, H, 9);
        return this._colorTex(c);
      });
    },

    /** 竹材法线: 竹节是明显的环状凸起, 纤维是竖向细棱 */
    makeBambooNormal(): THREE.CanvasTexture {
      return this._cached('bamboo:normal', () => {
        const W = 128;
        const H = 256;
        const { c, ctx } = this._canvas(W, H);
        ctx.fillStyle = '#808080';
        ctx.fillRect(0, 0, W, H);
        // 竖向纤维棱
        for (let i = 0; i < 260; i++) {
          const x = Math.random() * W;
          ctx.strokeStyle = Math.random() < 0.5 ? 'rgba(138,138,138,.55)' : 'rgba(118,118,118,.55)';
          ctx.lineWidth = 0.6 + Math.random() * 1.2;
          ctx.beginPath();
          for (let y = 0; y <= H; y += 16) ctx.lineTo(x + Math.sin(y * 0.02 + i) * 0.6, y);
          ctx.stroke();
        }
        // 竹节环
        const segs = 4;
        for (let s = 0; s < segs; s++) {
          const y = (s / segs) * H;
          for (const yy of [y, y - H]) {
            if (yy < -10 || yy > H + 10) continue;
            ctx.fillStyle = 'rgb(188,188,188)';
            ctx.fillRect(0, yy - 2.5, W, 5);
            ctx.fillStyle = 'rgb(96,96,96)';
            ctx.fillRect(0, yy - 4, W, 1.5);
            ctx.fillRect(0, yy + 2.5, W, 1.5);
          }
        }
        return this._normalFromCanvas(c, 1.25);
      });
    },
  };
}

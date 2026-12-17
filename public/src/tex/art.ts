// ============================================================
// tex/art.ts — Tex 材质域: art
// ------------------------------------------------------------
// 由 tex.ts 门面合并为统一的 Tex 对象; 方法内部通过 this 互相调用,
// 合并后 this 指向完整 Tex (与拆分前的单对象语义一致)。
// ============================================================
import * as THREE from 'three';

/** art 域方法集合 (返回片段, 由 tex.ts 的 Object.assign 合并) */
export function texArt(): any {
  return {
    // 墙面灰泥: 暖褐 + 斑驳 + 自上而下微暗 (repeat 横向)
    makePlaster() {
      const W = 512,
        H = 512,
        c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      // 纯色底 (不用竖向渐变: repeat 平铺时渐变会在接缝处形成上下颜色突变带)
      ctx.fillStyle = '#8a6c47';
      ctx.fillRect(0, 0, W, H);
      // 斑驳色块: 跨边绘制 (blob 越过画布边缘时在另一侧补画), 保证 repeat 平铺无缝;
      // 大而淡, 避免远看变成一格一格的"方块墙"
      const blob = (x: number, y: number, r: number, dark: boolean, a: number) => {
        for (const dx of [-W, 0, W]) {
          for (const dy of [-H, 0, H]) {
            const rg = ctx.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, r);
            rg.addColorStop(0, dark ? `rgba(70,50,28,${a})` : `rgba(210,180,130,${a})`);
            rg.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = rg;
            ctx.beginPath();
            ctx.arc(x + dx, y + dy, r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      };
      for (let i = 0; i < 26; i++) {
        blob(
          Math.random() * W,
          Math.random() * H,
          40 + Math.random() * 80,
          Math.random() < 0.55,
          0.04 + Math.random() * 0.04
        );
      }
      this._grain(ctx, W, H, 14);
      const tex = new THREE.CanvasTexture(c);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = 8;
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    },

    // 窗纸: 暖黄透光纸 + 纤维 (配 emissiveMap 造成"灯从窗内透出")
    makePaper() {
      const W = 256,
        H = 256,
        c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#ffdca2');
      g.addColorStop(0.5, '#ffce8a');
      g.addColorStop(1, '#f7bd76');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      // 纸纤维
      for (let i = 0; i < 500; i++) {
        const x = Math.random() * W,
          y = Math.random() * H;
        ctx.strokeStyle = Math.random() < 0.5 ? 'rgba(255,240,200,0.25)' : 'rgba(200,140,70,0.15)';
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + (Math.random() - 0.5) * 10, y + (Math.random() - 0.5) * 4);
        ctx.stroke();
      }
      this._grain(ctx, W, H, 10);
      const tex = new THREE.CanvasTexture(c);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = 8;
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    },

    // 立轴书法: 锦缎天杆地轴 + 洒金笺 + 竖排行楷 + 引首/落款朱印
    makeScroll() {
      const W = 256,
        H = 1024,
        c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      // 锦缎上下端
      const brocade = (y0: number, h: number) => {
        const g = ctx.createLinearGradient(0, y0, W, y0 + h);
        g.addColorStop(0, '#31437a');
        g.addColorStop(0.5, '#24335f');
        g.addColorStop(1, '#1d2a4e');
        ctx.fillStyle = g;
        ctx.fillRect(0, y0, W, h);
        ctx.strokeStyle = 'rgba(190,160,110,0.35)';
        ctx.lineWidth = 2;
        for (let y = y0 + 12; y < y0 + h - 6; y += 22) {
          for (let x = (y / 22) % 2 ? 12 : 30; x < W; x += 36) {
            ctx.beginPath();
            ctx.moveTo(x, y - 8);
            ctx.lineTo(x + 9, y);
            ctx.lineTo(x, y + 8);
            ctx.lineTo(x - 9, y);
            ctx.closePath();
            ctx.stroke();
          }
        }
      };
      brocade(0, 120);
      brocade(H - 150, 150);
      // 笺纸
      const pg = ctx.createLinearGradient(0, 120, 0, H - 150);
      pg.addColorStop(0, '#efe2c2');
      pg.addColorStop(1, '#e2d0a8');
      ctx.fillStyle = pg;
      ctx.fillRect(0, 120, W, H - 270);
      // 洒金
      for (let i = 0; i < 160; i++) {
        const x = Math.random() * W,
          y = 120 + Math.random() * (H - 270);
        ctx.fillStyle = `rgba(200,160,80,${0.08 + Math.random() * 0.16})`;
        ctx.beginPath();
        ctx.arc(x, y, 0.8 + Math.random() * 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
      // 竖排诗文 (右起)
      const cols = ['寒夜客来茶当酒', '竹炉汤沸火初红', '寻常一样窗前月', '才有梅花便不同'];
      ctx.fillStyle = '#2c2418';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      cols.forEach((col, ci) => {
        const x = W - 44 - ci * 56;
        for (let li = 0; li < col.length; li++) {
          ctx.font = `${li === 0 ? 'bold ' : ''}40px "KaiTi","STKaiti",serif`;
          ctx.fillText(col[li], x, 190 + li * 62);
        }
      });
      // 引首印 + 落款印
      const seal = (x: number, y: number, chars: string[]) => {
        ctx.fillStyle = '#a33327';
        ctx.fillRect(x - 22, y - 22, 44, 44);
        ctx.fillStyle = '#e8d5ae';
        ctx.font = 'bold 17px "KaiTi",serif';
        chars.forEach((ch, i) => {
          ctx.fillText(ch, x - 10 + (i % 2) * 20, y - 10 + Math.floor(i / 2) * 20);
        });
      };
      seal(38, 210, ['雀', '局', '雅', '集']);
      seal(38, H - 260, ['茶', '香']);
      const tex = new THREE.CanvasTexture(c);
      tex.anisotropy = 8;
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    },

    // 横卷水墨山水: 远山层叠 + 江面留白 + 孤舟 + 题款
    makeInkPainting() {
      const W = 1024,
        H = 448,
        c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      // 绢底
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#e9ddbe');
      g.addColorStop(1, '#dccfa9');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      // 远山 (四层, 越远越淡, 最高层进画面上部的"天空"区)
      const mountain = (baseY: number, amp: number, alpha: number, seed: number) => {
        ctx.beginPath();
        ctx.moveTo(0, baseY);
        for (let x = 0; x <= W; x += 16) {
          const y =
            baseY -
            Math.abs(Math.sin(x * 0.004 + seed) * amp) -
            Math.abs(Math.sin(x * 0.011 + seed * 2.3) * amp * 0.4) -
            Math.sin(x * 0.05 + seed) * 3;
          ctx.lineTo(x, y);
        }
        ctx.lineTo(W, H);
        ctx.lineTo(0, H);
        ctx.closePath();
        ctx.fillStyle = `rgba(72,66,58,${alpha})`;
        ctx.fill();
      };
      mountain(H * 0.42, 90, 0.1, 0.4);
      mountain(H * 0.58, 140, 0.16, 1.2);
      mountain(H * 0.7, 105, 0.26, 3.8);
      mountain(H * 0.8, 70, 0.4, 6.1);
      // 山脚雾带 (横向柔白, 层次感)
      for (const [my, mh] of [
        [H * 0.6, 26],
        [H * 0.74, 20],
      ]) {
        const mist = ctx.createLinearGradient(0, my - mh / 2, 0, my + mh / 2);
        mist.addColorStop(0, 'rgba(233,221,190,0)');
        mist.addColorStop(0.5, 'rgba(233,221,190,0.5)');
        mist.addColorStop(1, 'rgba(233,221,190,0)');
        ctx.fillStyle = mist;
        ctx.fillRect(0, my - mh / 2, W, mh);
      }
      // 红日 + 飞鸟 (左上留白处, 避开右侧题款)
      ctx.beginPath();
      ctx.arc(W * 0.3, H * 0.24, 26, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(170,60,40,0.55)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(58,50,40,0.75)';
      ctx.lineWidth = 2.2;
      for (const [bx, by, s] of [
        [W * 0.42, H * 0.2, 1],
        [W * 0.47, H * 0.24, 0.8],
        [W * 0.52, H * 0.18, 0.65],
      ]) {
        ctx.beginPath();
        ctx.moveTo(bx - 12 * s, by);
        ctx.quadraticCurveTo(bx - 5 * s, by - 7 * s, bx, by);
        ctx.quadraticCurveTo(bx + 5 * s, by - 7 * s, bx + 12 * s, by);
        ctx.stroke();
      }
      // 江面 (渐变过渡, 不用硬边矩形)
      const wr = ctx.createLinearGradient(0, H * 0.8, 0, H);
      wr.addColorStop(0, 'rgba(210,200,170,0)');
      wr.addColorStop(0.4, 'rgba(210,200,170,0.55)');
      wr.addColorStop(1, 'rgba(205,195,165,0.5)');
      ctx.fillStyle = wr;
      ctx.fillRect(0, H * 0.8, W, H * 0.2);
      // 水纹
      ctx.strokeStyle = 'rgba(90,84,70,0.3)';
      ctx.lineWidth = 1.6;
      for (let i = 0; i < 14; i++) {
        const y = H * 0.85 + Math.random() * H * 0.13;
        const x = Math.random() * W * 0.8;
        const len = 40 + Math.random() * 130;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + len / 2, y - 3, x + len, y);
        ctx.stroke();
      }
      // 孤舟 + 撑篙人
      const bx = W * 0.68,
        by = H * 0.9;
      ctx.fillStyle = 'rgba(40,34,26,0.85)';
      ctx.beginPath();
      ctx.moveTo(bx - 46, by);
      ctx.quadraticCurveTo(bx, by + 14, bx + 46, by);
      ctx.quadraticCurveTo(bx, by + 4, bx - 46, by);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(bx + 8, by - 12, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(bx + 4, by - 8, 7, 9);
      ctx.strokeStyle = 'rgba(40,34,26,0.8)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(bx + 14, by - 18);
      ctx.lineTo(bx + 26, by + 4);
      ctx.stroke();
      // 题款 + 印
      ctx.fillStyle = 'rgba(52,44,32,0.85)';
      ctx.font = '26px "KaiTi","STKaiti",serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const poem = '雀局雅集 · 竹里馆';
      for (let i = 0; i < poem.length; i++) ctx.fillText(poem[i], W - 40, 46 + i * 30);
      ctx.fillStyle = '#a33327';
      ctx.fillRect(W - 56, 46 + poem.length * 30, 32, 32);
      ctx.fillStyle = '#e8d5ae';
      ctx.font = 'bold 12px "KaiTi",serif';
      ctx.fillText('雀', W - 48, 46 + poem.length * 30 + 10);
      ctx.fillText('局', W - 48, 46 + poem.length * 30 + 25);
      // 绢纹
      this._grain(ctx, W, H, 10, 0.5);
      const tex = new THREE.CanvasTexture(c);
      tex.anisotropy = 8;
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    },

    // 屏风裱面 (variant 0-3): 洒金纸底 + 不同的写意小品
    makeScreenPanel(variant: number) {
      const W = 512,
        H = 768,
        c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#e3c88e');
      g.addColorStop(1, '#d3b476');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      for (let i = 0; i < 220; i++) {
        const x = Math.random() * W,
          y = Math.random() * H;
        ctx.fillStyle = `rgba(190,140,60,${0.1 + Math.random() * 0.2})`;
        ctx.beginPath();
        ctx.arc(x, y, 0.8 + Math.random() * 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = 'rgba(58,44,26,0.9)';
      ctx.fillStyle = 'rgba(58,44,26,0.9)';
      if (variant % 4 === 0) {
        // 墨竹
        ctx.lineWidth = 7;
        ctx.beginPath();
        ctx.moveTo(W * 0.3, H);
        ctx.quadraticCurveTo(W * 0.24, H * 0.55, W * 0.34, H * 0.12);
        ctx.stroke();
        for (let i = 0; i < 6; i++) {
          const y = H * (0.85 - i * 0.13);
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(W * 0.3, y);
          ctx.lineTo(W * 0.3 + (i % 2 ? 70 : -70), y - 34);
          ctx.stroke();
          for (let l = 0; l < 4; l++) {
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(W * 0.3 + (i % 2 ? 70 : -70) * (0.4 + l * 0.2), y - 34 * (0.4 + l * 0.2));
            ctx.lineTo(W * 0.3 + (i % 2 ? 110 : -110), y - 34 * (0.4 + l * 0.2) - 12);
            ctx.stroke();
          }
        }
      } else if (variant % 4 === 1) {
        // 远山小景
        ctx.beginPath();
        ctx.moveTo(W * 0.1, H * 0.62);
        for (let x = 0; x <= W * 0.8; x += 12) {
          ctx.lineTo(W * 0.1 + x, H * 0.62 - Math.abs(Math.sin(x * 0.008 + 1) * 120) - Math.sin(x * 0.03) * 8);
        }
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(W * 0.68, H * 0.26, 34, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(160,60,40,0.5)';
        ctx.fill();
        ctx.fillStyle = 'rgba(58,44,26,0.75)';
        ctx.font = '30px "KaiTi","STKaiti",serif';
        ctx.fillText('山', W * 0.2, H * 0.2);
      } else if (variant % 4 === 2) {
        // 梅枝
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(W * 0.15, H * 0.9);
        ctx.quadraticCurveTo(W * 0.5, H * 0.6, W * 0.82, H * 0.18);
        ctx.stroke();
        ctx.lineWidth = 3;
        for (let i = 1; i <= 5; i++) {
          const t = i / 6;
          const bx = W * 0.15 + W * 0.67 * t,
            by = H * 0.9 - H * 0.72 * t - Math.sin(t * Math.PI) * 40;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + 40, by - 46);
          ctx.stroke();
          for (let f = 0; f < 4; f++) {
            ctx.beginPath();
            ctx.arc(bx + 40 + (f - 1.5) * 16, by - 46 - 12, 6, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(170,50,40,0.8)';
            ctx.fill();
            ctx.fillStyle = 'rgba(58,44,26,0.9)';
          }
        }
      } else {
        // 芦雁
        ctx.lineWidth = 2.4;
        for (let i = 0; i < 9; i++) {
          const x = W * 0.08 + i * 52;
          ctx.beginPath();
          ctx.moveTo(x, H * 0.8);
          ctx.quadraticCurveTo(x + 10, H * 0.62, x + 4, H * 0.5);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.ellipse(W * 0.62, H * 0.46, 60, 22, -0.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(W * 0.62 + 50, H * 0.46 - 16);
        ctx.lineTo(W * 0.62 + 96, H * 0.46 - 30);
        ctx.lineTo(W * 0.62 + 52, H * 0.46 - 4);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.arc(W * 0.62 + 96, H * 0.46 - 32, 8, 0, Math.PI * 2);
        ctx.fill();
      }
      const tex = new THREE.CanvasTexture(c);
      tex.anisotropy = 8;
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    },

    // 红灯笼皮面: 竖向灯笼骨架 + 径向亮心 (同时用作 map 与 emissiveMap)
    makeLantern() {
      const W = 256,
        H = 256,
        c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      const g = ctx.createRadialGradient(W * 0.5, H * 0.42, 8, W * 0.5, H * 0.5, W * 0.62);
      g.addColorStop(0, '#ff9d4a');
      g.addColorStop(0.45, '#e8502a');
      g.addColorStop(1, '#9c2414');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      // 竖向骨架
      for (let i = 0; i <= 10; i++) {
        const x = (i / 10) * W;
        ctx.strokeStyle = 'rgba(80,10,4,0.4)';
        ctx.lineWidth = i % 5 === 0 ? 3 : 1.6;
        ctx.beginPath();
        ctx.moveTo(x, H * 0.08);
        ctx.quadraticCurveTo(x + (x < W / 2 ? 6 : -6), H * 0.5, x, H * 0.92);
        ctx.stroke();
      }
      // 上下深色收口带
      ctx.fillStyle = '#3a1e10';
      ctx.fillRect(0, 0, W, H * 0.075);
      ctx.fillRect(0, H * 0.925, W, H * 0.075);
      // 高光
      const hl = ctx.createRadialGradient(W * 0.36, H * 0.32, 4, W * 0.36, H * 0.32, W * 0.3);
      hl.addColorStop(0, 'rgba(255,230,180,0.5)');
      hl.addColorStop(1, 'rgba(255,230,180,0)');
      ctx.fillStyle = hl;
      ctx.fillRect(0, 0, W, H);
      const tex = new THREE.CanvasTexture(c);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = 8;
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    },

    // 背景天幕 (等距柱状投影): 暖褐渐变 + 地平线微光 + 暗角, 兜住房间几何之外的视野
    makeBackground() {
      const W = 1024,
        H = 512,
        c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#241a10'); // 顶部(顶棚)深褐
      g.addColorStop(0.52, '#4a3a26'); // 中部(墙面)暖棕
      g.addColorStop(0.62, '#57452c'); // 地平线微亮
      g.addColorStop(1, '#2c2115'); // 底部(地面)暖影
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      // 地平线暖光带
      const hz = ctx.createLinearGradient(0, H * 0.5, 0, H * 0.68);
      hz.addColorStop(0, 'rgba(255,190,110,0)');
      hz.addColorStop(0.5, 'rgba(255,180,100,0.10)');
      hz.addColorStop(1, 'rgba(255,190,110,0)');
      ctx.fillStyle = hz;
      ctx.fillRect(0, H * 0.5, W, H * 0.18);
      // 暗角
      const v = ctx.createRadialGradient(W / 2, H * 0.55, H * 0.2, W / 2, H * 0.55, W * 0.62);
      v.addColorStop(0, 'rgba(0,0,0,0)');
      v.addColorStop(1, 'rgba(10,6,2,0.5)');
      ctx.fillStyle = v;
      ctx.fillRect(0, 0, W, H);
      this._grain(ctx, W, H, 8, 0.5);
      const tex = new THREE.CanvasTexture(c);
      tex.mapping = THREE.EquirectangularReflectionMapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    },

    // ------------------------------------------------------------------
    // 墙面: 灰泥 (法线 / 粗糙度) + 井口天花
    // ------------------------------------------------------------------
    /**
     * 灰泥高度图: 与 makePlaster 同一套「跨边补画的斑驳 blob」思路,
     * 但只写灰度 —— 大 blob 做墙面起伏, 细 blob 做抹刀留下的凹凸,
     * 最后叠一层砂粒噪声。全程环绕绘制, 平铺无缝。
     */
    makePlasterNormal(): THREE.CanvasTexture {
      return this._cached('plaster:normal', () => {
        const W = 512;
        const H = 512;
        const { c, ctx } = this._canvas(W, H);
        ctx.fillStyle = '#808080';
        ctx.fillRect(0, 0, W, H);
        // 大起伏 (抹灰的厚薄不均)
        for (let i = 0; i < 24; i++) {
          const x = Math.random() * W;
          const y = Math.random() * H;
          const r = 46 + Math.random() * 96;
          const v = Math.random() < 0.5 ? 118 : 142;
          this._wrap9(W, H, x, y, r, (cx: number, cy: number) => {
            const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
            g.addColorStop(0, `rgba(${v},${v},${v},.55)`);
            g.addColorStop(1, 'rgba(128,128,128,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fill();
          });
        }
        // 抹刀痕: 短促的弧线 (有方向感, 不是纯噪)
        for (let i = 0; i < 260; i++) {
          const x = Math.random() * W;
          const y = Math.random() * H;
          const len = 8 + Math.random() * 26;
          const ang = (Math.random() - 0.5) * 0.7;
          const v = Math.random() < 0.5 ? 150 : 110;
          ctx.strokeStyle = `rgba(${v},${v},${v},${0.1 + Math.random() * 0.14})`;
          ctx.lineWidth = 0.9 + Math.random() * 1.8;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.quadraticCurveTo(
            x + Math.cos(ang) * len * 0.5,
            y + Math.sin(ang) * len * 0.5 - 2,
            x + Math.cos(ang) * len,
            y + Math.sin(ang) * len
          );
          ctx.stroke();
        }
        // 砂粒
        this._speckle(ctx, W, H, 26);
        return this._normalFromCanvas(c, 0.85);
      });
    },

    /**
     * 灰泥粗糙度: 整体接近全哑 (亮), 只有被手/衣料蹭过的地方略亮一点。
     * 注意 MeshStandardMaterial 的 roughness 是乘在 roughnessMap 上的, 所以
     * 这里画中灰偏亮, 让 materials.ts 的 roughness 0.95 有发挥余地。
     */
    makePlasterRough(): THREE.CanvasTexture {
      return this._cached('plaster:rough', () => {
        const W = 512;
        const H = 512;
        const { c, ctx } = this._canvas(W, H);
        ctx.fillStyle = '#e8e8e8';
        ctx.fillRect(0, 0, W, H);
        // 磨损/泛碱: 局部更亮 (更粗糙)
        for (let i = 0; i < 20; i++) {
          const x = Math.random() * W;
          const y = Math.random() * H;
          const r = 40 + Math.random() * 110;
          this._wrap9(W, H, x, y, r, (cx: number, cy: number) => {
            const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
            g.addColorStop(0, 'rgba(255,255,255,.3)');
            g.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fill();
          });
        }
        // 局部被摸亮 (更光滑 = 更暗)
        for (let i = 0; i < 10; i++) {
          const x = Math.random() * W;
          const y = Math.random() * H;
          const r = 30 + Math.random() * 70;
          this._wrap9(W, H, x, y, r, (cx: number, cy: number) => {
            const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
            g.addColorStop(0, 'rgba(186,186,186,.22)');
            g.addColorStop(1, 'rgba(186,186,186,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fill();
          });
        }
        this._speckle(ctx, W, H, 30);
        return this._grayTex(c);
      });
    },

    /**
     * 井口天花 (coffer): 5×5 方格, 每格一圈边框 + 中心浅浮雕团花。
     * 格数是整数 → 平铺后格子尺寸恒定, 不会出现半格。
     */
    makeCeilingPanel(): THREE.CanvasTexture {
      return this._cached('ceiling:color', () => {
        const W = 512;
        const H = 512;
        const { c, ctx } = this._canvas(W, H);
        const N = 5;
        const cell = W / N;
        // 底板: 深木色 (materials.ts 再乘 color '#8a6a48')
        ctx.fillStyle = '#9a7a52';
        ctx.fillRect(0, 0, W, H);
        // 逐格木纹 (每格纹理方向略有差异, 避免整片天花像贴纸)
        for (let gy = 0; gy < N; gy++) {
          for (let gx = 0; gx < N; gx++) {
            const ox = gx * cell;
            const oy = gy * cell;
            const shade = 0.88 + Math.random() * 0.24;
            ctx.fillStyle = `rgba(${Math.round(150 * shade)},${Math.round(118 * shade)},${Math.round(78 * shade)},.5)`;
            ctx.fillRect(ox, oy, cell, cell);
            for (let i = 0; i < 14; i++) {
              const y = oy + Math.random() * cell;
              ctx.strokeStyle =
                Math.random() < 0.7
                  ? `rgba(58,38,18,${0.05 + Math.random() * 0.08})`
                  : `rgba(206,170,120,${0.04 + Math.random() * 0.06})`;
              ctx.lineWidth = 0.6 + Math.random() * 1.6;
              ctx.beginPath();
              for (let x = 0; x <= cell; x += 8) {
                ctx.lineTo(ox + x, y + Math.sin(x * 0.07 + i) * 1.6);
              }
              ctx.stroke();
            }
          }
        }
        // 格与格之间的枨条 (凸起的十字网格): 暗槽 + 双侧高光
        for (let i = 0; i <= N; i++) {
          const p = i * cell;
          const half = 5;
          // 竖向枨条
          ctx.fillStyle = 'rgba(28,16,6,.5)';
          ctx.fillRect(p - half, 0, half * 2, H);
          ctx.fillStyle = 'rgba(224,190,142,.16)';
          ctx.fillRect(p - half - 2, 0, 2, H);
          ctx.fillRect(p + half, 0, 2, H);
          // 横向枨条
          ctx.fillStyle = 'rgba(28,16,6,.5)';
          ctx.fillRect(0, p - half, W, half * 2);
          ctx.fillStyle = 'rgba(224,190,142,.16)';
          ctx.fillRect(0, p - half - 2, W, 2);
          ctx.fillRect(0, p + half, W, 2);
        }
        // 每格中心: 浅浮雕团花 (八瓣 + 圆心)
        for (let gy = 0; gy < N; gy++) {
          for (let gx = 0; gx < N; gx++) {
            const cx = (gx + 0.5) * cell;
            const cy = (gy + 0.5) * cell;
            const r = cell * 0.2;
            for (let k = 0; k < 8; k++) {
              const a = (k * Math.PI) / 4;
              ctx.beginPath();
              ctx.ellipse(
                cx + Math.cos(a) * r * 0.62,
                cy + Math.sin(a) * r * 0.62,
                r * 0.42,
                r * 0.24,
                a,
                0,
                Math.PI * 2
              );
              ctx.fillStyle = 'rgba(196,158,110,.3)';
              ctx.fill();
              ctx.strokeStyle = 'rgba(48,28,10,.28)';
              ctx.lineWidth = 1;
              ctx.stroke();
            }
            ctx.beginPath();
            ctx.arc(cx, cy, r * 0.3, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(176,134,88,.45)';
            ctx.fill();
            ctx.strokeStyle = 'rgba(40,24,8,.32)';
            ctx.lineWidth = 1.2;
            ctx.stroke();
          }
        }
        this._grain(ctx, W, H, 10, 0.7);
        return this._colorTex(c);
      });
    },

    /** 井口天花法线: 枨条凸起 + 团花浮雕 + 板面木纹微起伏 */
    makeCeilingPanelNormal(): THREE.CanvasTexture {
      return this._cached('ceiling:normal', () => {
        const W = 256;
        const H = 256;
        const { c, ctx } = this._canvas(W, H);
        const N = 5;
        const cell = W / N;
        ctx.fillStyle = 'rgb(128,128,128)';
        ctx.fillRect(0, 0, W, H);
        // 枨条: 凸起的十字 (枨条高于板面)
        for (let i = 0; i <= N; i++) {
          const p = i * cell;
          const half = 2.5;
          ctx.fillStyle = 'rgb(176,176,176)';
          ctx.fillRect(p - half, 0, half * 2, H);
          ctx.fillRect(0, p - half, W, half * 2);
          // 枨条两侧的凹槽
          ctx.fillStyle = 'rgb(104,104,104)';
          ctx.fillRect(p - half - 1, 0, 1, H);
          ctx.fillRect(p + half, 0, 1, H);
          ctx.fillRect(0, p - half - 1, W, 1);
          ctx.fillRect(0, p + half, W, 1);
        }
        // 团花浮雕
        for (let gy = 0; gy < N; gy++) {
          for (let gx = 0; gx < N; gx++) {
            const cx = (gx + 0.5) * cell;
            const cy = (gy + 0.5) * cell;
            const r = cell * 0.2;
            for (let k = 0; k < 8; k++) {
              const a = (k * Math.PI) / 4;
              ctx.beginPath();
              ctx.ellipse(
                cx + Math.cos(a) * r * 0.62,
                cy + Math.sin(a) * r * 0.62,
                r * 0.42,
                r * 0.24,
                a,
                0,
                Math.PI * 2
              );
              ctx.fillStyle = 'rgb(150,150,150)';
              ctx.fill();
            }
            ctx.beginPath();
            ctx.arc(cx, cy, r * 0.3, 0, Math.PI * 2);
            ctx.fillStyle = 'rgb(158,158,158)';
            ctx.fill();
          }
        }
        // 板面木纹微起伏
        for (let i = 0; i < 90; i++) {
          const y = Math.random() * H;
          ctx.strokeStyle = Math.random() < 0.5 ? 'rgba(136,136,136,.35)' : 'rgba(120,120,120,.35)';
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          for (let x = 0; x <= W; x += 8) ctx.lineTo(x, y + Math.sin(x * 0.06 + i) * 1.2);
          ctx.stroke();
        }
        return this._normalFromCanvas(c, 1.1);
      });
    },
  };
}

// ============================================================
// tex/misc.ts — Tex 材质域: misc
// ------------------------------------------------------------
// 由 tex.ts 门面合并为统一的 Tex 对象; 方法内部通过 this 互相调用,
// 合并后 this 指向完整 Tex (与拆分前的单对象语义一致)。
// ============================================================
import * as THREE from 'three';

/** misc 域方法集合 (返回片段, 由 tex.ts 的 Object.assign 合并) */
export function texMisc(): any {
  return {
    // 泛光贴片 (加色混合 sprite 用): 中心亮四周透明
    makeGlow() {
      const S = 256,
        c = document.createElement('canvas');
      c.width = c.height = S;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      const g = ctx.createRadialGradient(S / 2, S / 2, 2, S / 2, S / 2, S / 2);
      g.addColorStop(0, 'rgba(255,255,255,0.85)');
      g.addColorStop(0.25, 'rgba(255,255,255,0.38)');
      g.addColorStop(0.6, 'rgba(255,255,255,0.1)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, S, S);
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    },

    // 假接触阴影 (径向黑渐变): 项目不开 shadowMap, 用它把桌/椅/道具"压"在地上
    makeShadowBlob() {
      const S = 256,
        c = document.createElement('canvas');
      c.width = c.height = S;
      const ctx: any = c.getContext('2d', { willReadFrequently: true });
      const g = ctx.createRadialGradient(S / 2, S / 2, S * 0.06, S / 2, S / 2, S * 0.5);
      g.addColorStop(0, 'rgba(8,4,2,0.78)');
      g.addColorStop(0.45, 'rgba(8,4,2,0.42)');
      g.addColorStop(0.8, 'rgba(8,4,2,0.12)');
      g.addColorStop(1, 'rgba(8,4,2,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, S, S);
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    },

    // ------------------------------------------------------------------
    // 灯 / 植物 (alpha 图)
    // ------------------------------------------------------------------
    /**
     * 体积光柱: 竖向渐变 (上浓下淡) + 横向柔边, 叠 AdditiveBlending 用。
     * 画布留 alpha 通道 —— 光柱两端要完全透明, 否则会看到硬边矩形。
     */
    makeLightShaft(): THREE.CanvasTexture {
      return this._cached('lightShaft', () => {
        const W = 256;
        const H = 256;
        const { c, ctx } = this._canvas(W, H);
        ctx.clearRect(0, 0, W, H);
        // 底色: 暖白, 上浓下淡
        const g = ctx.createLinearGradient(0, 0, 0, H);
        g.addColorStop(0, 'rgba(255,232,190,0.55)');
        g.addColorStop(0.35, 'rgba(255,226,178,0.4)');
        g.addColorStop(0.75, 'rgba(255,218,164,0.16)');
        g.addColorStop(1, 'rgba(255,214,158,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
        // 横向柔边: 左右各压一条透明渐变 (destination-in 把边缘擦掉)
        ctx.globalCompositeOperation = 'destination-in';
        const hg = ctx.createLinearGradient(0, 0, W, 0);
        hg.addColorStop(0, 'rgba(0,0,0,0)');
        hg.addColorStop(0.16, 'rgba(0,0,0,0.75)');
        hg.addColorStop(0.5, 'rgba(0,0,0,1)');
        hg.addColorStop(0.84, 'rgba(0,0,0,0.75)');
        hg.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = hg;
        ctx.fillRect(0, 0, W, H);
        // 竖向的尘埃条纹 (让光柱有"空气感", 不是一块均匀的渐变板)
        ctx.globalCompositeOperation = 'destination-over';
        for (let i = 0; i < 26; i++) {
          const x = Math.random() * W;
          const w = 2 + Math.random() * 12;
          const vg = ctx.createLinearGradient(0, 0, 0, H);
          vg.addColorStop(0, `rgba(255,240,210,${0.05 + Math.random() * 0.07})`);
          vg.addColorStop(1, 'rgba(255,240,210,0)');
          ctx.fillStyle = vg;
          ctx.fillRect(x, 0, w, H);
        }
        ctx.globalCompositeOperation = 'source-over';
        const t = new THREE.CanvasTexture(c);
        t.wrapS = THREE.ClampToEdgeWrapping;
        t.wrapT = THREE.ClampToEdgeWrapping;
        t.anisotropy = 8;
        t.colorSpace = THREE.SRGBColorSpace;
        return t;
      });
    },

    /**
     * 叶团 (alpha 卡片): 透明底 + 一丛叶片剪影, 供 alphaTest=0.42 用。
     * 要点: 叶片要「连成一片」且四周留透明边 —— 单张卡片不能是散点,
     * 否则 instanced 铺开后会出现一张张孤立的树叶贴纸。
     */
    makeLeafCluster(): THREE.CanvasTexture {
      return this._cached('leafCluster', () => {
        const W = 512;
        const H = 512;
        const { c, ctx } = this._canvas(W, H);
        ctx.clearRect(0, 0, W, H);
        const cx = W / 2;
        const cy = H / 2;
        /** 一片叶子: 从中轴向外的一枚椭圆 + 主脉 */
        const leaf = (x: number, y: number, len: number, wid: number, ang: number, tone: number) => {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(ang);
          const g = ctx.createLinearGradient(0, -wid, 0, wid);
          g.addColorStop(0, `rgba(${Math.round(150 * tone)},${Math.round(190 * tone)},${Math.round(120 * tone)},1)`);
          g.addColorStop(0.5, `rgba(${Math.round(120 * tone)},${Math.round(164 * tone)},${Math.round(96 * tone)},1)`);
          g.addColorStop(1, `rgba(${Math.round(86 * tone)},${Math.round(126 * tone)},${Math.round(70 * tone)},1)`);
          ctx.fillStyle = g;
          ctx.beginPath();
          // 叶形: 两条二次曲线 + 尖头
          ctx.moveTo(0, 0);
          ctx.quadraticCurveTo(len * 0.45, -wid, len, 0);
          ctx.quadraticCurveTo(len * 0.45, wid, 0, 0);
          ctx.closePath();
          ctx.fill();
          // 主脉 (略亮)
          ctx.strokeStyle = `rgba(${Math.round(186 * tone)},${Math.round(214 * tone)},${Math.round(150 * tone)},.5)`;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(len * 0.06, 0);
          ctx.lineTo(len * 0.94, 0);
          ctx.stroke();
          ctx.restore();
        };
        // 从中心向外发散的多层叶片 (近处的叶大, 远处的叶小且暗)
        const layers = 3;
        for (let l = 0; l < layers; l++) {
          const n = 16 - l * 3;
          const rad = 40 + l * 62;
          const len = 96 - l * 20;
          const wid = 26 - l * 5;
          const tone = 1 - l * 0.16;
          for (let i = 0; i < n; i++) {
            const a = (i / n) * Math.PI * 2 + l * 0.42 + (Math.random() - 0.5) * 0.3;
            const px2 = cx + Math.cos(a) * rad * (0.6 + Math.random() * 0.5);
            const py2 = cy + Math.sin(a) * rad * (0.6 + Math.random() * 0.5);
            leaf(px2, py2, len * (0.7 + Math.random() * 0.6), wid * (0.8 + Math.random() * 0.5), a, tone);
          }
        }
        // 中心: 小枝 (把叶丛串起来, 避免"浮空的一堆叶子")
        ctx.strokeStyle = 'rgba(74,58,38,.85)';
        ctx.lineCap = 'round';
        for (let i = 0; i < 7; i++) {
          const a = (i / 7) * Math.PI * 2 + 0.3;
          ctx.lineWidth = 2.6 - i * 0.12;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.quadraticCurveTo(
            cx + Math.cos(a) * 46,
            cy + Math.sin(a) * 46,
            cx + Math.cos(a + 0.2) * 88,
            cy + Math.sin(a + 0.2) * 88
          );
          ctx.stroke();
        }
        const t = new THREE.CanvasTexture(c);
        t.wrapS = THREE.ClampToEdgeWrapping;
        t.wrapT = THREE.ClampToEdgeWrapping;
        t.anisotropy = 8;
        t.colorSpace = THREE.SRGBColorSpace;
        return t;
      });
    },
  };
}

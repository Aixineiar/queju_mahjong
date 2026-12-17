// ============================================================
// tex/ceramic.ts — Tex 材质域: ceramic
// ------------------------------------------------------------
// 由 tex.ts 门面合并为统一的 Tex 对象; 方法内部通过 this 互相调用,
// 合并后 this 指向完整 Tex (与拆分前的单对象语义一致)。
// ============================================================
import * as THREE from 'three';

/** ceramic 域方法集合 (返回片段, 由 tex.ts 的 Object.assign 合并) */
export function texCeramic(): any {
  return {
    // ------------------------------------------------------------------
    // 器物: 青瓷 / 白瓷 / 金属粗糙度 / 竹材
    // ------------------------------------------------------------------
    /**
     * 青瓷: 粉青釉底 + 开片冰裂纹 (两套不同尺度的裂纹网) + 釉色深浅游走。
     * 裂纹用「随机折线」绘制并环绕补画 —— 平铺时不会在接缝处断头。
     */
    makeCeladon(): THREE.CanvasTexture {
      return this._cached('celadon:color', () => {
        const W = 512;
        const H = 512;
        const { c, ctx } = this._canvas(W, H);
        // 釉底: 粉青偏灰绿, 有大范围的釉色游走 (不是纯色)
        ctx.fillStyle = '#c3d6c8';
        ctx.fillRect(0, 0, W, H);
        for (let i = 0; i < 16; i++) {
          const x = Math.random() * W;
          const y = Math.random() * H;
          const r = 60 + Math.random() * 150;
          this._wrap9(W, H, x, y, r, (cx: number, cy: number) => {
            const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
            g.addColorStop(0, Math.random() < 0.5 ? 'rgba(150,182,162,.22)' : 'rgba(214,228,214,.22)');
            g.addColorStop(1, 'rgba(195,214,200,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fill();
          });
        }
        /** 一条开片裂纹: 从 (x,y) 起, 沿随机方向折线延伸 */
        const crack = (x0: number, y0: number, len: number, w: number, a: number) => {
          const pts: Array<[number, number]> = [[x0, y0]];
          let x = x0;
          let y = y0;
          let ang = Math.random() * Math.PI * 2;
          const seg = 7 + Math.floor(Math.random() * 6);
          for (let i = 0; i < seg; i++) {
            ang += (Math.random() - 0.5) * 1.1;
            x += Math.cos(ang) * (len / seg);
            y += Math.sin(ang) * (len / seg);
            pts.push([x, y]);
          }
          for (let i = 0; i < pts.length - 1; i++) {
            const [ax, ay] = pts[i];
            const [bx, by] = pts[i + 1];
            this._wrap9(W, H, ax, ay, len, (ox: number, oy: number) => {
              const dx = bx - ax;
              const dy = by - ay;
              // 裂纹: 细深线 + 旁边一条极淡的高光 (釉面崩口的反光)
              ctx.strokeStyle = `rgba(74,96,86,${a})`;
              ctx.lineWidth = w;
              ctx.beginPath();
              ctx.moveTo(ox, oy);
              ctx.lineTo(ox + dx, oy + dy);
              ctx.stroke();
              ctx.strokeStyle = `rgba(238,246,238,${a * 0.45})`;
              ctx.lineWidth = w * 0.6;
              ctx.beginPath();
              ctx.moveTo(ox + 0.9, oy + 0.9);
              ctx.lineTo(ox + dx + 0.9, oy + dy + 0.9);
              ctx.stroke();
            });
          }
        };
        // 大块开片 (主裂纹, 稀疏而长)
        for (let i = 0; i < 26; i++) crack(Math.random() * W, Math.random() * H, 90 + Math.random() * 130, 1.5, 0.3);
        // 细碎开片 (次级裂纹, 密而短)
        for (let i = 0; i < 90; i++) crack(Math.random() * W, Math.random() * H, 22 + Math.random() * 46, 0.9, 0.16);
        // 釉面小气泡/针孔
        for (let i = 0; i < 300; i++) {
          const x = Math.random() * W;
          const y = Math.random() * H;
          const r = 0.6 + Math.random() * 1.5;
          ctx.fillStyle = Math.random() < 0.5 ? 'rgba(248,252,246,.28)' : 'rgba(112,136,122,.2)';
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
        this._grain(ctx, W, H, 5, 0.5);
        return this._colorTex(c);
      });
    },

    /** 青瓷法线: 开片是「釉层崩裂」的细沟, 强度要低 (釉面仍是光滑的) */
    makeCeladonNormal(): THREE.CanvasTexture {
      return this._cached('celadon:normal', () => {
        const W = 256;
        const H = 256;
        const { c, ctx } = this._canvas(W, H);
        ctx.fillStyle = '#808080';
        ctx.fillRect(0, 0, W, H);
        const crack = (x0: number, y0: number, len: number, w: number, v: number) => {
          const pts: Array<[number, number]> = [[x0, y0]];
          let x = x0;
          let y = y0;
          let ang = Math.random() * Math.PI * 2;
          const seg = 6 + Math.floor(Math.random() * 5);
          for (let i = 0; i < seg; i++) {
            ang += (Math.random() - 0.5) * 1.1;
            x += Math.cos(ang) * (len / seg);
            y += Math.sin(ang) * (len / seg);
            pts.push([x, y]);
          }
          ctx.strokeStyle = `rgb(${v},${v},${v})`;
          ctx.lineWidth = w;
          ctx.beginPath();
          for (let i = 0; i < pts.length; i++) {
            const [px2, py2] = pts[i];
            if (i === 0) ctx.moveTo(px2, py2);
            else ctx.lineTo(px2, py2);
          }
          ctx.stroke();
        };
        for (let i = 0; i < 26; i++) crack(Math.random() * W, Math.random() * H, 45 + Math.random() * 65, 1.3, 104);
        for (let i = 0; i < 90; i++) crack(Math.random() * W, Math.random() * H, 11 + Math.random() * 23, 0.8, 114);
        // 釉面微起伏
        this._speckle(ctx, W, H, 12);
        return this._normalFromCanvas(c, 0.9);
      });
    },

    /**
     * 白瓷: 象牙白 + 手作拉坯的细微起伏 + 针孔 + 极淡的釉下青花残影。
     * materials.ts 用 color '#f6f1e4' 乘上去, 所以底色画得偏白。
     */
    makePorcelain(): THREE.CanvasTexture {
      return this._cached('porcelain:color', () => {
        const W = 512;
        const H = 512;
        const { c, ctx } = this._canvas(W, H);
        ctx.fillStyle = '#f4efe2';
        ctx.fillRect(0, 0, W, H);
        // 拉坯纹: 一圈圈水平的极淡明暗 (车削/拉坯留下的环状起伏)
        for (let i = 0; i < 90; i++) {
          const y = Math.random() * H;
          ctx.strokeStyle = Math.random() < 0.5 ? 'rgba(255,255,255,.3)' : 'rgba(206,196,176,.22)';
          ctx.lineWidth = 0.8 + Math.random() * 2.4;
          ctx.beginPath();
          for (let x = 0; x <= W; x += 16) ctx.lineTo(x, y + Math.sin(x * 0.02 + i) * 1.1);
          ctx.stroke();
        }
        // 釉下青花残影: 极淡的缠枝 (只在局部, 不形成规律图案)
        ctx.strokeStyle = 'rgba(112,134,158,.1)';
        ctx.lineWidth = 2.6;
        for (let i = 0; i < 5; i++) {
          const x0 = Math.random() * W;
          const y0 = Math.random() * H;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.bezierCurveTo(x0 + 60, y0 - 40, x0 + 110, y0 + 50, x0 + 170, y0 + 10);
          ctx.stroke();
          for (let k = 0; k < 4; k++) {
            ctx.beginPath();
            ctx.arc(x0 + 30 + k * 40, y0 + Math.sin(k) * 24, 5, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
        // 针孔/缩釉点
        for (let i = 0; i < 200; i++) {
          const x = Math.random() * W;
          const y = Math.random() * H;
          ctx.fillStyle = Math.random() < 0.6 ? 'rgba(210,200,182,.5)' : 'rgba(255,255,255,.5)';
          ctx.beginPath();
          ctx.arc(x, y, 0.6 + Math.random() * 1.1, 0, Math.PI * 2);
          ctx.fill();
        }
        this._grain(ctx, W, H, 4, 0.5);
        return this._colorTex(c);
      });
    },
  };
}

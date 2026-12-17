// ============================================================
// tex/metal.ts — Tex 材质域: metal
// ------------------------------------------------------------
// 由 tex.ts 门面合并为统一的 Tex 对象; 方法内部通过 this 互相调用,
// 合并后 this 指向完整 Tex (与拆分前的单对象语义一致)。
// ============================================================
import * as THREE from 'three';

/** metal 域方法集合 (返回片段, 由 tex.ts 的 Object.assign 合并) */
export function texMetal(): any {
  return {
    /**
     * 金属粗糙度 (黄铜/青铜共用): 抛光底 + 做旧斑驳 + 沿边的擦痕。
     * 注意金属用的是 roughnessMap, 白 = 粗糙 (哑光), 黑 = 光滑 (镜面)。
     * 底色偏暗 (抛光), 只有氧化斑画亮 —— 这样黄铜亮、青铜暗的差别由
     * materials.ts 的 roughness 数值继续拉开。
     */
    makeMetalRough(): THREE.CanvasTexture {
      return this._cached('metal:rough', () => {
        const W = 256;
        const H = 256;
        const { c, ctx } = this._canvas(W, H);
        ctx.fillStyle = '#3c3c3c';
        ctx.fillRect(0, 0, W, H);
        // 氧化/积垢斑块 (亮 = 粗糙)
        for (let i = 0; i < 22; i++) {
          const x = Math.random() * W;
          const y = Math.random() * H;
          const r = 8 + Math.random() * 34;
          const v = 120 + Math.random() * 90;
          this._wrap9(W, H, x, y, r, (cx: number, cy: number) => {
            const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
            g.addColorStop(0, `rgba(${v},${v},${v},.5)`);
            g.addColorStop(1, `rgba(${v},${v},${v},0)`);
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fill();
          });
        }
        // 擦痕 (细长亮线, 随机方向)
        for (let i = 0; i < 220; i++) {
          const x = Math.random() * W;
          const y = Math.random() * H;
          const ang = Math.random() * Math.PI * 2;
          const len = 3 + Math.random() * 16;
          const v = 150 + Math.random() * 80;
          ctx.strokeStyle = `rgba(${v},${v},${v},${0.1 + Math.random() * 0.22})`;
          ctx.lineWidth = 0.7 + Math.random() * 1.1;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
          ctx.stroke();
        }
        // 抛光高光带 (更光滑 = 更暗)
        for (let i = 0; i < 6; i++) {
          const x = Math.random() * W;
          const y = Math.random() * H;
          const r = 30 + Math.random() * 60;
          this._wrap9(W, H, x, y, r, (cx: number, cy: number) => {
            const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
            g.addColorStop(0, 'rgba(18,18,18,.4)');
            g.addColorStop(1, 'rgba(18,18,18,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fill();
          });
        }
        this._speckle(ctx, W, H, 22);
        return this._grayTex(c);
      });
    },
  };
}

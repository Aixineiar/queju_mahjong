// ============================================================
// scene/warmup-compile.ts — PERF-06 增量线性程序预热队列
// ------------------------------------------------------------
// 问题的核心：Scene 的 PBR 材质在 EffectComposer 的 HDR render target 下渲染，
// program 变体是 LinearSRGB + NoToneMapping；若在默认帧缓冲 (target=null) 下
// 调 compileAsync 会得到 sRGB + ACES 的错误变体，首帧仍逐个同步链接阻塞。
// 这里用 1×1 HalfFloat target 模拟“非空 render target”参数口径，启动并行编译
// 但只排队不阻塞；后续场景构建 (environments/props) 与 GPU 链接并行推进。
// 多个批次各自持有当时 Scene 的材质集合；warmupScene 最终统一等待全部。
// 编译失败仅告警不抛出（后续正常 render 仍会按需创建程序，保持可用）。
// ============================================================
import * as THREE from 'three';

const _pending: Promise<void>[] = [];

export function hasAsyncCompile(renderer: THREE.WebGLRenderer): boolean {
  return typeof (renderer as unknown as { compileAsync?: unknown }).compileAsync === 'function';
}

/** 启动一批线性色彩空间的异步编译（立即返回；不修改调用方 render target）。 */
export function beginLinearCompile(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void {
  if (!hasAsyncCompile(renderer)) return;
  const prevTarget = renderer.getRenderTarget();
  const scratch = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  try {
    renderer.setRenderTarget(scratch);
    const p = renderer.compileAsync(scene, camera);
    _pending.push(
      Promise.resolve(p).then(
        () => undefined,
        (e: any) => {
          console.warn('[perf] 并行编译失败 (非致命):', e && e.message ? e.message : e);
        }
      )
    );
  } catch (e: any) {
    console.warn('[perf] 并行编译启动失败 (非致命):', e && e.message ? e.message : e);
  } finally {
    try {
      renderer.setRenderTarget(prevTarget);
    } catch {
      /* ignore */
    }
    try {
      scratch.dispose();
    } catch {
      /* ignore */
    }
  }
}

/** 取出自上次调用以来启动的全部预热 Promise（不等待；由 warmupScene 统一 await）。 */
export function takePendingCompiles(): Promise<void>[] {
  return _pending.splice(0);
}

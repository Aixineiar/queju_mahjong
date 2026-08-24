// ============================================================
// state/network-refs.ts — 网络 + UI 引用
// ============================================================
// 持有 WebSocket 实例与 UI DOM 元素引用, 在 network / ui / main / handlers / board 中读写.
import type { UIRefs } from '../types';

export const networkRefs: {
  ws: WebSocket | null;
  ui: UIRefs;
} = {
  // === WebSocket 实例 ===
  ws: null,

  // === UI 元素引用 (在 main.mjs 中填充) ===
  ui: {},
};

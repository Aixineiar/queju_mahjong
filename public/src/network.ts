// ============================================================
// network.ts — WebSocket 客户端 + 单机模式入口
// ============================================================
// - 连接/指数退避重连/重连倒计时 UI, 区分主动关闭与被动关闭
// - seatToken 持久化到 sessionStorage (不落 localStorage), 用 BroadcastChannel 跨标签页共享
// - S→C 消息带 seq 序号, 检测到跳号 (丢消息) 时主动断开重连, 通过重连状态包恢复完整局面
// - 单机模式 (?mode=single): 用本地 LocalEngine 替代 WebSocket, 同样经过 handleServer 派发
// ------------------------------------------------------------
import { networkRefs } from './state/network-refs.ts';
import { MSG, DBG, ROOM_CODE, WS_HOST, safeDecode } from './constants.ts';
import { T, fmtFill } from './i18n/index.ts';
import { handleServer } from './handlers/index.ts';
import type { ServerMsg } from './handlers/index.ts';
import { toast } from './ui.ts';
import type { LocalEngine } from './single-player/engine.ts';
import {
  parseServerMessage,
  classifySeq,
  createPendingSend,
  enqueuePendingSend,
  drainPendingSend,
} from './core/net-guard.ts';

let retryDelay = 1000; // 初始 1s
const MAX_RETRY_DELAY = 30000; // 上限 30s
let intentionalClose = false; // 区分主动关闭 (page unload) 与被动关闭 (网络断开)
let reconnectTimerId: any = null;
let reconnectCountdownId: any = null;
let reconnectAttempt = 0;
let reconnectBannerBound = false;

// 单机模式: 由 LocalEngine 接管全部 C→S/S→C 流, 不创建 WebSocket
let singlePlayerEngine: LocalEngine | null = null;

// 启动单机模式 (替代 connect()): 创建 LocalEngine, 由其通过 onMessage 回调直接派发到 handleServer
export function startSinglePlayer(yourSeat: number, yourName: string) {
  // PERF-03: 单机引擎按需加载 — 仅进入 ?mode=single 时才动态 import 引擎 chunk
  // (含 lib/* 共享内核)。联机等待页/对局不再下载或在线转译单机引擎。
  void import('./single-player/engine.ts')
    .then(({ LocalEngine }) => {
      singlePlayerEngine = new LocalEngine(yourSeat, yourName, (msg) => {
        // engine 已注入 seq, 单机无需重连/跳号检测, 直接派发
        handleServer(msg);
      });
      // 暴露到 window 便于调试。必须门控: 该实例持有四家全部暗手牌与牌墙剩余牌,
      // 生产环境下任何页面脚本都能读到, 等于内置一个作弊接口。
      if (DBG && typeof window !== 'undefined') {
        (window as any).__engine = singlePlayerEngine;
      }
    })
    .catch((err) => {
      console.error('[network] 单机引擎按需加载失败:', err);
      toast(T.errorTitle, 3000);
    });
}

// seatToken 鉴权 — 服务端在 WELCOME 消息中返回, 重连时携带防止同名踢人攻击。
//
// 只存 sessionStorage, 不再存 localStorage: token 等价于"这个座位的所有权凭证",
// 而 localStorage 持久化且跨标签页可读 —— 任何 XSS 或同域脚本都能长期窃取,
// 关掉浏览器后依然留着。sessionStorage 随标签页关闭即失效, 暴露窗口小得多。
// 跨标签页同步改用 BroadcastChannel (见下), 不再依赖共享存储。
// 旧版本曾把 token 写进 localStorage, 启动时顺手清掉遗留值。
let seatToken: string | null = null;
const SEAT_TOKEN_STORAGE_KEY_LEGACY = 'mj_seat_token'; // 仅用于清理旧版遗留
const SEAT_TOKEN_STORAGE_KEY_SESSION = 'mj_seat_token_session';
try {
  localStorage.removeItem(SEAT_TOKEN_STORAGE_KEY_LEGACY);
} catch {
  /* localStorage 不可用 (隐私模式), 忽略 */
}

// 消息序列号: 检测服务端广播丢消息
let clientSeq = 0; // C→S 消息序列号
let lastServerSeq = -1; // S→C 期望的下一个序列号 (-1 表示尚未建立)

// U-02: 断线/重连窗口内待补发消息队列。连接 OPEN 后按 seq 顺序补发;
// 队列纯数据操作在 net-guard.ts, 本模块只持有状态。
let pendingSend = createPendingSend();

// BroadcastChannel 跨标签页同步 token (老浏览器不支持时退化为仅本标签页内存)
let tokenChannel: BroadcastChannel | null = null;
try {
  tokenChannel = new BroadcastChannel('mj_seat_token_sync');
  // 监听其他标签页的 token 更新, 同步到本标签页
  tokenChannel.onmessage = (ev: MessageEvent) => {
    if (ev.data?.type === 'token_update' && ev.data.token) {
      seatToken = ev.data.token;
      try {
        sessionStorage.setItem(SEAT_TOKEN_STORAGE_KEY_SESSION, ev.data.token);
      } catch {
        /* sessionStorage 不可用 */
      }
    } else if (ev.data?.type === 'token_clear') {
      seatToken = null;
      try {
        sessionStorage.removeItem(SEAT_TOKEN_STORAGE_KEY_SESSION);
      } catch {
        /* ignore */
      }
    }
  };
} catch {
  tokenChannel = null;
}

function loadSeatToken(): string | null {
  // 只读 sessionStorage。不再回退到 localStorage —— 那会让 token 长期留在磁盘上,
  // 任何同域脚本都能读到, 且关掉浏览器也不失效。
  try {
    const sess = sessionStorage.getItem(SEAT_TOKEN_STORAGE_KEY_SESSION);
    if (sess) return sess;
  } catch {
    /* sessionStorage 不可用 (隐私模式), 仅内存保存 */
  }
  return seatToken;
}

function saveSeatToken(token: any) {
  seatToken = token;
  try {
    if (token) {
      sessionStorage.setItem(SEAT_TOKEN_STORAGE_KEY_SESSION, token);
    } else {
      sessionStorage.removeItem(SEAT_TOKEN_STORAGE_KEY_SESSION);
    }
  } catch {
    /* localStorage/sessionStorage 不可用 (隐私模式), 仅内存保存 */
  }
  // 通过 BroadcastChannel 通知其他标签页 (异步, 不阻塞)
  try {
    if (tokenChannel) {
      tokenChannel.postMessage(token ? { type: 'token_update', token } : { type: 'token_clear' });
    }
  } catch {
    /* ignore */
  }
}

// ============ 稳定玩家身份 ============
// localStorage 持久 UUID: 服务端以它为计分聚合 key (同名不同人不混淆, 改名不丢分)。
// 与 seatToken 的分工: token 是"本次占座的所有权凭证" (sessionStorage, 防踢人),
// playerId 是"我是谁" (localStorage, 跨会话稳定)。不含任何隐私信息, 落盘无风险。
const PLAYER_ID_STORAGE_KEY = 'mj_player_id';
let cachedPlayerId: string | null = null;

function getPlayerId(): string {
  if (cachedPlayerId) return cachedPlayerId;
  let id: string | null = null;
  try {
    id = localStorage.getItem(PLAYER_ID_STORAGE_KEY);
    if (!id) {
      const uuid =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
      localStorage.setItem(PLAYER_ID_STORAGE_KEY, uuid);
      id = uuid;
    }
  } catch {
    /* localStorage 不可用 (隐私模式): 每次会话生成临时 id, 不落盘 */
    id = 'tmp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  cachedPlayerId = id;
  return id;
}

// UI-04: 可见的重连横幅 (独立于首次连接后永久隐藏的 loader)。DOM 可能尚未在
// main 的 UIRefs 里 (main.ts 属 render 线)，因此这里直接按 id 取。
function ensureReconnectBannerBound(): void {
  if (reconnectBannerBound || typeof document === 'undefined') return;
  const btn = document.getElementById('reconnectRetryBtn');
  if (!btn) return;
  reconnectBannerBound = true;
  btn.addEventListener('click', () => {
    // 立即重试: 取消当前退避等待后直接 connect; 失败时 onclose 继续原退避节奏
    clearReconnectTimers();
    connect();
  });
}

function setReconnectBanner(text: string): void {
  if (typeof document === 'undefined') return;
  ensureReconnectBannerBound();
  const banner = document.getElementById('reconnectBanner');
  const node = document.getElementById('reconnectText');
  if (node) node.textContent = text;
  if (banner) banner.hidden = false;
}

function hideReconnectBanner(): void {
  if (typeof document === 'undefined') return;
  const banner = document.getElementById('reconnectBanner');
  if (banner) banner.hidden = true;
}

function clearReconnectTimers() {
  if (reconnectTimerId) {
    clearTimeout(reconnectTimerId);
    reconnectTimerId = null;
  }
  if (reconnectCountdownId) {
    clearInterval(reconnectCountdownId);
    reconnectCountdownId = null;
  }
}

function updateReconnectUI(message: any, retryInSec: any, attempt = 1) {
  if (networkRefs.ui.statusText) {
    networkRefs.ui.statusText.textContent = message;
  }
  if (reconnectCountdownId) {
    clearInterval(reconnectCountdownId);
    reconnectCountdownId = null;
  }
  // 重连倒计时 UI (避免无限等待的焦虑感)
  if (retryInSec !== undefined && retryInSec > 0) {
    let remaining = retryInSec;
    const paint = () => {
      // 隐藏 loader 里仍保留旧轮次文案 (兼容); 玩家实际看到的是 #reconnectBanner
      if (networkRefs.ui.loaderText) {
        networkRefs.ui.loaderText.textContent = fmtFill(T.loaderReconnectFmt, { msg: message, sec: remaining });
      }
      setReconnectBanner(fmtFill(T.reconnectBannerFmt, { sec: remaining, n: attempt }));
    };
    paint();
    reconnectCountdownId = setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        clearInterval(reconnectCountdownId);
        reconnectCountdownId = null;
      } else paint();
    }, 1000);
  } else {
    hideReconnectBanner();
  }
}

function connect() {
  clearReconnectTimers();
  intentionalClose = false;
  const wsProto = location.protocol === 'https:' ? 'wss' : 'ws';
  // 主机判定 (Vite dev → :8080, 其余同源) 收敛在 constants.WS_HOST
  networkRefs.ws = new WebSocket(
    // 房间码经 WS URL query 绑定连接 → 房间 (server/connections.ts 解析);
    // 无 room 参数 = 默认房间, 与单房间历史行为一致
    ROOM_CODE ? `${wsProto}://${WS_HOST}/?room=${ROOM_CODE}` : `${wsProto}://${WS_HOST}`
  );
  networkRefs.ws.onopen = () => {
    retryDelay = 1000;
    intentionalClose = false;
    reconnectAttempt = 0;
    hideReconnectBanner();
    if (networkRefs.ui.loaderText) networkRefs.ui.loaderText.textContent = T.loaderWaiting;
    const params = new URLSearchParams(location.search);
    const seat = parseInt(params.get('seat') ?? '-1', 10);
    const name = safeDecode(params.get('name'), T.defaultPlayerName);
    // 重连时携带 seatToken (从 sessionStorage 读取, 跨标签页由 BroadcastChannel 同步)
    const token = loadSeatToken();
    clientSeq = 0;
    lastServerSeq = -1;
    const joinMsg: any = { type: MSG.JOIN, seat, name, seq: ++clientSeq, playerId: getPlayerId() };
    if (token) joinMsg.seatToken = token;
    (networkRefs.ws as any).send(JSON.stringify(joinMsg));
    // U-02: 重连成功后按顺序补发断线窗口内积压的动作 (出牌/认领/再来一局)
    if (pendingSend.messages.length) {
      const { messages, queue } = drainPendingSend(pendingSend);
      pendingSend = queue;
      for (const msg of messages) {
        try {
          (networkRefs.ws as any).send(JSON.stringify(msg));
        } catch {
          /* 单条发送失败丢弃, 不阻断其余补发 */
        }
      }
    }
  };
  networkRefs.ws.onmessage = (ev: any) => {
    // U-01: 原始帧解析走纯函数守卫, 非字符串/非法 JSON/非对象都明确返回失败, 不抛异常
    const parsed = parseServerMessage(ev.data);
    if (!parsed.ok || !parsed.msg) {
      console.warn('[network] 收到无法解析的帧, 按失步断开重连', { reason: parsed.reason });
      // 坏帧后本地状态可能已错位: 主动断开走退避重连, 由 RECONNECT_STATE 恢复权威局面
      if (networkRefs.ws && networkRefs.ws.readyState === 1) {
        try {
          networkRefs.ws.close();
        } catch {
          /* 已关闭 */
        }
      }
      return;
    }
    const m = parsed.msg;
    // U-06: 序号分类 — 重复/回退识别为去重丢弃; 跳号主动断开重连; 协议未带 seq 不做重放检测
    const verdict = classifySeq(lastServerSeq, m.seq);
    if (verdict === 'duplicate' || verdict === 'stale') {
      console.warn('[network] 重复/回退序号消息, 去重丢弃', { verdict, seq: m.seq });
      return;
    }
    if (verdict === 'gap') {
      console.warn('[network] 检测到消息序列号跳号, 主动重连恢复状态', {
        expected: lastServerSeq + 1,
        received: m.seq,
        gap: (m.seq as number) - lastServerSeq - 1,
      });
      lastServerSeq = m.seq as number;
      // 先处理本条消息再断开, 避免丢失当前帧; onclose 会走指数退避重连
      try {
        handleServer(m as ServerMsg);
      } finally {
        if (networkRefs.ws && networkRefs.ws.readyState === 1) {
          try {
            networkRefs.ws.close();
          } catch {
            /* 已关闭 */
          }
        }
      }
      return;
    }
    if (verdict !== 'none') lastServerSeq = m.seq as number;
    // 拦截 WELCOME 消息, 保存服务端返回的 seatToken
    if (m.type === MSG.WELCOME && m.seatToken) {
      saveSeatToken(m.seatToken);
    }
    handleServer(m as ServerMsg);
  };
  networkRefs.ws.onclose = (ev: any) => {
    // 区分主动关闭 (page unload) 与被动关闭 (网络断开)
    // 主动关闭 (1000, 'page unload'): 不重连, 避免无谓重连
    // 被动关闭 (1006, 1001, etc.): 启动指数退避重连
    if (intentionalClose || ev.code === 1000) {
      if (networkRefs.ui.statusText) networkRefs.ui.statusText.textContent = T.statusDisconnected;
      hideReconnectBanner();
      return;
    }
    reconnectAttempt += 1;
    const retryInSec = Math.round(retryDelay / 1000);
    updateReconnectUI(T.statusReconnecting, retryInSec, reconnectAttempt);
    toast(fmtFill(T.toastDisconnectedFmt, { sec: retryInSec }), 3000);
    reconnectTimerId = setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, MAX_RETRY_DELAY);
  };
  networkRefs.ws.onerror = () => {
    try {
      (networkRefs.ws as any).close();
    } catch {
      /* 已关闭 */
    }
  };
}

function send(obj: any) {
  // 单机模式: 直接交给本地引擎
  if (singlePlayerEngine) {
    singlePlayerEngine.send({ ...obj, seq: ++clientSeq });
    return;
  }
  // 所有 C→S 消息都加 seq, 服务端可选校验
  const msgWithSeq = { ...obj, seq: ++clientSeq };
  if (networkRefs.ws && networkRefs.ws.readyState === 1) {
    (networkRefs.ws as any).send(JSON.stringify(msgWithSeq));
    return;
  }
  // U-02: 连接非 OPEN (CONNECTING/CLOSING/CLOSED/断线倒计时窗口) 时入队,
  // 重连成功后按 seq 补发; 同时给出可见提示, 避免动作被静默吞掉。
  pendingSend = enqueuePendingSend(pendingSend, msgWithSeq);
  toast(T.netQueuedOffline, 2200);
}

// PLAYER_DISCONNECTED / PLAYER_RECONNECTED 的处理在 handlers/lobby.ts;
// network.ts 仅负责连接/重连逻辑, 不维护 playerInfo 状态

// (默认浏览器自动 close 会触发服务器的 30s 重连窗口, 主动 1000 可让服务器优化此场景)
window.addEventListener('beforeunload', () => {
  if (networkRefs.ws && networkRefs.ws.readyState === 1) {
    intentionalClose = true;
    clearReconnectTimers();
    try {
      networkRefs.ws.close(1000, 'page unload');
    } catch {
      /* 忽略 */
    }
  }
  // 页面卸载时不清理 token (让刷新后能重连); 关闭标签页时浏览器自动清理 sessionStorage,
  // token 随会话一起失效 —— 这正是只存 sessionStorage 的目的。
});

// 页面隐藏 (visibilitychange) 时提示用户, 节省资源
document.addEventListener('visibilitychange', () => {
  if (document.hidden && reconnectTimerId) {
    // 页面隐藏: 重连定时器保留但提示用户
    if (networkRefs.ui.loaderText) {
      networkRefs.ui.loaderText.textContent = T.loaderPaused;
    }
  }
});

export { connect, send };

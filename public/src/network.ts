// ============================================================
// network.ts — WebSocket 客户端 + 单机模式入口
// ============================================================
// - 连接/指数退避重连/重连倒计时 UI, 区分主动关闭与被动关闭
// - seatToken 持久化到 localStorage + sessionStorage + BroadcastChannel 跨标签页共享
// - S→C 消息带 seq 序号, 检测到跳号 (丢消息) 时主动断开重连, 通过重连状态包恢复完整局面
// - 单机模式 (?mode=single): 用本地 LocalEngine 替代 WebSocket, 同样经过 handleServer 派发
// ------------------------------------------------------------
import { networkRefs } from './state/network-refs.ts';
import { MSG } from './constants.ts';
import { ZH } from './i18n/zh.ts';
import { handleServer } from './handlers/index.ts';
import { toast } from './ui.ts';
import { LocalEngine } from './single-player/engine.ts';

let retryDelay = 1000; // 初始 1s
const MAX_RETRY_DELAY = 30000; // 上限 30s
let intentionalClose = false; // 区分主动关闭 (page unload) 与被动关闭 (网络断开)
let reconnectTimerId: any = null;
let reconnectCountdownId: any = null;

// 单机模式: 由 LocalEngine 接管全部 C→S/S→C 流, 不创建 WebSocket
let singlePlayerEngine: LocalEngine | null = null;

// 启动单机模式 (替代 connect()): 创建 LocalEngine, 由其通过 onMessage 回调直接派发到 handleServer
export function startSinglePlayer(yourSeat: number, yourName: string) {
  singlePlayerEngine = new LocalEngine(yourSeat, yourName, (msg) => {
    // engine 已注入 seq, 单机无需重连/跳号检测, 直接派发
    handleServer(msg);
  });
  // 暴露到 window 便于调试 (生产环境可关闭, 不影响功能)
  if (typeof window !== 'undefined') {
    (window as any).__engine = singlePlayerEngine;
  }
}

// seatToken 鉴权 — 服务端在 WELCOME 消息中返回, 重连时携带防止同名踢人攻击
// 持久化到 localStorage (跨标签页共享), 配合 BroadcastChannel 通知其他标签页;
// 同时保留 sessionStorage 作为备份, 双重持久化提高可靠性
let seatToken: string | null = null;
const SEAT_TOKEN_STORAGE_KEY = 'mj_seat_token';
const SEAT_TOKEN_STORAGE_KEY_SESSION = 'mj_seat_token_session';

// 消息序列号: 检测服务端广播丢消息
let clientSeq = 0; // C→S 消息序列号
let lastServerSeq = -1; // S→C 期望的下一个序列号 (-1 表示尚未建立)

// BroadcastChannel 跨标签页同步 token (老浏览器不支持时退化为仅 localStorage)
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
  // 优先从 sessionStorage 读 (本标签页最近一次设置), 不存在再从 localStorage 读 (跨标签页共享)
  try {
    const sess = sessionStorage.getItem(SEAT_TOKEN_STORAGE_KEY_SESSION);
    if (sess) return sess;
  } catch {
    /* sessionStorage 不可用 (隐私模式), 仅内存保存 */
  }
  try {
    return localStorage.getItem(SEAT_TOKEN_STORAGE_KEY);
  } catch {
    return seatToken;
  }
}

function saveSeatToken(token: any) {
  seatToken = token;
  try {
    if (token) {
      // 双重持久化: localStorage (跨标签页共享) + sessionStorage (本标签页快速读取)
      localStorage.setItem(SEAT_TOKEN_STORAGE_KEY, token);
      sessionStorage.setItem(SEAT_TOKEN_STORAGE_KEY_SESSION, token);
    } else {
      localStorage.removeItem(SEAT_TOKEN_STORAGE_KEY);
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

function updateReconnectUI(message: any, retryInSec: any) {
  if (networkRefs.ui.statusText) {
    networkRefs.ui.statusText.textContent = message;
  }
  // 重连倒计时 UI (避免无限等待的焦虑感)
  if (retryInSec !== undefined && retryInSec > 0) {
    let remaining = retryInSec;
    if (networkRefs.ui.loaderText) {
      networkRefs.ui.loaderText.textContent = `${message} (${remaining}s 后重连...)`;
    }
    reconnectCountdownId = setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        clearInterval(reconnectCountdownId);
        reconnectCountdownId = null;
      } else if (networkRefs.ui.loaderText) {
        networkRefs.ui.loaderText.textContent = `${message} (${remaining}s 后重连...)`;
      }
    }, 1000);
  }
}

function connect() {
  clearReconnectTimers();
  intentionalClose = false;
  const wsProto = location.protocol === 'https:' ? 'wss' : 'ws';
  // Vite dev 模式 (5173) 下直接连 8080 端口的 WebSocket 服务
  // 生产/test:manual 模式下用同源 (location.host)
  // 用 typeof (import.meta as any).env 检查, 避免在 Node 服务器转译时报错
  const isViteDev = typeof import.meta !== 'undefined' && (import.meta as any).env && (import.meta as any).env.DEV;
  const wsHost = isViteDev ? `${location.hostname}:8080` : location.host;
  networkRefs.ws = new WebSocket(`${wsProto}://${wsHost}`);
  networkRefs.ws.onopen = () => {
    retryDelay = 1000;
    intentionalClose = false;
    if (networkRefs.ui.loaderText) networkRefs.ui.loaderText.textContent = ZH.loaderWaiting;
    const params = new URLSearchParams(location.search);
    const seat = parseInt(params.get('seat') ?? '-1', 10);
    const name = decodeURIComponent(params.get('name') || '玩家');
    // 重连时携带 seatToken (从 localStorage 读取, 跨标签页共享)
    const token = loadSeatToken();
    clientSeq = 0;
    lastServerSeq = -1;
    const joinMsg: any = { type: MSG.JOIN, seat, name, seq: ++clientSeq };
    if (token) joinMsg.seatToken = token;
    (networkRefs.ws as any).send(JSON.stringify(joinMsg));
  };
  networkRefs.ws.onmessage = (ev: any) => {
    const m = JSON.parse(ev.data);
    // 检测 S→C 消息序列号跳号 — 中间消息丢失时本地状态已不完整,
    // 主动断开触发重连流程, 通过 RECONNECT_STATE 恢复完整局面
    if (typeof m.seq === 'number' && m.seq >= 0) {
      if (lastServerSeq >= 0 && m.seq !== lastServerSeq + 1 && m.seq > lastServerSeq) {
        console.warn('[network] 检测到消息序列号跳号, 主动重连恢复状态', {
          expected: lastServerSeq + 1,
          received: m.seq,
          gap: m.seq - lastServerSeq - 1,
        });
        lastServerSeq = m.seq;
        // 先处理本条消息再断开, 避免丢失当前帧; onclose 会走指数退避重连
        try {
          handleServer(m);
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
      lastServerSeq = m.seq;
    }
    // 拦截 WELCOME 消息, 保存服务端返回的 seatToken
    if (m.type === MSG.WELCOME && m.seatToken) {
      saveSeatToken(m.seatToken);
    }
    handleServer(m);
  };
  networkRefs.ws.onclose = (ev: any) => {
    // 区分主动关闭 (page unload) 与被动关闭 (网络断开)
    // 主动关闭 (1000, 'page unload'): 不重连, 避免无谓重连
    // 被动关闭 (1006, 1001, etc.): 启动指数退避重连
    if (intentionalClose || ev.code === 1000) {
      if (networkRefs.ui.statusText) networkRefs.ui.statusText.textContent = ZH.statusDisconnected;
      return;
    }
    const retryInSec = Math.round(retryDelay / 1000);
    updateReconnectUI(ZH.statusReconnecting, retryInSec);
    toast(`与服务器断开, ${retryInSec}秒后重连`, 3000);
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
  if (networkRefs.ws && networkRefs.ws.readyState === 1) {
    // 所有 C→S 消息都加 seq, 服务端可选校验
    const msgWithSeq = { ...obj, seq: ++clientSeq };
    (networkRefs.ws as any).send(JSON.stringify(msgWithSeq));
  }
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
  // 页面卸载时不清理 token (让刷新后能重连), 关闭标签页时由浏览器清理 sessionStorage
  // 注: 用户主动 close 标签页时, 浏览器会自动清理 sessionStorage, localStorage 保留供下次会话
});

// 页面隐藏 (visibilitychange) 时提示用户, 节省资源
document.addEventListener('visibilitychange', () => {
  if (document.hidden && reconnectTimerId) {
    // 页面隐藏: 重连定时器保留但提示用户
    if (networkRefs.ui.loaderText) {
      networkRefs.ui.loaderText.textContent = ZH.loaderPaused;
    }
  }
});

export { connect, send };

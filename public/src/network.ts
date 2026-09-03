// ============================================================
// network.ts — WebSocket 客户端 + 单机模式入口
// ============================================================
// - 连接/指数退避重连/重连倒计时 UI, 区分主动关闭与被动关闭
// - seatToken 持久化到 sessionStorage (不落 localStorage), 用 BroadcastChannel 跨标签页共享
// - S→C 消息带 seq 序号, 检测到跳号 (丢消息) 时主动断开重连, 通过重连状态包恢复完整局面
// - 单机模式 (?mode=single): 用本地 LocalEngine 替代 WebSocket, 同样经过 handleServer 派发
// ------------------------------------------------------------
import { networkRefs } from './state/network-refs.ts';
import { MSG, DBG, safeDecode } from './constants.ts';
import { ZH, fmtFill } from './i18n/zh.ts';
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
  // 暴露到 window 便于调试。必须门控: 该实例持有四家全部暗手牌与牌墙剩余牌,
  // 生产环境下任何页面脚本都能读到, 等于内置一个作弊接口。
  if (DBG && typeof window !== 'undefined') {
    (window as any).__engine = singlePlayerEngine;
  }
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
      networkRefs.ui.loaderText.textContent = fmtFill(ZH.loaderReconnectFmt, { msg: message, sec: remaining });
    }
    reconnectCountdownId = setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        clearInterval(reconnectCountdownId);
        reconnectCountdownId = null;
      } else if (networkRefs.ui.loaderText) {
        networkRefs.ui.loaderText.textContent = fmtFill(ZH.loaderReconnectFmt, { msg: message, sec: remaining });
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
    const name = safeDecode(params.get('name'), ZH.defaultPlayerName);
    // 重连时携带 seatToken (从 sessionStorage 读取, 跨标签页由 BroadcastChannel 同步)
    const token = loadSeatToken();
    clientSeq = 0;
    lastServerSeq = -1;
    const joinMsg: any = { type: MSG.JOIN, seat, name, seq: ++clientSeq, playerId: getPlayerId() };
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
    toast(fmtFill(ZH.toastDisconnectedFmt, { sec: retryInSec }), 3000);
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
  // 页面卸载时不清理 token (让刷新后能重连); 关闭标签页时浏览器自动清理 sessionStorage,
  // token 随会话一起失效 —— 这正是只存 sessionStorage 的目的。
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

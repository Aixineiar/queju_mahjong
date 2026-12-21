// ============================================================
// audio.ts — 音效系统 (WebAudio 合成, 无外部音频资源)
// ------------------------------------------------------------
// 设计约束:
//   · AudioContext 惰性创建, 并在首次用户手势后 resume():
//     浏览器自动播放策略要求音频上下文由手势解锁, 提前创建只会得到
//     "suspended" 状态与控制台警告。
//   · 所有音色现场合成 (振荡器 + 噪声), 不下载任何音频文件, 不新增依赖。
//   · 开关持久化到 localStorage('mj_sound': '0' 关闭), 默认开启;
//     移动端整体音量降一档 (避免小扬声器爆音)。
//   · 与 prefers-reduced-motion 无关: 那是动效偏好, 关掉它不该静音。
//   · 每次播放都是短促的 one-shot 节点, 播完即断开; 不挂在每帧 tick 上。
// ------------------------------------------------------------
import { IS_MOBILE } from '../constants.ts';

export type SoundName = 'discard' | 'draw' | 'dice' | 'meld' | 'win' | 'tick' | 'select';

let _ctx: AudioContext | null = null;
let _master: GainNode | null = null;
let _enabled = readEnabled();
/** 移动端音量降档: 0.55 vs 桌面 0.9 */
const BASE_GAIN = IS_MOBILE ? 0.55 : 0.9;

function readEnabled(): boolean {
  try {
    return localStorage.getItem('mj_sound') !== '0';
  } catch {
    return true;
  }
}

function ensureCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (_ctx) return _ctx;
  const Ctor =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    _ctx = new Ctor();
    _master = _ctx.createGain();
    _master.gain.value = BASE_GAIN;
    _master.connect(_ctx.destination);
    return _ctx;
  } catch {
    _ctx = null;
    _master = null;
    return null;
  }
}

/** 首次用户手势后调用 (main.ts 绑定 pointerdown/keydown, 只解锁一次) */
export function unlockAudio(): void {
  const ctx = ensureCtx();
  if (ctx && ctx.state === 'suspended') {
    ctx.resume().catch(() => {
      /* 未获得手势授权, 保持静默 */
    });
  }
}

export function soundEnabled(): boolean {
  return _enabled;
}

/** 设置音效开关并持久化 */
export function setSoundEnabled(on: boolean): void {
  _enabled = on;
  try {
    localStorage.setItem('mj_sound', on ? '1' : '0');
  } catch {
    /* 隐私模式 */
  }
}

/** 切换开关, 返回新状态 */
export function toggleSound(): boolean {
  setSoundEnabled(!_enabled);
  return _enabled;
}

// ---------------- 合成原语 ----------------

/** 单个振荡器音符: 频率指数滑移 + 快速衰减包络 */
function tone(
  ctx: AudioContext,
  opts: { freq: number; to?: number; dur: number; type?: OscillatorType; gain?: number; delay?: number }
): void {
  if (!_master) return;
  const t0 = ctx.currentTime + (opts.delay ?? 0);
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = opts.type ?? 'sine';
  osc.frequency.setValueAtTime(opts.freq, t0);
  if (opts.to) osc.frequency.exponentialRampToValueAtTime(Math.max(1, opts.to), t0 + opts.dur);
  const peak = opts.gain ?? 0.18;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.dur);
  osc.connect(g).connect(_master);
  osc.start(t0);
  osc.stop(t0 + opts.dur + 0.02);
}

/** 一段带通滤波的噪声 (落牌/洗牌/摸牌的"沙"声) */
function noise(ctx: AudioContext, opts: { dur: number; freq: number; gain?: number; delay?: number }): void {
  if (!_master) return;
  const t0 = ctx.currentTime + (opts.delay ?? 0);
  const frames = Math.max(1, Math.floor(ctx.sampleRate * opts.dur));
  const buf = ctx.createBuffer(1, frames, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < frames; i++) {
    // 线性衰减包络, 避免尾部"咔"声
    data[i] = (Math.random() * 2 - 1) * (1 - i / frames);
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = opts.freq;
  filter.Q.value = 0.8;
  const g = ctx.createGain();
  g.gain.value = opts.gain ?? 0.25;
  src.connect(filter).connect(g).connect(_master);
  src.start(t0);
}

// ---------------- 音色表 ----------------

/** 播放一个音效; 关闭 / 未解锁 / 无 WebAudio 时静默 */
export function playSound(name: SoundName): void {
  if (!_enabled) return;
  const ctx = ensureCtx();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    // 手势后第一次播放: 先恢复上下文。resume() 是异步的, 本次仍把节点排进
    // 时间线 —— 上下文一旦允许运行就会立刻出声; 被拒绝时静默失效。
    ctx.resume().catch(() => {});
  }
  try {
    switch (name) {
      case 'discard':
        // 牌落桌: 低频"叩" + 短噪声
        tone(ctx, { freq: 210, to: 120, dur: 0.12, type: 'triangle', gain: 0.22 });
        noise(ctx, { dur: 0.06, freq: 1800, gain: 0.12 });
        break;
      case 'draw':
        // 摸牌: 轻微的布料摩擦
        noise(ctx, { dur: 0.09, freq: 3200, gain: 0.16 });
        tone(ctx, { freq: 520, to: 680, dur: 0.07, type: 'sine', gain: 0.08 });
        break;
      case 'dice':
        // 骰子: 三连击
        for (let i = 0; i < 3; i++) {
          noise(ctx, { dur: 0.05, freq: 900 + i * 260, gain: 0.2, delay: i * 0.09 });
          tone(ctx, { freq: 300 + i * 60, to: 160, dur: 0.06, type: 'square', gain: 0.07, delay: i * 0.09 });
        }
        break;
      case 'meld':
        // 碰/杠: 双音上行
        tone(ctx, { freq: 440, dur: 0.1, type: 'triangle', gain: 0.16 });
        tone(ctx, { freq: 660, dur: 0.14, type: 'triangle', gain: 0.14, delay: 0.09 });
        break;
      case 'win':
        // 胡牌: C-E-G 琶音
        [523.25, 659.25, 783.99].forEach((f, i) => {
          tone(ctx, { freq: f, dur: 0.36, type: 'sine', gain: 0.16, delay: i * 0.11 });
        });
        break;
      case 'tick':
        tone(ctx, { freq: 1000, dur: 0.04, type: 'square', gain: 0.06 });
        break;
      case 'select':
        tone(ctx, { freq: 780, dur: 0.03, type: 'sine', gain: 0.05 });
        break;
    }
  } catch {
    /* 任何合成异常都不影响牌局 */
  }
}

// ============================================================
// server/logger.ts — 结构化日志 (H-01 修复: 从 server.ts 抽出)
// ============================================================
// JSON 结构化日志 (无第三方依赖), 输出到 stdout, 便于接入 ELK/Loki/Grafana
// 通过 LOG_LEVEL 环境变量控制级别: debug|info|warn|error (默认 info)
// 通过 LOG_FORMAT 环境变量控制格式: json (默认, 生产) | text (人类可读, 开发)
// M-06 修复: 高并发下采样, 避免日志成为瓶颈
// ------------------------------------------------------------
const LOG_LEVELS: Record<string, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const CURRENT_LEVEL: number = LOG_LEVELS[process.env.LOG_LEVEL || 'info'] || LOG_LEVELS.info;
const LOG_FORMAT_JSON = process.env.LOG_FORMAT !== 'text'; // 默认 json, 开发可设 LOG_FORMAT=text

// M-06 修复: 日志采样
// debug 级别默认采样 10% (避免高频 debug 日志淹没 stdout)
// info/warn/error 不采样 (业务关键日志必须完整)
const DEBUG_SAMPLE_RATE = parseFloat(process.env.LOG_DEBUG_SAMPLE_RATE || '0.1');
let _debugCounter = 0;

function log(level: string, tag: string, msg: string, extra?: Record<string, unknown>): void {
  if (LOG_LEVELS[level] < CURRENT_LEVEL) return;

  // M-06 修复: debug 级别采样 (10% 默认), 减少高并发下日志开销
  if (level === 'debug') {
    _debugCounter++;
    if (DEBUG_SAMPLE_RATE < 1.0 && (_debugCounter % Math.round(1 / DEBUG_SAMPLE_RATE)) !== 0) {
      return;
    }
  }

  const ts = new Date().toISOString();
  if (LOG_FORMAT_JSON) {
    // JSON 结构化日志, 每行一个 JSON 对象
    const entry: Record<string, unknown> = { ts, level, tag, msg };
    if (extra !== undefined) {
      // 安全序列化: 跳过 circular, 截断过长的值
      try {
        Object.assign(
          entry,
          JSON.parse(
            JSON.stringify(extra, (k, v) => {
              if (typeof v === 'object' && v !== null && v.stack) return v.stack.split('\n')[0];
              if (typeof v === 'string' && v.length > 500) return v.slice(0, 500) + '...';
              return v;
            })
          )
        );
      } catch {
        entry.extra = String(extra);
      }
    }
    const line = JSON.stringify(entry);
    if (level === 'error') console.error(line);
    else console.log(line);
  } else {
    // 文本格式 (开发模式, 人类可读)
    const line = `[${ts}] [${level.toUpperCase()}] [${tag}] ${msg}`;
    if (extra !== undefined) {
      console[level === 'error' ? 'error' : 'log'](line, extra);
    } else {
      console[level === 'error' ? 'error' : 'log'](line);
    }
  }
}

export const logger = {
  debug: (tag: string, msg: string, extra?: Record<string, unknown>) => log('debug', tag, msg, extra),
  info: (tag: string, msg: string, extra?: Record<string, unknown>) => log('info', tag, msg, extra),
  warn: (tag: string, msg: string, extra?: Record<string, unknown>) => log('warn', tag, msg, extra),
  error: (tag: string, msg: string, extra?: Record<string, unknown>) => log('error', tag, msg, extra),
};

export { log, LOG_LEVELS, CURRENT_LEVEL };

// ============================================================
// test/helpers/env.ts — 进程环境变量快照 / 还原 helper
// ------------------------------------------------------------
// Node 单测按文件独立进程运行, 但同一文件内多个用例共享 process.env;
// 用例临时改写 env (如 ALLOWED_ORIGINS / MAX_CONNECTIONS / GAME_RECORDS_DIR)
// 后必须还原, 避免用例执行顺序变化造成顺序相关的偶发失败。
// 用法:
//   const snap = snapshotEnv(['ALLOWED_ORIGINS', 'MAX_CONNECTIONS']);
//   process.env.ALLOWED_ORIGINS = '...';
//   snap.restore();
// 或在 afterEach(() => snap.restore()) 中统一还原。
// ============================================================

export interface EnvSnapshot {
  /** 读取当前值 (helper 不缓存) */
  get(key: string): string | undefined;
  /** 还原快照覆盖的全部变量到采集时的状态 (含删除原本不存在的键) */
  restore(): void;
}

/** 采集指定环境变量的当前状态, 返回可还原的快照 */
export function snapshotEnv(keys: string[]): EnvSnapshot {
  const changes = keys.map((key) => ({
    key,
    prev: process.env[key],
    wasSet: Object.prototype.hasOwnProperty.call(process.env, key),
  }));

  return {
    get: (key) => process.env[key],
    restore() {
      for (const c of changes) {
        if (c.wasSet) process.env[c.key] = c.prev;
        else delete process.env[c.key];
      }
    },
  };
}

/**
 * 采集全部当前已设置的环境变量 (用于在测试后整体还原,
 * 防止测试内新增的变量泄漏到同一进程的后续用例)。
 */
export function snapshotAllEnv(): EnvSnapshot {
  return snapshotEnv(Object.keys(process.env));
}

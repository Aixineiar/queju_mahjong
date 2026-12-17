// ============================================================
// server/records.ts — 对局结算战报落盘 (JSON) + 回放读取 API
// ------------------------------------------------------------
// 落盘策略:
//   - 每局结束 (胡牌或流局) 写一条 JSON 到 game-records/<日期>/
//   - 写入为 fire-and-forget 异步, 任何失败静默忽略 (不影响对局)
//   - GAME_RECORDS=0 可整体关闭; GAME_RECORDS_DIR 可自定义目录
//
// 回放读取: listGameRecords / readGameRecord 供 /api/records 端点与
// replay.html 消费。路径校验:
//   - 日期段必须匹配 YYYY-MM-DD; 文件名必须匹配 record-*.json
//   - 解析后用 path.relative 校验仍在 RECORDS_ROOT 内 (防路径穿越)
//
// 读取性能: 列表接口必须在请求线程之外读盘 —— 同步读最多 100 个文件时,
// 局域网内任意客户端高频请求即可把事件循环占满 (心跳/出牌延迟)。故用
// fs.promises 异步读 + 5s 内存缓存, 并配合 http-api 的 per-IP 限流。
// ------------------------------------------------------------
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RECORDS_ENABLED = process.env.GAME_RECORDS !== '0';
// 默认目录锚定模块位置 (项目根 game-records/), 不用 process.cwd():
// systemd/pm2/Docker 或任意工作目录启动时, cwd 未必是项目根, 战报会落到
// 意外位置, 回放页与 /api/records 都看不到。GAME_RECORDS_DIR 仍可覆盖。
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const RECORDS_ROOT = path.resolve(process.env.GAME_RECORDS_DIR || path.join(MODULE_DIR, '..', 'game-records'));

/** 当前战报根目录 (调试/测试断言用) */
export function recordsRoot(): string {
  return RECORDS_ROOT;
}

/** 列表缓存有效期: 5s 足够吸收并发请求, 又不会让新战报长时间不可见 */
const LIST_CACHE_TTL_MS = 5000;
/** 列表缓存条目上限 (与 /api/records 的 limit 上限一致) */
const LIST_MAX_ENTRIES = 500;
let listCache: { at: number; records: Array<Record<string, unknown>>; cap: number } | null = null;

export function writeGameRecord(payload: Record<string, unknown>): void {
  if (!RECORDS_ENABLED) return;
  try {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const dir = path.join(RECORDS_ROOT, day);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `record-${now.getTime()}-${Math.random().toString(36).slice(2, 6)}.json`);
    fs.writeFile(file, JSON.stringify({ savedAt: now.toISOString(), ...payload }, null, 2), () => {
      // 落盘完成后让列表缓存失效, 否则刚打完的一局最多 5s 才出现在回放页
      listCache = null;
    });
  } catch {
    /* 目录创建失败等, 静默忽略 */
  }
}

// ---------------- 回放读取 ----------------

/** 战报文件名格式: record-<毫秒时间戳>-<4位随机>.json */
const RECORD_FILE_RE = /^record-\d+-[0-9a-z]{1,8}\.json$/;
/** 日期目录格式: YYYY-MM-DD (toISOString 前 10 位) */
const RECORD_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 列表条目元信息 (不含完整手牌, 供列表页渲染) */
function metaOf(rec: Record<string, unknown>, id: string): Record<string, unknown> {
  const players = Array.isArray(rec.players) ? (rec.players as Array<Record<string, unknown>>) : [];
  const lastWinBc = rec.lastWinBc as Record<string, unknown> | undefined;
  const score = lastWinBc?.score as Record<string, unknown> | undefined;
  return {
    id,
    room: rec.room ?? null,
    reason: rec.reason ?? null,
    endedAt: rec.endedAt ?? null,
    savedAt: rec.savedAt ?? null,
    dealer: rec.dealer ?? null,
    // 列表页摘要: 胜者/番数/各家分
    winner: lastWinBc ? (lastWinBc.seat as number) : null,
    fan: score ? (score.fan as number) : null,
    playerNames: players.map((p) => (p.name as string) ?? null),
    scores: players.map((p) => (p.score as number) ?? 0),
  };
}

/**
 * 读战报元信息 (按时间倒序)。任何单条损坏只跳过该条。
 * @param maxEntries 最多读取的条数 (默认 LIST_MAX_ENTRIES)。列表请求只取
 *   `limit` 条时冷缓存只需读这么多, 不再把 500 条全部读一遍再 slice。
 */
async function readAllRecordMeta(maxEntries = LIST_MAX_ENTRIES): Promise<Array<Record<string, unknown>>> {
  const cap = Math.max(1, Math.min(LIST_MAX_ENTRIES, maxEntries));
  const out: Array<Record<string, unknown>> = [];
  let days: string[] = [];
  try {
    const entries = await fs.promises.readdir(RECORDS_ROOT, { withFileTypes: true });
    days = entries
      .filter((d) => d.isDirectory() && RECORD_DAY_RE.test(d.name))
      .map((d) => d.name)
      .sort()
      .reverse(); // 新日期在前
  } catch {
    return out; // 目录不存在 / 不可读 → 空列表
  }
  for (const day of days) {
    if (out.length >= cap) break;
    let files: string[] = [];
    try {
      files = (await fs.promises.readdir(path.join(RECORDS_ROOT, day)))
        .filter((f) => RECORD_FILE_RE.test(f))
        .sort()
        .reverse(); // 同日新局在前
    } catch {
      continue;
    }
    for (const file of files) {
      if (out.length >= cap) break;
      try {
        const raw = await fs.promises.readFile(path.join(RECORDS_ROOT, day, file), 'utf8');
        const rec = JSON.parse(raw) as Record<string, unknown>;
        out.push(metaOf(rec, `${day}/${file}`));
      } catch {
        continue; // 单条损坏跳过, 不影响整体列表
      }
    }
  }
  return out;
}

/**
 * 列出战报元信息 (按时间倒序)。
 * 5s 内重复调用直接命中内存缓存, 不触碰磁盘; 并发请求共享同一次读取
 * (首个调用 await 期间后续调用各写一份, 结果一致且开销可控)。
 *
 * 冷缓存只读取 `limit` 条 (默认 100), 避免 limit=1 的求情仍扫 500 个文件。
 * 缓存命中但条数不足时再补读一次 (例如先 limit=1、随后 limit=100)。
 */
export async function listGameRecords(limit = 100): Promise<Array<Record<string, unknown>>> {
  if (!RECORDS_ENABLED) return [];
  const want = Math.max(0, Math.floor(limit));
  if (want === 0) return [];
  const now = Date.now();
  const fresh = !!listCache && now - listCache.at <= LIST_CACHE_TTL_MS;
  // cap 记录上次读取时请求的 limit: 目录里实际只有 2 条时 cap=50, 第二次
  // 同样要 50 条应直接命中; 而先 limit=1 再 limit=100 时 cap=1, 才需要补读。
  if (!fresh || !listCache || want > listCache.cap) {
    listCache = { at: now, records: await readAllRecordMeta(want), cap: want };
  }
  return listCache.records.slice(0, want);
}

/**
 * 读取单条战报全文。
 * @param id 形如 "2026-09-05/record-1788598551352-efa8.json"
 * @returns 战报对象; 不存在/非法/损坏时返回 null
 */
export function readGameRecord(id: unknown): Record<string, unknown> | null {
  if (!RECORDS_ENABLED || typeof id !== 'string') return null;
  const [day, file] = id.split('/');
  // 双重校验: 段格式白名单 + 解析后确认仍在 RECORDS_ROOT 内
  if (!day || !file || !RECORD_DAY_RE.test(day) || !RECORD_FILE_RE.test(file)) return null;
  const filePath = path.resolve(RECORDS_ROOT, day, file);
  const rel = path.relative(RECORDS_ROOT, filePath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

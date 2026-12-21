// ============================================================
// test/core-harness.ts — GameCore 单元测试装配 (非测试文件)
// ------------------------------------------------------------
// GameCore 的全部 I/O 经 GameHost 注入; 这里提供一份纯内存 host:
// 广播/点对点/定时器/计分全部记录到数组, 测试直接读权威字段断言。
// 定时器不会自动触发 (回调只入队), 用例同步驱动流程, 不依赖真实时钟。
// ============================================================
import { GameCore, type GameHost, type GameTiming } from '../../lib/game-core.ts';
import { PHASE, MSG, DICE_ORDER } from '../../public/proto/protocol.mjs';
import type { Tile } from '../../lib/mahjong.ts';
import type { SelfOptions } from '../../lib/self-options.ts';

export interface Harness {
  core: GameCore;
  /** 组装好的 GameHost (测试可覆写 calcScore 等可选注入点, 如 RULE-08 异常演练) */
  host: GameHost;
  /** 广播消息 (按发送顺序) */
  broadcasts: Array<Record<string, unknown>>;
  /** 点对点消息: seat → 消息 */
  sent: Array<{ seat: number; msg: Record<string, unknown> }>;
  /** 认领邀请 */
  claimOffers: Array<{ seat: number; tile: Tile; fromSeat: number; options: string[]; deadline: number }>;
  /** 自摸可操作项下发 */
  selfOffers: Array<{ seat: number; opts: SelfOptions; deadline: number }>;
  /** 已入座座位 (默认全 true) */
  occupied: boolean[];
  /** 各家累计分 */
  scores: number[];
  /** 入队的定时器回调 (测试按需手动执行) */
  timers: Array<{ fn: () => void; ms: number }>;
  /** 按 type 过滤广播 */
  ofType(type: string): Array<Record<string, unknown>>;
  /** 清理入队定时器 (避免跨用例串扰) */
  clearTimers(): void;
}

export const TILE = (id: number, type: string, value: number | string): Tile =>
  ({ id, type, value }) as unknown as Tile;

const TIMING: GameTiming = {
  diceAnim: 0,
  claimWindow: 0,
  turnDelay: 0,
  dealStep: 0,
  dealStepFast: 0,
  turnTimeout: 60_000,
};

export function createHarness(): Harness {
  const h: Harness = {
    core: null as unknown as GameCore,
    host: null as unknown as GameHost,
    broadcasts: [],
    sent: [],
    claimOffers: [],
    selfOffers: [],
    occupied: [true, true, true, true],
    scores: [0, 0, 0, 0],
    timers: [],
    ofType(type: string) {
      return h.broadcasts.filter((m) => m.type === type);
    },
    clearTimers() {
      h.timers.length = 0;
    },
  };

  const host: GameHost = {
    proto: { PHASE, MSG: MSG as Record<string, string>, DICE_ORDER },
    timing: TIMING,
    testMode: true,
    isOccupied: (seat) => !!h.occupied[seat],
    seatName: (seat) => `S${seat}`,
    getScore: (seat) => h.scores[seat] ?? 0,
    addScore: (seat, delta) => {
      h.scores[seat] = (h.scores[seat] ?? 0) + delta;
    },
    getDealerWins: () => 0,
    addDealerWin: () => {},
    clearDealerWins: () => {},
    broadcast: (msg) => {
      h.broadcasts.push(msg as Record<string, unknown>);
    },
    broadcastRoom: () => {},
    sendToSeat: (seat, msg) => {
      h.sent.push({ seat, msg: msg as Record<string, unknown> });
    },
    sendTileToAll: (_ownerSeat, build) => {
      h.broadcasts.push(build(true) as Record<string, unknown>);
      h.broadcasts.push(build(false) as Record<string, unknown>);
    },
    offerClaim: (seat, tile, fromSeat, options, deadline) => {
      h.claimOffers.push({ seat, tile, fromSeat, options, deadline });
    },
    offerSelfOptions: (seat, opts, deadline) => {
      h.selfOffers.push({ seat, opts, deadline: deadline ?? 0 });
    },
    schedule: (fn, ms) => {
      h.timers.push({ fn, ms });
      return { scheduled: true };
    },
    cancel: () => {},
    clearAutoTimers: () => {},
    scheduleActionTimer: () => {},
    scheduleDiceTimer: () => {},
    scheduleDealTimer: () => {},
    log: () => {},
  };

  h.core = new GameCore(host);
  h.host = host;
  return h;
}

/** 把牌墙末尾 (杠后摸牌位) 换成指定牌, 让补牌结果可预期 */
export function setBackTile(core: GameCore, tile: Tile): void {
  core.deck[core.backCursor] = tile;
}

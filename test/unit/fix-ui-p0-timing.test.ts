// ============================================================
// fix-ui-p0-timing.test.ts — P0-FIX-02 (UI-01/UI-05) 纯倒计时逻辑回归
// ------------------------------------------------------------
// 覆盖: remainingMs 单调锚定 vs 本机墙钟偏快/偏慢、旧 deadline 兼容回退、
// 0/负数/非法值、重连字段映射与“不把自摸选项重置为 60s”。
// 不依赖浏览器 / DOM, 可在当前 Node 环境直接运行。
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  anchorDeadline,
  countdownPercent,
  displaySeconds,
  firstRemainingMs,
  legacyRemainingMs,
  readRemainingMs,
  reconnectClaimRemaining,
  reconnectSelfOptionsRemaining,
  reconnectTurnRemaining,
  remainingUntil,
} from '../../public/src/core/timing.ts';

test('UI-01: remainingMs 用单调时钟锚定, Date.now 偏快/偏慢 ±20s 都不影响', () => {
  const realNow = Date.now;
  try {
    // 客户端钟快 20s: 旧算法 deadline-Date.now() 会立即 <=0; 新算法只看 remainingMs
    Date.now = () => realNow() + 20_000;
    const fast = anchorDeadline({ remainingMs: 8000 }, 1000);
    assert.equal(fast, 9000);
    assert.equal(remainingUntil(fast, 1000), 8000);
    assert.equal(displaySeconds(remainingUntil(fast, 1000)), 8);

    // 客户端钟慢 20s: 旧算法过期仍显示; 新算法仍按 remainingMs 正常走 8s
    Date.now = () => realNow() - 20_000;
    const slow = anchorDeadline({ remainingMs: 8000 }, 1000);
    assert.equal(slow, 9000);
    assert.equal(remainingUntil(slow, 1000), 8000);
  } finally {
    Date.now = realNow;
  }
});

test('UI-01: remainingMs 优先于旧 deadline (即使墙钟偏移或 deadline 已过)', () => {
  // deadline 已过期很久, 但服务端明确说剩余 5s → 仍以 remainingMs 为准
  const a = anchorDeadline({ remainingMs: 5000, deadline: 10_000 }, 1000, 999_999);
  assert.equal(a, 6000);
  // 时钟慢 20s 让旧 deadline 看起来还剩 28s → remainingMs 仍应是 5s
  assert.equal(anchorDeadline({ remainingMs: 5000, deadline: 30_000 }, 1000, 1000), 6000);
});

test('UI-01 兼容回退: 只有缺 remainingMs 时才用 deadline-Date.now', () => {
  assert.equal(anchorDeadline({ deadline: 90_000 }, 1000, 80_000), 11_000);
  assert.equal(anchorDeadline({ deadline: 90_000 }, 1000, 100_000), 1000, '过期旧 deadline 钳到 0');
  assert.equal(anchorDeadline({ deadline: 0 }, 1000, 1000), null, 'deadline=0 是旧协议“无超时”');
  assert.equal(anchorDeadline({}, 1000, 1000), null);
  assert.equal(anchorDeadline(null, 1000, 1000), null);
  assert.equal(legacyRemainingMs(10_000, 5000), 5000);
  assert.equal(legacyRemainingMs(0, 5000), null);
});

test('UI-01: 0 是合法 remainingMs (已到期), 与缺失字段区分', () => {
  assert.equal(readRemainingMs(0), 0);
  assert.equal(readRemainingMs(-5), 0, '负数钳到 0');
  assert.equal(readRemainingMs(NaN), undefined);
  assert.equal(readRemainingMs(Infinity), undefined);
  assert.equal(readRemainingMs('8000'), undefined);
  assert.equal(readRemainingMs(null), undefined);
  assert.equal(readRemainingMs(undefined), undefined);
  assert.equal(anchorDeadline({ remainingMs: 0, deadline: 999_999 }, 1000), 1000);
  assert.equal(displaySeconds(0), 0);
  assert.equal(displaySeconds(null), null);
});

test('UI-01: 显示秒数向上取整 / 进度百分比钳制', () => {
  assert.equal(displaySeconds(8000), 8);
  assert.equal(displaySeconds(7999), 8);
  assert.equal(displaySeconds(1), 1);
  assert.equal(displaySeconds(-10), 0);
  assert.equal(countdownPercent(30_000, 60_000), 50);
  assert.equal(countdownPercent(0, 60_000), 0);
  assert.equal(countdownPercent(90_000, 60_000), 100);
  assert.equal(countdownPercent(null, 60_000), 0);
  assert.equal(countdownPercent(1000, 0), 0);
});

test('UI-05: RECONNECT_STATE 字段映射 (claimOffer.remainingMs / turnRemainingMs / selfOptionsRemainingMs)', () => {
  assert.equal(reconnectClaimRemaining({ remainingMs: 3200 }), 3200);
  assert.equal(reconnectClaimRemaining(null), undefined);
  assert.equal(reconnectTurnRemaining({ turnRemainingMs: 17_432 }), 17_432);
  assert.equal(reconnectTurnRemaining({ turnRemainingMs: null }), undefined, '认领窗/未就绪 null → 不编造 60s');
  assert.equal(reconnectTurnRemaining({}), undefined);
  assert.equal(reconnectTurnRemaining({ turnRemainingMs: -1 }), 0);
  assert.equal(reconnectSelfOptionsRemaining({ selfOptionsRemainingMs: 12_000, turnRemainingMs: 11_000 }), 12_000);
  assert.equal(reconnectSelfOptionsRemaining({ selfOptionsRemainingMs: null, turnRemainingMs: 11_000 }), 11_000);
  assert.equal(reconnectSelfOptionsRemaining({ selfOptionsRemainingMs: null, turnRemainingMs: null }), undefined);
  assert.equal(firstRemainingMs(undefined, null, 'x', 2500, 9000), 2500);
});

test('UI-05: 重连 17.4s 自摸选项按剩余时间恢复, 不重置为满 60s 且不受钟偏影响', () => {
  const mono = 50_000;
  const payload = { selfOptionsRemainingMs: 17_400, turnRemainingMs: 17_400 };
  const rem = reconnectSelfOptionsRemaining(payload);
  assert.equal(rem, 17_400);
  const anchor = anchorDeadline({ remainingMs: rem }, mono, 123_456_789);
  assert.equal(remainingUntil(anchor, mono), 17_400);
  assert.notEqual(remainingUntil(anchor, mono), 60_000);
  assert.equal(displaySeconds(remainingUntil(anchor, mono)), 18);
  // 认领窗重连: 使用 claimOffer.remainingMs, 旧 deadline 不应主导
  const claimRem = reconnectClaimRemaining({ remainingMs: 3200, deadline: 1 });
  assert.equal(anchorDeadline({ remainingMs: claimRem, deadline: 1 }, mono, mono), mono + 3200);
});

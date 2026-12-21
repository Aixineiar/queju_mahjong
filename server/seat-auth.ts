// ============================================================
// server/seat-auth.ts — 座位令牌鉴权
// ============================================================
// 占座时发放随机 seatToken (见 security.ts generateSeatToken), 此后
// 重连/刷新必须携带正确 token, 防止同名玩家被他人踢下线。
// 例外: token 发放后 SEAT_TOKEN_GRACE_MS 内、且座位当前无存活连接时
// 允许无 token —— WELCOME (携带 token) 可能在玩家断线前未送达, 无宽限期
// 会把玩家永久锁在座位外。宽限分支必须要求座位无存活连接: TCP 保证
// 在途消息可靠送达, "连接活着但 WELCOME 丢了"不成立; 若不对在线座位
// 收紧, 原玩家入座后 3 秒内任何同名者可无 token 走 joinRefresh 直接踢座。
// ------------------------------------------------------------
import { logger } from './logger.ts';
import { safeEqual } from './security.ts';
import type { Seat } from './types.ts';

/** token 发放后的无 token 宽限期 (ms) */
export const SEAT_TOKEN_GRACE_MS = 3000;

/**
 * 校验重连/刷新请求携带的 seatToken。
 * 已发过 token 时必须匹配; 未携带但在宽限期内且座位无存活连接时放行
 * (防 WELCOME 丢失死锁)。
 */
export function seatTokenMatches(seat: Seat, incomingToken: string | undefined): boolean {
  if (!seat.seatToken) return true;
  if (!incomingToken && !seat.ws && Date.now() - (seat.tokenIssuedAt || 0) < SEAT_TOKEN_GRACE_MS) {
    logger.info('security', '宽限期内允许无 token 重连 (座位无存活连接)', { name: seat.name });
    return true;
  }
  return safeEqual(incomingToken, seat.seatToken);
}

// ============================================================
// server/seat-auth.ts — 座位令牌鉴权
// ============================================================
// 占座时发放随机 seatToken (见 security.ts generateSeatToken), 此后
// 重连/刷新必须携带正确 token, 防止同名玩家被他人踢下线。
// 例外: token 发放后 SEAT_TOKEN_GRACE_MS 内允许无 token ——
// WELCOME (携带 token) 可能丢失, 无宽限期会把玩家永久锁在座位外。
// ------------------------------------------------------------
import { logger } from './logger.ts';
import type { Seat } from './types.ts';

/** token 发放后的无 token 宽限期 (ms) */
export const SEAT_TOKEN_GRACE_MS = 3000;

/**
 * 校验重连/刷新请求携带的 seatToken。
 * 已发过 token 时必须匹配; 未携带但在宽限期内放行 (防 WELCOME 丢失死锁)。
 */
export function seatTokenMatches(seat: Seat, incomingToken: string | undefined): boolean {
  if (!seat.seatToken) return true;
  if (!incomingToken && Date.now() - (seat.tokenIssuedAt || 0) < SEAT_TOKEN_GRACE_MS) {
    logger.info('security', '宽限期内允许无 token 重连', { name: seat.name });
    return true;
  }
  return incomingToken === seat.seatToken;
}

/** Session rules (spec "Security": 8-hour expiry, 30-minute idle timeout). */

/** A session ends 30 minutes after its last use (Better Auth sliding expiry). */
export const IDLE_TIMEOUT_SECONDS = 30 * 60;

/** ...and 8 hours after sign-in, however active it is. */
export const MAX_SESSION_AGE_SECONDS = 8 * 60 * 60;

export function isPastMaxAge(createdAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - createdAt.getTime() >= MAX_SESSION_AGE_SECONDS * 1000;
}

import { Ratelimit } from '@upstash/ratelimit';
import { getEnv } from '@/lib/env';
import { tooManyRequests } from '@/lib/errors';
import { getRedis } from '@/lib/redis';
import { clientIp } from '@/lib/request';
import { ipKey } from '@/server/events/rate-limit';
import { log } from '@/lib/log';

/**
 * Limits on the public admin endpoints (accept invite, request reset, reset password):
 * - 10 requests per minute per IP (HMAC of the IP; the IP itself is never stored);
 * - password-reset emails: 3 per hour per address (HMAC of the email), so nobody can flood an
 *   admin's inbox. Over that the endpoint still answers 200 but sends nothing.
 * Fails open (Redis down → allowed): tokens are 256-bit, so guessing isn't the risk.
 */
export const PUBLIC_AUTH_PER_MINUTE = 10;
export const RESET_EMAILS_PER_HOUR = 3;

export type PublicAuthLimits = {
  /** Throws 429 when the IP is over its limit. */
  checkIp(req: Request): Promise<void>;
  /** false = don't send another reset email to this address now. */
  allowResetEmail(email: string): Promise<boolean>;
};

export function createPublicAuthLimits(
  check: (bucket: 'ip' | 'email', key: string) => Promise<boolean>,
  secret: string,
): PublicAuthLimits {
  const safe = async (bucket: 'ip' | 'email', key: string) => {
    try {
      return await check(bucket, key);
    } catch (error) {
      log.error('[auth] rate limiter unavailable; allowing', error);
      return true;
    }
  };
  return {
    async checkIp(req) {
      const ip = clientIp(req.headers);
      if (ip && !(await safe('ip', ipKey(ip, secret)))) throw tooManyRequests();
    },
    allowResetEmail: (email) => safe('email', ipKey(email.trim().toLowerCase(), secret)),
  };
}

let limits: PublicAuthLimits | undefined;

export function getPublicAuthLimits(): PublicAuthLimits {
  if (limits) return limits;
  const redis = getRedis();
  const common = { redis, ephemeralCache: new Map(), timeout: 1000, analytics: false };
  const perIp = new Ratelimit({
    ...common,
    limiter: Ratelimit.slidingWindow(PUBLIC_AUTH_PER_MINUTE, '1 m'),
    prefix: 'rl:admin-public',
  });
  const perEmail = new Ratelimit({
    ...common,
    ephemeralCache: false,
    limiter: Ratelimit.slidingWindow(RESET_EMAILS_PER_HOUR, '1 h'),
    prefix: 'rl:admin-reset-email',
  });
  limits = createPublicAuthLimits(
    async (bucket, key) => (await (bucket === 'ip' ? perIp : perEmail).limit(key)).success,
    getEnv().BETTER_AUTH_SECRET,
  );
  return limits;
}

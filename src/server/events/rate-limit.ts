import { createHmac } from 'node:crypto';
import { Ratelimit } from '@upstash/ratelimit';
import { getEnv } from '@/lib/env';
import { getRedis } from '@/lib/redis';
import { clientIp } from '@/lib/request';
import { log } from '@/lib/log';

/**
 * 60 requests per minute per IP (sliding window) on the event endpoints.
 *
 * - The IP is never stored: the limiter key is an HMAC of it (keyed with BETTER_AUTH_SECRET).
 * - Fails open: if Redis is slow (> 1 s) or down, the request is allowed. Counting must never
 *   get in the way of sharing.
 * - An in-memory cache remembers blocked keys inside a warm function, so an abusive client
 *   costs no Redis commands until its window resets.
 * - Load tests (k6) send `x-load-test-token: $LOAD_TEST_TOKEN`; honoured only outside
 *   production (VERCEL_ENV !== "production").
 */
export const EVENTS_PER_MINUTE = 60;

export interface Limiter {
  /** true = allowed. Never throws. */
  allow(req: Request): Promise<boolean>;
}

export function ipKey(ip: string, secret: string): string {
  return createHmac('sha256', secret).update(ip).digest('base64url').slice(0, 22);
}

export function createLimiter(
  check: (key: string) => Promise<boolean>,
  opts: {
    secret: string;
    bypassToken?: string;
    production: boolean;
  },
): Limiter {
  return {
    async allow(req) {
      if (
        opts.bypassToken &&
        !opts.production &&
        req.headers.get('x-load-test-token') === opts.bypassToken
      ) {
        return true;
      }
      const ip = clientIp(req.headers);
      if (!ip) return true; // nothing to key on (not on Vercel); don't punish everyone together
      try {
        return await check(ipKey(ip, opts.secret));
      } catch (error) {
        log.error('[events] rate limiter unavailable; allowing', error);
        return true;
      }
    },
  };
}

let limiter: Limiter | undefined;

export function getEventLimiter(): Limiter {
  if (limiter) return limiter;
  const env = getEnv();
  const ratelimit = new Ratelimit({
    redis: getRedis(),
    limiter: Ratelimit.slidingWindow(EVENTS_PER_MINUTE, '1 m'),
    prefix: 'rl:events',
    ephemeralCache: new Map(),
    timeout: 1000,
    analytics: false,
  });
  limiter = createLimiter(async (key) => (await ratelimit.limit(key)).success, {
    secret: env.BETTER_AUTH_SECRET,
    bypassToken: env.LOAD_TEST_TOKEN,
    production: env.VERCEL_ENV === 'production',
  });
  return limiter;
}

import type { KeyValueStore } from '@/lib/redis';
import { log } from '@/lib/log';

/**
 * Better Auth rate-limit storage backed by Redis, so limits are shared by every serverless
 * instance. Fixed window: INCR the key, set its expiry on the first hit.
 * Fails open: if Redis is unreachable, the request is allowed (sign-in must keep working;
 * the account lockout and 2FA lockout still apply).
 */
export function createRedisRateLimitStorage(store: KeyValueStore) {
  return {
    async consume(key: string, rule: { window: number; max: number }) {
      const redisKey = `auth:rl:${key}`;
      try {
        const count = await store.incr(redisKey);
        if (count === 1) await store.expire(redisKey, rule.window);
        if (count <= rule.max) return { allowed: true, retryAfter: null };
        const ttl = await store.ttl(redisKey);
        return { allowed: false, retryAfter: ttl > 0 ? ttl : rule.window };
      } catch (error) {
        log.error('[auth] rate limit storage unavailable; allowing request', error);
        return { allowed: true, retryAfter: null };
      }
    },
  };
}

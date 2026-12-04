import { createHash } from 'node:crypto';
import type { KeyValueStore } from '@/lib/redis';

/**
 * Account lockout: after MAX_FAILURES failed sign-ins for an email within the window, the
 * account is locked for LOCK_SECONDS. Counted in Redis so it holds across every serverless
 * instance. Keys use a hash of the email, so Redis never holds addresses in plain text.
 */
export const MAX_FAILURES = 5;
export const LOCK_SECONDS = 15 * 60;
/** Failures older than this are forgotten. */
export const FAILURE_WINDOW_SECONDS = 15 * 60;

const emailKey = (email: string) =>
  createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 32);

const failKey = (email: string) => `auth:fail:${emailKey(email)}`;
const lockKey = (email: string) => `auth:lock:${emailKey(email)}`;

export type LockStatus = { locked: false } | { locked: true; retryAfterSeconds: number };

export function createLockout(store: KeyValueStore) {
  return {
    async status(email: string): Promise<LockStatus> {
      const ttl = await store.ttl(lockKey(email));
      // ttl: -2 = no key, -1 = key without expiry (shouldn't happen; treat as full lock)
      if (ttl === -2) return { locked: false };
      return { locked: true, retryAfterSeconds: ttl > 0 ? ttl : LOCK_SECONDS };
    },

    /** Record a failed attempt. Returns true if this failure locked the account. */
    async recordFailure(email: string): Promise<boolean> {
      const key = failKey(email);
      const count = await store.incr(key);
      if (count === 1) await store.expire(key, FAILURE_WINDOW_SECONDS);
      if (count >= MAX_FAILURES) {
        await store.set(lockKey(email), '1', { ex: LOCK_SECONDS });
        await store.del(key);
        return true;
      }
      return false;
    },

    /** Successful sign-in: forget earlier failures. */
    async recordSuccess(email: string): Promise<void> {
      await store.del(failKey(email));
    },

    /** Manual unlock (e.g. a super admin helping a colleague, Module 11). */
    async unlock(email: string): Promise<void> {
      await store.del(failKey(email), lockKey(email));
    },
  };
}

export type Lockout = ReturnType<typeof createLockout>;

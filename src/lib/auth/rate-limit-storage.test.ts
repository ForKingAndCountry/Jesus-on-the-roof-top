import { describe, expect, it, vi } from 'vitest';
import type { KeyValueStore } from '@/lib/redis';
import { createMemoryStore } from '@/lib/testing/memory-store';
import { createRedisRateLimitStorage } from './rate-limit-storage';

describe('Redis rate-limit storage for Better Auth', () => {
  it('allows up to max requests per window, then refuses with retryAfter', async () => {
    let now = 0;
    const storage = createRedisRateLimitStorage(createMemoryStore(() => now));
    const rule = { window: 60, max: 3 };
    for (let i = 0; i < 3; i++)
      expect((await storage.consume('ip:/sign-in', rule)).allowed).toBe(true);
    expect(await storage.consume('ip:/sign-in', rule)).toEqual({ allowed: false, retryAfter: 60 });
    now += 60_000;
    expect((await storage.consume('ip:/sign-in', rule)).allowed).toBe(true);
  });

  it('keeps separate counts per key', async () => {
    const storage = createRedisRateLimitStorage(createMemoryStore());
    const rule = { window: 60, max: 1 };
    expect((await storage.consume('a', rule)).allowed).toBe(true);
    expect((await storage.consume('b', rule)).allowed).toBe(true);
    expect((await storage.consume('a', rule)).allowed).toBe(false);
  });

  it('fails open when Redis is down', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = {
      incr: async () => {
        throw new Error('down');
      },
    } as unknown as KeyValueStore;
    const storage = createRedisRateLimitStorage(broken);
    expect(await storage.consume('a', { window: 60, max: 1 })).toEqual({
      allowed: true,
      retryAfter: null,
    });
  });
});

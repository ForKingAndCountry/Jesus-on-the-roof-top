import type { KeyValueStore } from '@/lib/redis';

/** In-memory stand-in for Upstash Redis in unit tests, with a controllable clock. */
export function createMemoryStore(now: () => number = Date.now): KeyValueStore & {
  dump(): Record<string, string>;
} {
  const data = new Map<string, { value: string; expiresAt?: number }>();

  const live = (key: string) => {
    const entry = data.get(key);
    if (entry?.expiresAt !== undefined && entry.expiresAt <= now()) {
      data.delete(key);
      return undefined;
    }
    return entry;
  };

  return {
    async get<T = string>(key: string) {
      return (live(key)?.value ?? null) as T | null;
    },
    async set(key, value, opts) {
      data.set(key, {
        value: String(value),
        expiresAt: opts?.ex ? now() + opts.ex * 1000 : undefined,
      });
      return 'OK';
    },
    async incr(key) {
      const entry = live(key);
      const next = Number(entry?.value ?? 0) + 1;
      data.set(key, { value: String(next), expiresAt: entry?.expiresAt });
      return next;
    },
    async expire(key, seconds) {
      const entry = live(key);
      if (!entry) return 0;
      entry.expiresAt = now() + seconds * 1000;
      return 1;
    },
    async ttl(key) {
      const entry = live(key);
      if (!entry) return -2;
      if (entry.expiresAt === undefined) return -1;
      return Math.ceil((entry.expiresAt - now()) / 1000);
    },
    async del(...keys) {
      let n = 0;
      for (const k of keys) if (data.delete(k)) n++;
      return n;
    },
    dump() {
      return Object.fromEntries(
        [...data.keys()].filter((k) => live(k)).map((k) => [k, data.get(k)!.value]),
      );
    },
  };
}

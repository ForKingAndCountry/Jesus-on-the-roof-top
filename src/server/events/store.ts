import type { Redis } from '@upstash/redis';

/**
 * The Redis side of event ingestion, behind a small interface (tests use the in-memory one).
 *
 * record() sends everything for one request in ONE pipeline (one HTTP call to Upstash):
 * counters, unique-visitor sketches, the raw events for Postgres, and an attempt to take the
 * flush lock. Its result says whether this request won the lock and should flush.
 */
export type RecordOps = {
  /** HINCRBY key field by. */
  hincr: [key: string, field: string, by: number][];
  /** EXPIRE key seconds. */
  expire: [key: string, seconds: number][];
  /** PFADD key ...members (HyperLogLog: approximate unique counts). */
  pfadd: [key: string, members: string[]][];
  /** RPUSH queue ...events (JSON). */
  push: { key: string; values: string[] } | null;
  /** SET key token NX EX seconds. */
  lock: { key: string; token: string; seconds: number } | null;
};

export interface EventStore {
  record(ops: RecordOps): Promise<{ locked: boolean }>;
  /** LPOP key count: removes and returns up to `count` raw events (atomic). */
  pop(key: string, count: number): Promise<string[]>;
  /** Puts events back (after a failed insert). */
  pushBack(key: string, values: string[]): Promise<void>;
  /** SET key token NX EX seconds (used by the reconcile job). */
  tryLock(key: string, token: string, seconds: number): Promise<boolean>;
  /** LRANGE key 0 max-1: reads queued events without removing them (Module 10 live stats). */
  peek(key: string, max: number): Promise<string[]>;
}

/** Number of Redis commands record() will send (for the budget in docs/events.md). */
export const commandCount = (ops: RecordOps) =>
  ops.hincr.length + ops.expire.length + ops.pfadd.length + (ops.push ? 1 : 0) + (ops.lock ? 1 : 0);

/** Upstash returns stored JSON already parsed (automatic deserialization): normalise to text. */
const asText = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

export function createUpstashEventStore(redis: Redis): EventStore {
  return {
    async record(ops) {
      const p = redis.pipeline();
      for (const [key, field, by] of ops.hincr) p.hincrby(key, field, by);
      for (const [key, seconds] of ops.expire) p.expire(key, seconds);
      for (const [key, members] of ops.pfadd) {
        const [first, ...rest] = members;
        if (first !== undefined) p.pfadd(key, first, ...rest);
      }
      if (ops.push && ops.push.values.length) p.rpush(ops.push.key, ...ops.push.values);
      if (ops.lock) p.set(ops.lock.key, ops.lock.token, { nx: true, ex: ops.lock.seconds });
      if (commandCount(ops) === 0) return { locked: false };
      const results = await p.exec();
      return { locked: ops.lock ? results.at(-1) === 'OK' : false };
    },
    async pop(key, count) {
      const popped = await redis.lpop<unknown[]>(key, count);
      return (popped ?? []).map(asText);
    },
    async pushBack(key, values) {
      if (values.length) await redis.rpush(key, ...values);
    },
    async tryLock(key, token, seconds) {
      return (await redis.set(key, token, { nx: true, ex: seconds })) === 'OK';
    },
    async peek(key, max) {
      return ((await redis.lrange<unknown>(key, 0, max - 1)) ?? []).map(asText);
    },
  };
}

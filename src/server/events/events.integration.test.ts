/**
 * Event ingestion against the real services:
 * - Upstash Redis (own key prefix, deleted afterwards): one pipeline, counters, HyperLogLog,
 *   queue, flush lock, overlapping flushes with real LPOP, the real sliding-window limiter;
 * - Neon: the bulk insert stores each event exactly once, even when a batch is inserted twice.
 * Each part is skipped when its credentials are missing.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainQueue, insertBatch, type InsertBatch } from './flush';
import { keys, toOps, type QueuedEvent } from './ingest';
import { createUpstashEventStore } from './store';

const hasRedis = Boolean(process.env.UPSTASH_REDIS_REST_URL?.trim());
const hasDb = Boolean(process.env.DATABASE_URL?.trim());
const suffix = randomUUID().slice(0, 8);
const prefix = `test:${suffix}:`;
const now = new Date();
const anon = randomUUID();

const visit = (i: number, mob = `mob-${suffix}`): QueuedEvent => ({
  k: 'visit',
  d: {
    id: randomUUID(),
    campaignId: null,
    mobilisationId: mob,
    variantId: null,
    state: 'live',
    referrer: null,
    inAppBrowser: false,
    countryCode: 'NG',
    deviceType: 'phone',
    osFamily: 'Android',
    anonDeviceId: i % 2 ? anon : randomUUID(),
    createdAt: now.toISOString(),
  },
});

describe.skipIf(!hasRedis)('events on Upstash Redis', { timeout: 120_000 }, () => {
  let redis: import('@upstash/redis').Redis;

  beforeAll(async () => {
    const { Redis } = await import('@upstash/redis');
    redis = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL!,
      token: process.env.UPSTASH_REDIS_REST_TOKEN!,
    });
  });

  afterAll(async () => {
    if (!redis) return;
    let cursor = '0';
    do {
      const [next, found] = await redis.scan(cursor, { match: `${prefix}*`, count: 1000 });
      if (found.length) await redis.del(...found);
      cursor = String(next);
    } while (cursor !== '0');
    const rl = await redis.scan(0, { match: `rl:test-${suffix}*`, count: 1000 });
    if (rl[1].length) await redis.del(...rl[1]);
  });

  it('one pipeline: counters, unique visitors, queue, and the flush lock (first caller only)', async () => {
    const store = createUpstashEventStore(redis);
    const events = Array.from({ length: 6 }, (_, i) => visit(i));
    const k = keys(prefix);

    const first = await store.record(toOps(events, now, prefix, 'token-a'));
    const second = await store.record(toOps(events.slice(0, 1), now, prefix, 'token-b'));
    expect([first.locked, second.locked]).toEqual([true, false]);

    expect(await redis.hget(k.bucket(`mob-${suffix}`, now), 'visits')).toBe(7);
    expect(await redis.pfcount(k.visitors(`mob-${suffix}`))).toBe(4); // anon + 3 others
    expect(await redis.llen(k.queue)).toBe(7);
    expect(await redis.ttl(k.bucket(`mob-${suffix}`, now))).toBeGreaterThan(7 * 24 * 3600);
    expect(await redis.ttl(k.lock)).toBeGreaterThan(0);
  });

  it('two overlapping flushes with real LPOP: each event handed out exactly once', async () => {
    const store = createUpstashEventStore(redis);
    const k = keys(prefix);
    await redis.del(k.queue);
    const all = Array.from({ length: 2500 }, (_, i) => visit(i));
    for (let i = 0; i < all.length; i += 500) {
      await store.pushBack(
        k.queue,
        all.slice(i, i + 500).map((e) => JSON.stringify(e)),
      );
    }
    const seen: string[] = [];
    const insert: InsertBatch = async (events) => (
      seen.push(...events.map((e) => e.d.id)),
      events.length
    );
    const [a, b] = await Promise.all([
      drainQueue({ store, insert, prefix }),
      drainQueue({ store, insert, prefix }),
    ]);
    expect(a.popped + b.popped).toBe(2500);
    expect(seen).toHaveLength(2500);
    expect(new Set(seen).size).toBe(2500);
    expect(await redis.llen(k.queue)).toBe(0);
  });

  it('peek (stats) reads the queue without removing anything', async () => {
    const store = createUpstashEventStore(redis);
    const k = keys(`${prefix}peek:`);
    const lines = Array.from({ length: 5 }, (_, i) => JSON.stringify(visit(i)));
    await store.pushBack(k.queue, lines);
    expect(await store.peek(k.queue, 3)).toEqual(lines.slice(0, 3));
    expect(await store.peek(k.queue, 100)).toEqual(lines);
    expect(await redis.llen(k.queue)).toBe(5);
  });

  it('sliding window: the 61st request in a minute is refused', async () => {
    const { Ratelimit } = await import('@upstash/ratelimit');
    const { createLimiter } = await import('./rate-limit');
    const rl = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(60, '1 m'),
      prefix: `rl:test-${suffix}`,
      timeout: 5000,
    });
    const limiter = createLimiter(async (key) => (await rl.limit(key)).success, {
      secret: 'x'.repeat(32),
      production: true,
    });
    const req = () =>
      new Request('http://x', { headers: { 'x-forwarded-for': `203.0.113.${suffix.length}` } });
    // All at once, so they land in one window even on a slow link (sequential calls can cross a
    // minute boundary, where the sliding window rightly weighs the older ones down).
    const results = await Promise.all(Array.from({ length: 61 }, () => limiter.allow(req())));
    expect(results.filter(Boolean)).toHaveLength(60);
  });
});

describe.skipIf(!hasDb)('event rows in Neon', { timeout: 180_000 }, () => {
  const mob = `mob-${suffix}`;
  afterAll(async () => {
    const db = (await import('@/lib/db')).getDb();
    await db.visitEvent.deleteMany({ where: { mobilisationId: mob } });
    await db.shareEvent.deleteMany({ where: { mobilisationId: mob } });
    await db.actionEvent.deleteMany({ where: { mobilisationId: mob } });
  }, 180_000);

  it('the same batch inserted twice is stored once (ids + skipDuplicates)', async () => {
    const base = {
      campaignId: null,
      variantId: null,
      countryCode: 'NG',
      deviceType: 'phone' as const,
      osFamily: 'iOS',
      anonDeviceId: anon,
      createdAt: now.toISOString(),
    };
    const batch: QueuedEvent[] = [
      visit(1, mob),
      {
        k: 'share',
        d: {
          ...base,
          id: randomUUID(),
          mobilisationId: mob,
          platformKey: 'whatsapp',
          method: 'native-file',
          outcome: 'started',
        },
      },
      {
        k: 'action',
        d: { ...base, id: randomUUID(), mobilisationId: mob, type: 'cta_click', platformKey: null },
      },
    ];
    expect(await insertBatch(batch)).toBe(3);
    expect(await insertBatch(batch)).toBe(0);
    const db = (await import('@/lib/db')).getDb();
    const counts = await Promise.all([
      db.visitEvent.count({ where: { mobilisationId: mob } }),
      db.shareEvent.count({ where: { mobilisationId: mob } }),
      db.actionEvent.count({ where: { mobilisationId: mob } }),
    ]);
    expect(counts).toEqual([1, 1, 1]);
    const row = await db.shareEvent.findFirstOrThrow({ where: { mobilisationId: mob } });
    expect(row.createdAt.toISOString()).toBe(now.toISOString());
  });
});

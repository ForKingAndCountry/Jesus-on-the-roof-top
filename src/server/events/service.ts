import { randomUUID } from 'node:crypto';
import { getRedis } from '@/lib/redis';
import { cachedPlatforms } from '@/server/public/cached';
import { drainQueue, type FlushResult, type InsertBatch } from './flush';
import {
  buildTaps,
  buildVisits,
  keys,
  toOps,
  type IngestDeps,
  type QueuedEvent,
  type RequestFacts,
} from './ingest';
import type { ShareEventInput, VisitEventInput } from './schemas';
import { createUpstashEventStore, type EventStore } from './store';
import { cachedTarget } from './targets';
import { log } from '@/lib/log';

let store: EventStore | undefined;
const defaultStore = () => (store ??= createUpstashEventStore(getRedis()));

export const defaultIngestDeps = (): IngestDeps & { insert?: InsertBatch } => ({
  target: cachedTarget,
  enabledPlatforms: async () => new Set((await cachedPlatforms()).map((p) => p.key)),
  store: defaultStore(),
  prefix: '',
});

export type IngestResult = {
  recorded: number;
  dropped: number;
  flushed?: FlushResult;
  failed?: string;
};

/**
 * The work done after the 202: resolve, count, queue, and flush if this request won the lock.
 * Never throws (fail open): if Redis or the database is unavailable the events are dropped and
 * logged; the visitor's share is never affected.
 */
export async function ingest(
  kind: 'visit' | 'share',
  events: VisitEventInput[] | ShareEventInput[],
  facts: RequestFacts,
  deps: IngestDeps & { insert?: InsertBatch } = defaultIngestDeps(),
): Promise<IngestResult> {
  let rows: QueuedEvent[];
  try {
    rows =
      kind === 'visit'
        ? await buildVisits(events as VisitEventInput[], facts, deps)
        : await buildTaps(events as ShareEventInput[], facts, deps);
  } catch (error) {
    log.error(`[events] lookup failed; dropped ${events.length} events`, error);
    return { recorded: 0, dropped: events.length, failed: 'lookup' };
  }
  const dropped = events.length - rows.length;
  if (rows.length === 0) return { recorded: 0, dropped };

  let locked = false;
  try {
    ({ locked } = await deps.store.record(toOps(rows, facts.now, deps.prefix, randomUUID())));
  } catch (error) {
    // Logged, not sent to Sentry: during an outage this is every request (Upstash alerts cover it).
    log.error(`[events] Redis unavailable; dropped ${rows.length} events`, error);
    return { recorded: 0, dropped: events.length, failed: 'redis' };
  }
  const result: IngestResult = { recorded: rows.length, dropped };
  if (locked) {
    result.flushed = await drainQueue({
      store: deps.store,
      insert: deps.insert,
      prefix: deps.prefix,
    });
  }
  return result;
}

/**
 * Flush without a request (the 5-minute reconcile job): takes the same lock, so it doesn't run
 * alongside a request's flush (it would be safe anyway, see flush.ts). Never throws.
 */
export async function flushLeftovers(
  deps: Pick<IngestDeps, 'store' | 'prefix'> & { insert?: InsertBatch } = defaultIngestDeps(),
): Promise<FlushResult | { skipped: 'locked' | 'redis' }> {
  try {
    const got = await deps.store.tryLock(keys(deps.prefix).lock, randomUUID(), 30);
    if (!got) return { skipped: 'locked' };
  } catch (error) {
    log.error('[events] Redis unavailable; flush skipped', error);
    return { skipped: 'redis' };
  }
  return drainQueue({
    store: deps.store,
    insert: deps.insert,
    prefix: deps.prefix,
    budgetMs: 40_000,
  });
}

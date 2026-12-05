import type { Prisma } from '@/generated/prisma/client';
import { getDb } from '@/lib/db';
import { keys, type QueuedEvent } from './ingest';
import type { EventStore } from './store';
import { log } from '@/lib/log';
import { reportError } from '@/lib/monitoring';

/**
 * Moves queued events from Redis to Postgres.
 *
 * Exactly once:
 * - LPOP is atomic, so two flushes running at the same time never get the same events;
 * - every event carries the id it was given at ingestion, and the insert skips ids that already
 *   exist (`skipDuplicates`), so a batch put back after a failed insert, or retried after a
 *   timeout that actually succeeded, is never stored twice.
 * At least once: if the insert fails, the batch is pushed back for the next flush.
 */
export const FLUSH_BATCH = 1000;

export type InsertBatch = (events: QueuedEvent[]) => Promise<number>;

export const insertBatch: InsertBatch = async (events) => {
  const visits: Prisma.VisitEventCreateManyInput[] = [];
  const shares: Prisma.ShareEventCreateManyInput[] = [];
  const actions: Prisma.ActionEventCreateManyInput[] = [];
  for (const e of events) {
    if (e.k === 'visit') visits.push(e.d);
    else if (e.k === 'share') shares.push(e.d);
    else actions.push(e.d);
  }
  const db = getDb();
  const results = await db.$transaction([
    db.visitEvent.createMany({ data: visits, skipDuplicates: true }),
    db.shareEvent.createMany({ data: shares, skipDuplicates: true }),
    db.actionEvent.createMany({ data: actions, skipDuplicates: true }),
  ]);
  return results.reduce((n, r) => n + r.count, 0);
};

function parse(raw: string): QueuedEvent | null {
  try {
    const e = JSON.parse(raw) as QueuedEvent;
    return e && (e.k === 'visit' || e.k === 'share' || e.k === 'action') && e.d?.id ? e : null;
  } catch {
    return null;
  }
}

export type FlushResult = { batches: number; popped: number; inserted: number; error?: string };

/**
 * Drains the queue in batches of FLUSH_BATCH until it's empty, `maxBatches` is reached or the
 * time budget runs out (a serverless function has a time limit). Never throws.
 */
export async function drainQueue(opts: {
  store: EventStore;
  insert?: InsertBatch;
  prefix?: string;
  maxBatches?: number;
  budgetMs?: number;
  now?: () => number;
}): Promise<FlushResult> {
  const { store, insert = insertBatch, prefix = '', maxBatches = 20, budgetMs = 20_000 } = opts;
  const now = opts.now ?? Date.now;
  const deadline = now() + budgetMs;
  const queue = keys(prefix).queue;
  const result: FlushResult = { batches: 0, popped: 0, inserted: 0 };

  while (result.batches < maxBatches && now() < deadline) {
    let raw: string[];
    try {
      raw = await store.pop(queue, FLUSH_BATCH);
    } catch (error) {
      result.error = `pop failed: ${String(error)}`;
      break;
    }
    if (raw.length === 0) break;
    result.batches++;
    result.popped += raw.length;
    const events = raw.map(parse).filter((e): e is QueuedEvent => e !== null);
    try {
      result.inserted += events.length ? await insert(events) : 0;
    } catch (error) {
      result.error = `insert failed: ${String(error)}`;
      try {
        await store.pushBack(queue, raw);
      } catch (pushError) {
        reportError(pushError, {
          scope: 'events',
          extra: { lost: raw.length, reason: 'insert and put-back both failed' },
        });
      }
      break;
    }
  }
  if (result.error) log.error('[events] flush stopped', result.error);
  return result;
}

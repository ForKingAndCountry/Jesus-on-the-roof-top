import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '@/lib/testing/event-store';
import { drainQueue, FLUSH_BATCH, type InsertBatch } from './flush';
import type { QueuedEvent } from './ingest';
import { keys } from './ingest';

/** A fake table with Postgres' "skip duplicates" behaviour, and a little latency. */
function fakeTable(opts: { failTimes?: number; failAfterWrite?: boolean } = {}) {
  const rows = new Map<string, QueuedEvent>();
  let failures = opts.failTimes ?? 0;
  const insert: InsertBatch = async (events) => {
    await new Promise((r) => setTimeout(r, 5));
    let written = 0;
    if (failures > 0 && !opts.failAfterWrite) {
      failures--;
      throw new Error('connection reset');
    }
    for (const e of events) {
      if (!rows.has(e.d.id)) {
        rows.set(e.d.id, e);
        written++;
      }
    }
    if (failures > 0 && opts.failAfterWrite) {
      failures--;
      throw new Error('timeout after commit'); // written, but the caller doesn't know
    }
    return written;
  };
  return { rows, insert };
}

const event = (i: number): string =>
  JSON.stringify({ k: 'visit', d: { id: `id-${i}`, anonDeviceId: 'a', state: 'none' } });

async function fill(store: ReturnType<typeof createMemoryEventStore>, n: number) {
  await store.pushBack(
    keys('').queue,
    Array.from({ length: n }, (_, i) => event(i)),
  );
}

describe('drainQueue', () => {
  it('moves everything in batches of 1,000', async () => {
    const store = createMemoryEventStore();
    await fill(store, 2500);
    const table = fakeTable();
    const r = await drainQueue({ store, insert: table.insert });
    expect(r).toMatchObject({ batches: 3, popped: 2500, inserted: 2500 });
    expect(table.rows.size).toBe(2500);
    expect(store.list(keys('').queue)).toEqual([]);
    expect(FLUSH_BATCH).toBe(1000);
  });

  it('two overlapping flushes: every event stored exactly once', async () => {
    const store = createMemoryEventStore();
    await fill(store, 5000);
    const table = fakeTable();
    const [a, b] = await Promise.all([
      drainQueue({ store, insert: table.insert }),
      drainQueue({ store, insert: table.insert }),
    ]);
    expect(a.popped + b.popped).toBe(5000);
    expect(a.inserted + b.inserted).toBe(5000);
    expect(table.rows.size).toBe(5000);
  });

  it('insert fails: the batch goes back to the queue, and the next flush stores it once', async () => {
    const store = createMemoryEventStore();
    await fill(store, 300);
    const table = fakeTable({ failTimes: 1 });
    const first = await drainQueue({ store, insert: table.insert });
    expect(first.error).toMatch(/insert failed/);
    expect(store.list(keys('').queue)).toHaveLength(300);
    const second = await drainQueue({ store, insert: table.insert });
    expect(second.inserted).toBe(300);
    expect(table.rows.size).toBe(300);
  });

  it('insert committed but reported an error: retried without duplicates (ids + skipDuplicates)', async () => {
    const store = createMemoryEventStore();
    await fill(store, 50);
    const table = fakeTable({ failTimes: 1, failAfterWrite: true });
    await drainQueue({ store, insert: table.insert });
    expect(store.list(keys('').queue)).toHaveLength(50); // put back
    const retry = await drainQueue({ store, insert: table.insert });
    expect(retry.inserted).toBe(0); // all already there
    expect(table.rows.size).toBe(50);
  });

  it('stops at the time budget and leaves the rest for later', async () => {
    const store = createMemoryEventStore();
    await fill(store, 3000);
    let t = 0;
    const r = await drainQueue({
      store,
      insert: async (e) => ((t += 15_000), e.length),
      budgetMs: 20_000,
      now: () => t,
    });
    expect(r.batches).toBe(2);
    expect(store.list(keys('').queue)).toHaveLength(1000);
  });

  it('Redis down: nothing thrown', async () => {
    const store = createMemoryEventStore();
    store.state.down = true;
    const r = await drainQueue({ store, insert: fakeTable().insert });
    expect(r.error).toMatch(/pop failed/);
  });

  it('skips malformed queue entries', async () => {
    const store = createMemoryEventStore();
    await store.pushBack(keys('').queue, ['not json', '{"k":"other"}', event(1)]);
    const table = fakeTable();
    expect((await drainQueue({ store, insert: table.insert })).inserted).toBe(1);
  });
});

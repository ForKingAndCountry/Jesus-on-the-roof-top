import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '@/lib/testing/event-store';
import type { EventTarget, IngestDeps, RequestFacts } from './ingest';
import { keys } from './ingest';
import { flushLeftovers, ingest } from './service';

const now = new Date('2026-12-24T18:07:30.000Z');
const anon = '7f1c2a4e-9b1d-4c3e-8f00-123456789abc';
const facts: RequestFacts = {
  now,
  countryCode: 'GH',
  deviceType: 'phone',
  osFamily: 'iOS',
  inApp: true,
};
const live: EventTarget = {
  id: 'm1',
  slug: 'live',
  campaignId: null,
  status: 'live',
  goLiveAt: new Date(now.getTime() - 60_000),
  endsAt: null,
  variants: [],
};

function setup() {
  const store = createMemoryEventStore();
  const inserted: string[] = [];
  const deps: IngestDeps & { insert: (e: { d: { id: string } }[]) => Promise<number> } = {
    target: async (slug) => (slug === 'live' ? live : null),
    enabledPlatforms: async () => new Set(['whatsapp']),
    store,
    prefix: '',
    insert: async (events) => (inserted.push(...events.map((e) => e.d.id)), events.length),
  };
  return { store, inserted, deps };
}
const share = {
  type: 'share' as const,
  slug: 'live',
  platformKey: 'whatsapp',
  method: 'native-file',
  outcome: 'started' as const,
  anonDeviceId: anon,
};

describe('ingest', () => {
  it('counts, queues, and the request that wins the lock flushes to Postgres', async () => {
    const { store, inserted, deps } = setup();
    const first = await ingest('share', [share, share], facts, deps);
    expect(first).toMatchObject({ recorded: 2, dropped: 0, flushed: { inserted: 2 } });
    expect(inserted).toHaveLength(2);
    expect(store.unique('us:m1')).toBe(1);

    // Lock still held (30 s): the next request only queues.
    const second = await ingest('share', [share], facts, deps);
    expect(second.flushed).toBeUndefined();
    expect(store.list(keys('').queue)).toHaveLength(1);

    // The reconcile job picks up leftovers once the lock is free.
    expect(await flushLeftovers(deps)).toEqual({ skipped: 'locked' });
    store.releaseLocks();
    expect(await flushLeftovers(deps)).toMatchObject({ inserted: 1 });
    expect(inserted).toHaveLength(3);
  });

  it('unknown or non-public mobilisation: accepted earlier, dropped here', async () => {
    const { store, deps } = setup();
    expect(await ingest('share', [{ ...share, slug: 'nope' }], facts, deps)).toEqual({
      recorded: 0,
      dropped: 1,
    });
    expect(store.state.calls).toBe(0); // not even a Redis call
  });

  it('Redis down: fails open (no throw), events dropped and logged', async () => {
    const { store, deps } = setup();
    store.state.down = true;
    const r = await ingest('visit', [{ slug: 'live', anonDeviceId: anon }], facts, deps);
    expect(r).toEqual({ recorded: 0, dropped: 1, failed: 'redis' });
    expect(await flushLeftovers(deps)).toEqual({ skipped: 'redis' });
  });

  it('database down during lookup: fails open too', async () => {
    const { deps } = setup();
    deps.target = async () => {
      throw new Error('db down');
    };
    expect(
      await ingest('visit', [{ slug: 'live', anonDeviceId: anon }], facts, deps),
    ).toMatchObject({ failed: 'lookup' });
  });
});

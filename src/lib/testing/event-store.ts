import type { EventStore, RecordOps } from '@/server/events/store';

/** In-memory EventStore for tests. HyperLogLogs are exact Sets here. `down = true` → errors. */
export function createMemoryEventStore() {
  const hashes = new Map<string, Map<string, number>>();
  const sets = new Map<string, Set<string>>();
  const lists = new Map<string, string[]>();
  const locks = new Map<string, string>();
  const ttls = new Map<string, number>();
  const state = { down: false, calls: 0, commands: 0 };
  const fail = () => {
    if (state.down) throw new Error('Redis unavailable (test)');
  };

  const store: EventStore & {
    state: typeof state;
    hash(key: string): Record<string, number>;
    unique(key: string): number;
    list(key: string): string[];
    ttl(key: string): number | undefined;
    releaseLocks(): void;
  } = {
    state,
    async record(ops: RecordOps) {
      fail();
      state.calls++;
      for (const [key, field, by] of ops.hincr) {
        const h = hashes.get(key) ?? new Map<string, number>();
        h.set(field, (h.get(field) ?? 0) + by);
        hashes.set(key, h);
        state.commands++;
      }
      for (const [key, s] of ops.expire) {
        ttls.set(key, s);
        state.commands++;
      }
      for (const [key, members] of ops.pfadd) {
        const set = sets.get(key) ?? new Set<string>();
        members.forEach((m) => set.add(m));
        sets.set(key, set);
        state.commands++;
      }
      if (ops.push) {
        lists.set(ops.push.key, [...(lists.get(ops.push.key) ?? []), ...ops.push.values]);
        state.commands++;
      }
      let locked = false;
      if (ops.lock) {
        state.commands++;
        if (!locks.has(ops.lock.key)) {
          locks.set(ops.lock.key, ops.lock.token);
          locked = true;
        }
      }
      return { locked };
    },
    async pop(key, count) {
      fail();
      const list = lists.get(key) ?? [];
      const out = list.splice(0, count);
      return out;
    },
    async pushBack(key, values) {
      fail();
      lists.set(key, [...(lists.get(key) ?? []), ...values]);
    },
    async tryLock(key, token) {
      fail();
      if (locks.has(key)) return false;
      locks.set(key, token);
      return true;
    },
    async peek(key, max) {
      fail();
      return (lists.get(key) ?? []).slice(0, max);
    },
    hash: (key) => Object.fromEntries(hashes.get(key) ?? []),
    unique: (key) => sets.get(key)?.size ?? 0,
    list: (key) => [...(lists.get(key) ?? [])],
    ttl: (key) => ttls.get(key),
    releaseLocks: () => locks.clear(),
  };
  return store;
}

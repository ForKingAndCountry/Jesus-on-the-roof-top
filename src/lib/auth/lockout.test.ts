import { describe, expect, it } from 'vitest';
import { createMemoryStore } from '@/lib/testing/memory-store';
import { createLockout, FAILURE_WINDOW_SECONDS, LOCK_SECONDS, MAX_FAILURES } from './lockout';

function setup() {
  let now = Date.UTC(2026, 11, 3, 12);
  const store = createMemoryStore(() => now);
  const lockout = createLockout(store);
  return { lockout, store, advance: (s: number) => (now += s * 1000) };
}

const email = 'Editor@Example.org';

describe('sign-in lockout', () => {
  it('locks after 5 failures, not before', async () => {
    const { lockout } = setup();
    for (let i = 1; i < MAX_FAILURES; i++) {
      expect(await lockout.recordFailure(email)).toBe(false);
      expect((await lockout.status(email)).locked).toBe(false);
    }
    expect(await lockout.recordFailure(email)).toBe(true);
    expect(await lockout.status(email)).toEqual({ locked: true, retryAfterSeconds: LOCK_SECONDS });
  });

  it('unlocks by itself after 15 minutes', async () => {
    const { lockout, advance } = setup();
    for (let i = 0; i < MAX_FAILURES; i++) await lockout.recordFailure(email);
    advance(LOCK_SECONDS - 1);
    expect((await lockout.status(email)).locked).toBe(true);
    advance(1);
    expect((await lockout.status(email)).locked).toBe(false);
  });

  it('treats email case and spaces as the same account', async () => {
    const { lockout } = setup();
    for (let i = 0; i < MAX_FAILURES; i++) await lockout.recordFailure(' editor@example.ORG ');
    expect((await lockout.status(email)).locked).toBe(true);
  });

  it('a successful sign-in clears earlier failures', async () => {
    const { lockout } = setup();
    for (let i = 0; i < MAX_FAILURES - 1; i++) await lockout.recordFailure(email);
    await lockout.recordSuccess(email);
    expect(await lockout.recordFailure(email)).toBe(false);
  });

  it('forgets failures older than the window', async () => {
    const { lockout, advance } = setup();
    for (let i = 0; i < MAX_FAILURES - 1; i++) await lockout.recordFailure(email);
    advance(FAILURE_WINDOW_SECONDS + 1);
    expect(await lockout.recordFailure(email)).toBe(false);
  });

  it('never stores the email address itself in Redis', async () => {
    const { lockout, store } = setup();
    await lockout.recordFailure(email);
    expect(JSON.stringify(store.dump()).toLowerCase()).not.toContain('example.org');
  });

  it('can be unlocked manually', async () => {
    const { lockout } = setup();
    for (let i = 0; i < MAX_FAILURES; i++) await lockout.recordFailure(email);
    await lockout.unlock(email);
    expect((await lockout.status(email)).locked).toBe(false);
  });
});

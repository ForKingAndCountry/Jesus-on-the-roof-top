import { describe, expect, it } from 'vitest';
import { CDN_MAX_AGE, CDN_STALE, NO_STORE, publicCacheControl } from './http-cache';

const now = new Date('2026-12-24T17:59:00.000Z');
const inS = (s: number) => new Date(now.getTime() + s * 1000);

describe('publicCacheControl', () => {
  it('30 s + 30 s stale by default: a lost purge still clears within 60 s', () => {
    expect(publicCacheControl(now)).toBe(
      'public, max-age=0, s-maxage=30, stale-while-revalidate=30',
    );
    expect(CDN_MAX_AGE + CDN_STALE).toBeLessThanOrEqual(60);
  });

  it.each([
    [3600, 'public, max-age=0, s-maxage=30, stale-while-revalidate=30'],
    [45, 'public, max-age=0, s-maxage=30, stale-while-revalidate=15'],
    [20, 'public, max-age=0, s-maxage=20'],
    [1, 'public, max-age=0, s-maxage=1'],
    [0.5, NO_STORE],
    [-5, NO_STORE],
  ])('never outlives the next go-live/end (%s s away)', (seconds, expected) => {
    expect(publicCacheControl(now, inS(seconds))).toBe(expected);
  });
});

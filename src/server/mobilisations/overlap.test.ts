import { describe, expect, it } from 'vitest';
import { findOverlap, targetKey, windowsClash, type Candidate } from './overlap';

const t = (hhmm: string) => new Date(`2026-12-24T${hhmm}:00Z`);
const w = (start: string, end: string | null) => ({
  goLiveAt: t(start),
  endsAt: end ? t(end) : null,
});

describe('windowsClash', () => {
  it.each([
    // [A, B, clash?, why]
    [w('10:00', '11:00'), w('12:00', '13:00'), false, 'separate windows'],
    [w('10:00', '11:00'), w('11:00', '12:00'), false, 'back to back (end is exclusive)'],
    [w('10:00', '11:00'), w('10:30', '12:00'), true, 'B starts inside A'],
    [w('10:00', '12:00'), w('10:30', '11:00'), true, 'B inside A'],
    [w('10:00', '11:00'), w('10:00', '10:30'), true, 'same start'],
    // Open-ended (endsAt null): open until the next one starts.
    [w('10:00', null), w('12:00', '13:00'), false, 'open A is replaced by a later B'],
    [w('10:00', null), w('12:00', null), false, 'two open ones: the later replaces the earlier'],
    [w('10:00', null), w('10:00', null), true, 'two open ones at the same time'],
    [w('10:00', null), w('10:00', '11:00'), true, 'same start, one open'],
    [w('10:00', '12:00'), w('11:00', null), true, "open B starts inside A's promised window"],
    [w('10:00', '11:00'), w('11:00', null), false, 'open B starts as A ends'],
    [w('12:00', null), w('10:00', '11:00'), false, 'open A starts after B ended'],
    [w('11:00', null), w('10:00', '12:00'), true, 'open A would start inside B'],
  ])('%o vs %o → %s (%s)', (a, b, clash) => {
    expect(windowsClash(a, b)).toBe(clash);
    expect(windowsClash(b, a)).toBe(clash); // symmetric
  });
});

describe('findOverlap: only for the same locale/region', () => {
  const m = (id: string, keys: string[], start: string, end: string | null): Candidate => ({
    id,
    keys,
    ...w(start, end),
  });
  const en = targetKey('en', null);
  const enNG = targetKey('en', 'NG');
  const fr = targetKey('fr', null);

  it('keys: region null means all regions, its own key', () => {
    expect(en).toBe('en|*');
    expect(enNG).toBe('en|NG');
  });

  it('different locale or region → no clash even at the same time', () => {
    const a = m('a', [en], '10:00', '11:00');
    expect(findOverlap(a, [m('b', [fr], '10:00', '11:00')])).toBeNull();
    expect(findOverlap(a, [m('b', [enNG], '10:00', '11:00')])).toBeNull();
  });

  it('shared key + clashing window → returns the other mobilisation and the key', () => {
    const a = m('a', [en, fr], '10:00', '11:00');
    const b = m('b', [fr], '10:30', null);
    expect(findOverlap(a, [m('c', [en], '12:00', null), b])).toEqual({ with: b, key: fr });
  });

  it('ignores itself (re-checking an already scheduled one)', () => {
    const a = m('a', [en], '10:00', '11:00');
    expect(findOverlap(a, [a])).toBeNull();
  });
});

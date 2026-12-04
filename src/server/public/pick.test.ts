import { describe, expect, it } from 'vitest';
import { min, record, variant } from '@/lib/testing/public';
import { matchScore, nextTransition, pickCurrent } from './pick';
import { revive } from './repo';

const rows = (...r: ReturnType<typeof record>[]) => r.map(revive);

describe('matchScore (same order as selectVariant)', () => {
  const vs = [
    variant({ locale: 'en', regionCode: null }),
    variant({ locale: 'fr', regionCode: 'CI', isDefault: false }),
    variant({ locale: 'fr', regionCode: null, isDefault: false }),
    variant({ locale: 'pt', regionCode: null, isDefault: false }),
  ];
  it.each([
    ['fr', 'CI', 3],
    ['fr', 'NG', 2],
    ['fr', null, 2],
    ['pt-BR', 'BR', 1],
    ['de', 'DE', 0],
    [null, 'CI', 0],
  ])('%s / %s → %i', (locale, region, score) => {
    expect(matchScore(vs, locale, region)).toBe(score);
  });
});

describe('pickCurrent', () => {
  const now = min(10);

  it('none: nothing scheduled, live or ended', () => {
    expect(pickCurrent([], now)).toEqual({ state: 'none', next: null });
  });

  it('live beats upcoming; the upcoming one becomes `next`', () => {
    const r = rows(record('live', { start: 0 }), record('soon', { start: 60 }));
    const p = pickCurrent(r, now);
    expect(p.state).toBe('live');
    expect(p.state === 'live' && p.mobilisation.slug).toBe('live');
    expect(p.next?.slug).toBe('soon');
  });

  it('a scheduled row is live at its goLiveAt even if the job never ran', () => {
    const r = rows(record('a', { status: 'scheduled', start: 10 }));
    expect(pickCurrent(r, min(9)).state).toBe('upcoming');
    expect(pickCurrent(r, min(10)).state).toBe('live');
  });

  it('variant selection order: locale+region > locale > default', () => {
    const global = record('global', {
      start: 5,
      variants: [variant(), variant({ locale: 'fr', regionCode: null, isDefault: false })],
    });
    const ci = record('ci', {
      start: 0,
      variants: [variant(), variant({ locale: 'fr', regionCode: 'CI', isDefault: false })],
    });
    const r = rows(global, ci);

    const inCI = pickCurrent(r, now, 'fr', 'CI');
    expect(inCI.state === 'live' && [inCI.mobilisation.slug, inCI.variant.regionCode]).toEqual([
      'ci',
      'CI',
    ]);
    const inNG = pickCurrent(r, now, 'fr', 'NG');
    expect(inNG.state === 'live' && [inNG.mobilisation.slug, inNG.variant.locale]).toEqual([
      'global',
      'fr',
    ]);
    // English visitors: both only have the default; the newer one wins.
    const en = pickCurrent(r, now, 'de', null);
    expect(en.state === 'live' && [en.mobilisation.slug, en.variant.isDefault]).toEqual([
      'global',
      true,
    ]);
  });

  it('same score: latest goLiveAt, then highest priority', () => {
    const r = rows(
      record('old', { start: 0, priority: 9 }),
      record('new-low', { start: 5, priority: 0 }),
      record('new-high', { start: 5, priority: 1 }),
    );
    const p = pickCurrent(r, now);
    expect(p.state === 'live' && p.mobilisation.slug).toBe('new-high');
  });

  it('open-ended: replaced once a later one for the same target goes live (then it is past)', () => {
    const r = rows(
      record('open', { start: 0, end: null }),
      record('later', { start: 20, end: 30 }),
    );
    let p = pickCurrent(r, min(15));
    expect(p.state === 'live' && p.mobilisation.slug).toBe('open');
    p = pickCurrent(r, min(25));
    expect(p.state === 'live' && p.mobilisation.slug).toBe('later');
    // After "later" ends, "open" does not come back.
    p = pickCurrent(r, min(35));
    expect(p.state === 'past' && p.mobilisation.slug).toBe('later');
  });

  it('upcoming: the soonest one, and nothing but the row (no variant chosen)', () => {
    const r = rows(record('b', { start: 90 }), record('a', { start: 30 }));
    const p = pickCurrent(r, now);
    expect(p.state).toBe('upcoming');
    expect(p.state === 'upcoming' && [p.mobilisation.slug, p.next?.slug]).toEqual(['a', 'b']);
    expect('variant' in p).toBe(false);
  });

  it('past fallback: the most recent ended one when nothing is live or upcoming', () => {
    const r = rows(
      record('older', { status: 'ended', start: -300, end: -200 }),
      record('recent', { status: 'ended', start: -100, end: -50 }),
      record('over-but-job-late', { status: 'live', start: -40, end: -1 }),
    );
    const p = pickCurrent(r, now);
    expect(p.state === 'past' && p.mobilisation.slug).toBe('over-but-job-late');
  });

  it('hidden statuses are never picked', () => {
    const r = rows(
      record('d', { status: 'draft', start: 0 }),
      record('r', { status: 'in_review', start: 0 }),
      record('u', { status: 'unpublished', start: 0 }),
    );
    expect(pickCurrent(r, now).state).toBe('none');
  });
});

describe('nextTransition', () => {
  it('the soonest future go-live or end of a scheduled/live row', () => {
    const r = rows(
      record('live', { status: 'live', start: 0, end: 40 }),
      record('soon', { start: 25 }),
      record('ended', { status: 'ended', start: -10, end: 15 }),
    );
    expect(nextTransition(r, min(10))).toEqual(min(25));
    expect(nextTransition(r, min(30))).toEqual(min(40));
    expect(nextTransition(r, min(50))).toBeNull();
  });
});

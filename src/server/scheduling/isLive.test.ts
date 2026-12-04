import { describe, expect, it } from 'vitest';
import type { MobilisationStatus } from '@/generated/prisma/enums';
import { isLive, targetStatus, visibleState } from './isLive';

const goLiveAt = new Date('2026-12-24T18:00:00Z');
const endsAt = new Date('2026-12-24T19:00:00Z');
const at = (iso: string) => new Date(`2026-12-24T${iso}Z`);
const m = (status: MobilisationStatus, end: Date | null = endsAt) => ({
  status,
  goLiveAt,
  endsAt: end,
});

describe('visibleState: computed from status + times + clock', () => {
  it.each([
    ['scheduled', '17:59:59', 'upcoming'],
    ['scheduled', '18:00:00', 'live'], // exactly on time, even if the job hasn't run
    ['scheduled', '18:30:00', 'live'], // job late
    ['live', '18:30:00', 'live'],
    ['live', '19:00:00', 'past'], // end is exclusive
    ['scheduled', '19:30:00', 'past'], // job never arrived at all
    ['ended', '18:30:00', 'past'],
  ] as const)('%s at %s → %s', (status, time, state) => {
    expect(visibleState(m(status), at(time))).toBe(state);
  });

  it('never shows drafts, reviews or unpublished, whatever the time', () => {
    for (const status of ['draft', 'in_review', 'unpublished'] as const) {
      expect(visibleState(m(status), at('18:30:00'))).toBe('hidden');
    }
  });

  it('open-ended stays live; no go-live time is never public', () => {
    expect(isLive(m('live', null), new Date('2027-06-01T00:00:00Z'))).toBe(true);
    expect(
      visibleState({ status: 'scheduled', goLiveAt: null, endsAt: null }, at('18:00:00')),
    ).toBe('hidden');
  });
});

describe('targetStatus: only ever moves forward', () => {
  it.each([
    ['scheduled', '17:00:00', 'scheduled'],
    ['scheduled', '18:00:00', 'live'],
    ['scheduled', '19:00:00', 'ended'], // missed entirely
    ['live', '18:30:00', 'live'],
    ['live', '19:00:00', 'ended'],
    ['ended', '18:30:00', 'ended'],
    ['unpublished', '18:30:00', 'unpublished'],
    ['draft', '18:30:00', 'draft'],
  ] as const)('%s at %s → %s', (status, time, to) => {
    expect(targetStatus(m(status), at(time))).toBe(to);
  });

  it('a live row is never moved back to scheduled', () => {
    expect(targetStatus(m('live'), at('17:00:00'))).toBe('live');
  });
});

import type { MobilisationStatus } from '@/generated/prisma/enums';

/**
 * THE decision about what the public may see (product rule 3): computed from status + times +
 * the server clock on every request. Scheduled jobs only keep the stored status tidy; nothing
 * public depends on them having run.
 *
 * - draft, in_review, unpublished           → hidden (never public)
 * - scheduled/live, before goLiveAt          → upcoming (title, slug and time only)
 * - scheduled/live, goLiveAt ≤ now < endsAt  → live   (also when the go-live job is late)
 * - scheduled/live past endsAt, or ended     → past
 *
 * An open-ended (endsAt null) mobilisation stays "live" here; when a newer one for the same
 * locale/region goes live, Module 7 shows the newer one (see docs/mobilisations.md).
 */
export type TimedMobilisation = {
  status: MobilisationStatus;
  goLiveAt: Date | null;
  endsAt: Date | null;
};

export type VisibleState = 'live' | 'upcoming' | 'past' | 'hidden';

export function visibleState(m: TimedMobilisation, now: Date): VisibleState {
  switch (m.status) {
    case 'draft':
    case 'in_review':
    case 'unpublished':
      return 'hidden';
    case 'ended':
      return m.goLiveAt ? 'past' : 'hidden';
    case 'scheduled':
    case 'live':
      if (!m.goLiveAt) return 'hidden';
      if (now < m.goLiveAt) return 'upcoming';
      if (m.endsAt && now >= m.endsAt) return 'past';
      return 'live';
  }
}

export const isLive = (m: TimedMobilisation, now: Date) => visibleState(m, now) === 'live';

/**
 * The status the row should have at `now`. Only ever moves forward
 * (scheduled → live → ended; scheduled → ended if it was missed entirely). Used by the go-live
 * and end jobs and by the reconcile safety net.
 */
export function targetStatus(m: TimedMobilisation, now: Date): MobilisationStatus {
  if (m.status !== 'scheduled' && m.status !== 'live') return m.status;
  const state = visibleState(m, now);
  if (state === 'live') return 'live';
  if (state === 'past') return 'ended';
  return m.status; // still upcoming: no change (never move live back to scheduled)
}

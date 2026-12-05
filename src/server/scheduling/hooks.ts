import { revalidateMobilisation, type TaggedMobilisation } from './cache';
import { cancelJobs, scheduleJobs } from './service';
import { reportError } from '@/lib/monitoring';

/**
 * Called by Module 5 after a change is saved. They never throw: the approval or edit is already
 * committed, and a failed QStash call is repaired by the 5-minute reconcile (which re-creates
 * missing go-live jobs) while isLive() keeps the public view correct regardless.
 */
export type ScheduledMobilisation = {
  id: string;
  slug: string;
  goLiveAt: Date | null;
  endsAt: Date | null;
  goLiveJobId: string | null;
  endJobId: string | null;
};

/** Entered (or stayed in, with new times) the scheduled state: replace its jobs. */
export async function onScheduled(m: ScheduledMobilisation & TaggedMobilisation): Promise<void> {
  try {
    await scheduleJobs(m.id);
  } catch (error) {
    reportError(error, {
      scope: 'scheduling',
      extra: { mobilisationId: m.id, step: 'create jobs (reconcile will retry)' },
    });
  }
  // It now appears publicly as "upcoming" (title, slug, time): refresh /current etc.
  revalidateMobilisation(m);
}

/**
 * Content that may be public changed (an edit while scheduled or live). Called with the row
 * before AND after the edit, so old slugs and an old campaign are refreshed too. Never throws.
 */
export function onPublicChange(m: TaggedMobilisation): void {
  revalidateMobilisation(m);
}

/** Left the scheduled state (edited back to review): cancel its jobs. */
export async function onUnscheduled(m: ScheduledMobilisation): Promise<void> {
  try {
    await cancelJobs(m.id);
  } catch (error) {
    reportError(error, {
      scope: 'scheduling',
      extra: { mobilisationId: m.id, step: 'cancel jobs' },
    });
  }
}

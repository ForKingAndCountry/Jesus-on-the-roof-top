import { cancelJobs, scheduleJobs } from './service';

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
export async function onScheduled(m: ScheduledMobilisation): Promise<void> {
  try {
    await scheduleJobs(m.id);
  } catch (error) {
    console.error('[scheduling] creating jobs failed; reconcile will retry', m.id, error);
  }
}

/** Left the scheduled state (edited back to review): cancel its jobs. */
export async function onUnscheduled(m: ScheduledMobilisation): Promise<void> {
  try {
    await cancelJobs(m.id);
  } catch (error) {
    console.error('[scheduling] cancelling jobs failed', m.id, error);
  }
}

/**
 * Scheduling hooks. Module 5 calls them after the change is saved; Module 6 implements them
 * (create / cancel the QStash go-live and end jobs, mirror images to R2 when MEDIA_DELIVERY=r2).
 * They are no-ops until then: "live" is computed from the times on every request (product
 * rule 3), so nothing depends on these jobs to be correct.
 */
export type ScheduledMobilisation = {
  id: string;
  slug: string;
  goLiveAt: Date | null;
  endsAt: Date | null;
  goLiveJobId: string | null;
  endJobId: string | null;
};

/** The mobilisation entered (or stayed in, with new times) the scheduled state. */
export async function onScheduled(m: ScheduledMobilisation): Promise<void> {
  void m; // Module 6
}

/** The mobilisation left the scheduled state (edited back to review, deleted...). */
export async function onUnscheduled(m: ScheduledMobilisation): Promise<void> {
  void m; // Module 6
}

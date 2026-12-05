import { getDb } from '@/lib/db';
import { businessRule } from '@/lib/errors';
import { recordAudit } from '@/server/audit/service';
import {
  assertSchedulable,
  defaultDeps,
  detailDto,
  loadOr404,
  moveStatus,
  type Actor,
  type MobilisationDeps,
  type MobilisationDto,
} from '@/server/mobilisations/core';
import { authorize } from '@/server/mobilisations/lifecycle';
import {
  announceLive,
  cancelJobs,
  defaultSchedulingDeps,
  scheduleJobs,
  type SchedulingDeps,
} from './service';
import { reportError } from '@/lib/monitoring';

/**
 * POST /admin/mobilisations/{id}/publish-now (approver+): a scheduled mobilisation goes live
 * at once. goLiveAt becomes now; the pending go-live job is cancelled (the end job is kept).
 */
export async function publishNow(
  id: string,
  actor: Actor,
  deps: MobilisationDeps = defaultDeps,
  scheduling: SchedulingDeps = defaultSchedulingDeps,
): Promise<MobilisationDto> {
  const settings = await deps.settings();
  const m = await loadOr404(id);
  const plan = authorize(m.status, 'publishNow', {
    approvalRequired: settings.approvalRequired,
    roles: actor.roles,
  });
  const now = deps.now();
  if (m.endsAt && m.endsAt <= now) {
    throw businessRule('ENDS_IN_PAST', 'Its end time has passed. Change the end time first.', {
      field: 'endsAt',
    });
  }

  await getDb().$transaction(async (tx) => {
    // Going live now must not overlap anything already live or scheduled for the same audience.
    await assertSchedulable({ ...m, goLiveAt: now }, tx, now, { live: true });
    await moveStatus(tx, id, m.status, { status: plan.to, goLiveAt: now, publishedAt: now });
    await recordAudit(
      {
        adminId: actor.id,
        action: 'mobilisation.publish_now',
        entityType: 'mobilisation',
        entityId: id,
        before: { status: m.status, goLiveAt: m.goLiveAt },
        after: { status: plan.to, goLiveAt: now },
        ip: actor.ip,
      },
      tx,
    );
  });

  // Replace the jobs: no go-live job any more (status is live), a fresh end job if it has an end.
  await scheduleJobs(id, scheduling).catch((error) =>
    reportError(error, {
      scope: 'scheduling',
      extra: { mobilisationId: id, step: 'jobs after publish-now' },
    }),
  );
  await announceLive(id, scheduling);
  return detailDto(id, actor, deps);
}

/**
 * POST /admin/mobilisations/{id}/unpublish { reason } (approver+): scheduled or live →
 * unpublished. Jobs cancelled and the public caches purged at once (see docs/scheduling.md
 * for the 60-second guarantee).
 */
export async function unpublish(
  id: string,
  reason: string,
  actor: Actor,
  deps: MobilisationDeps = defaultDeps,
  scheduling: SchedulingDeps = defaultSchedulingDeps,
): Promise<MobilisationDto> {
  const settings = await deps.settings();
  const m = await loadOr404(id);
  const plan = authorize(m.status, 'unpublish', {
    approvalRequired: settings.approvalRequired,
    roles: actor.roles,
  });

  await getDb().$transaction(async (tx) => {
    await moveStatus(tx, id, m.status, { status: plan.to, unpublishedAt: deps.now() });
    await recordAudit(
      {
        adminId: actor.id,
        action: 'mobilisation.unpublish',
        entityType: 'mobilisation',
        entityId: id,
        before: { status: m.status },
        after: { status: plan.to, reason },
        ip: actor.ip,
      },
      tx,
    );
  });

  // Purge first: this is what makes it disappear. Then tidy up the jobs.
  scheduling.revalidate({
    slug: m.slug,
    previousSlugs: m.previousSlugs,
    campaign: m.campaign ? { slug: m.campaign.slug } : null,
  });
  await cancelJobs(id, scheduling).catch((error) =>
    reportError(error, {
      scope: 'scheduling',
      extra: { mobilisationId: id, step: 'cancel jobs after unpublish' },
    }),
  );
  return detailDto(id, actor, deps);
}

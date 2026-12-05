import type { MobilisationStatus } from '@/generated/prisma/enums';
import { getDb } from '@/lib/db';
import { getEnv } from '@/lib/env';
import { getJobQueue, type JobQueue } from '@/lib/qstash';
import { recordAudit } from '@/server/audit/service';
import { getDeliveryUrl, parseRenditions, RENDITION_KEYS } from '@/server/media/renditions';
import { getR2, r2NotConfigured } from '@/server/media/r2';
import { mirrorAssetToR2 } from '@/server/media/service';
import { notFound } from '@/lib/errors';
import { revalidateMobilisation, type TaggedMobilisation } from './cache';
import { targetStatus } from './isLive';
import { log } from '@/lib/log';
import { reportError } from '@/lib/monitoring';

/**
 * Go-live and end jobs on QStash, and the reconcile safety net. Every job is idempotent: it
 * re-reads the row and only moves the status forward if the times still say so, so a job that
 * runs twice, late, or after a reschedule does no harm. Status is bookkeeping only: what the
 * public sees is computed per request by isLive() (product rule 3).
 */

export const JOB_PATHS = {
  goLive: '/api/v1/internal/jobs/go-live',
  end: '/api/v1/internal/jobs/end',
  reconcile: '/api/v1/internal/jobs/reconcile',
} as const;

export type SchedulingDeps = {
  now: () => Date;
  queue: () => JobQueue | null;
  delivery: () => 'cloudinary' | 'r2';
  mirror: (assetId: string) => Promise<unknown>;
  revalidate: (m: TaggedMobilisation) => string[];
  /** HEAD each URL once so CDNs have the images before the crowd arrives. */
  warm: (urls: string[]) => Promise<void>;
};

export const defaultSchedulingDeps: SchedulingDeps = {
  now: () => new Date(),
  queue: getJobQueue,
  delivery: () => getEnv().MEDIA_DELIVERY,
  mirror: (assetId) => mirrorAssetToR2(assetId),
  revalidate: (m) => revalidateMobilisation(m),
  warm: async (urls) => {
    await Promise.allSettled(
      urls.map((url) => fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(10_000) })),
    );
  },
};

const jobRow = {
  id: true,
  slug: true,
  previousSlugs: true,
  status: true,
  goLiveAt: true,
  endsAt: true,
  publishedAt: true,
  goLiveJobId: true,
  endJobId: true,
  campaign: { select: { slug: true, previousSlugs: true } },
  variants: { select: { mediaItems: { select: { assetId: true } } } },
} as const;

async function loadJobRow(id: string) {
  return getDb().mobilisation.findUnique({ where: { id }, select: jobRow });
}
type JobRow = NonNullable<Awaited<ReturnType<typeof loadJobRow>>>;

const assetIdsOf = (m: Pick<JobRow, 'variants'>) => [
  ...new Set(m.variants.flatMap((v) => v.mediaItems.map((i) => i.assetId))),
];

/**
 * POST /admin/mobilisations/{id}/mirror: copy every image of the mobilisation to R2 now,
 * whatever MEDIA_DELIVERY says. Run it before a big moment so that switching delivery to R2
 * during the moment (an emergency step) serves mirrored files at once. Idempotent: sizes
 * already mirrored are skipped.
 */
export async function mirrorNow(
  id: string,
  actor: { id: string; ip: string | null },
  deps: SchedulingDeps = defaultSchedulingDeps,
) {
  if (!getR2()) throw r2NotConfigured();
  const m = await loadJobRow(id);
  if (!m) throw notFound('Mobilisation');
  const ids = assetIdsOf(m);
  const results = await Promise.allSettled(ids.map((assetId) => deps.mirror(assetId)));
  const failed = results.flatMap((r, i) =>
    r.status === 'rejected'
      ? [
          {
            assetId: ids[i]!,
            message: r.reason instanceof Error ? r.reason.message : String(r.reason),
          },
        ]
      : [],
  );
  await recordAudit({
    adminId: actor.id,
    action: 'mobilisation.mirror',
    entityType: 'mobilisation',
    entityId: id,
    after: { assets: ids.length, failed: failed.length },
    ip: actor.ip,
  });
  return {
    assets: ids.length,
    mirrored: ids.length - failed.length,
    failed,
    delivery: deps.delivery(),
  };
}

/** Mirror every image to R2 when MEDIA_DELIVERY=r2. Best effort: Cloudinary URLs are the fallback. */
async function mirrorMedia(m: Pick<JobRow, 'variants'>, deps: SchedulingDeps) {
  if (deps.delivery() !== 'r2') return;
  const results = await Promise.allSettled(assetIdsOf(m).map((id) => deps.mirror(id)));
  for (const r of results) {
    if (r.status === 'rejected')
      reportError(r.reason, { scope: 'scheduling', extra: { step: 'R2 mirror' } });
  }
}

async function imageUrls(m: Pick<JobRow, 'variants'>, deps: SchedulingDeps) {
  const assets = await getDb().asset.findMany({
    where: { id: { in: assetIdsOf(m) } },
    select: { renditions: true },
  });
  return assets.flatMap((a) => {
    const r = parseRenditions(a.renditions);
    return RENDITION_KEYS.map((k) => getDeliveryUrl(r, k, deps.delivery())).filter(
      (u): u is string => Boolean(u),
    );
  });
}

async function cancelAll(queue: JobQueue | null, ids: (string | null)[]) {
  if (!queue) return;
  const results = await Promise.allSettled(ids.filter(Boolean).map((id) => queue.cancel(id!)));
  for (const r of results) {
    if (r.status === 'rejected') log.error('[scheduling] cancelling a job failed', r.reason);
  }
}

// ───────────────────────────── scheduling jobs ─────────────────────────────

/**
 * onScheduled: replace any pending jobs with new ones for the current times, store their ids,
 * and mirror images early when MEDIA_DELIVERY=r2. Without QStash configured it does nothing
 * (reconcile and isLive() still keep everything correct).
 */
export async function scheduleJobs(id: string, deps: SchedulingDeps = defaultSchedulingDeps) {
  const m = await loadJobRow(id);
  if (!m) return { goLiveJobId: null, endJobId: null };
  const queue = deps.queue();
  await cancelAll(queue, [m.goLiveJobId, m.endJobId]);

  let goLiveJobId: string | null = null;
  let endJobId: string | null = null;
  if (queue && (m.status === 'scheduled' || m.status === 'live')) {
    if (m.status === 'scheduled' && m.goLiveAt) {
      goLiveJobId = await queue.publish({
        path: JOB_PATHS.goLive,
        body: { mobilisationId: m.id, expectedGoLiveAt: m.goLiveAt.toISOString() },
        notBefore: m.goLiveAt,
      });
    }
    if (m.endsAt) {
      endJobId = await queue.publish({
        path: JOB_PATHS.end,
        body: { mobilisationId: m.id, expectedEndsAt: m.endsAt.toISOString() },
        notBefore: m.endsAt,
      });
    }
  }
  await getDb().mobilisation.update({ where: { id }, data: { goLiveJobId, endJobId } });
  await mirrorMedia(m, deps);
  return { goLiveJobId, endJobId };
}

/** onUnscheduled / unpublish: cancel pending jobs and forget their ids. */
export async function cancelJobs(id: string, deps: SchedulingDeps = defaultSchedulingDeps) {
  const m = await loadJobRow(id);
  if (!m) return;
  await cancelAll(deps.queue(), [m.goLiveJobId, m.endJobId]);
  if (m.goLiveJobId || m.endJobId) {
    await getDb().mobilisation.update({
      where: { id },
      data: { goLiveJobId: null, endJobId: null },
    });
  }
}

// ───────────────────────────── applying the times ─────────────────────────────

export type SyncResult = {
  mobilisationId: string;
  result: 'went_live' | 'ended' | 'unchanged' | 'stale' | 'not_found';
  from?: MobilisationStatus;
  to?: MobilisationStatus;
};

/**
 * Moves the stored status to what the times say (scheduled → live → ended). Guarded by the
 * current status, so two runs at once change it only once. Audit-logged as a system action.
 */
export async function syncStatus(
  m: JobRow,
  deps: SchedulingDeps,
  reason: 'go-live job' | 'end job' | 'reconcile',
): Promise<SyncResult> {
  const now = deps.now();
  const to = targetStatus(m, now);
  if (to === m.status) return { mobilisationId: m.id, result: 'unchanged' };

  if (to === 'live') await mirrorMedia(m, deps); // so R2 URLs are ready for the first visitor

  const changed = await getDb().$transaction(async (tx) => {
    const { count } = await tx.mobilisation.updateMany({
      where: { id: m.id, status: m.status },
      data: {
        status: to,
        // When it actually went live (an end job that finds it never went live keeps goLiveAt).
        publishedAt: m.publishedAt ?? (to === 'live' ? now : m.goLiveAt),
        ...(to === 'live' ? { goLiveJobId: null } : { goLiveJobId: null, endJobId: null }),
      },
    });
    if (count === 0) return false;
    await recordAudit(
      {
        adminId: null,
        action: to === 'live' ? 'mobilisation.go_live' : 'mobilisation.end',
        entityType: 'mobilisation',
        entityId: m.id,
        before: { status: m.status },
        after: { status: to, by: reason },
      },
      tx,
    );
    return true;
  });
  if (!changed) return { mobilisationId: m.id, result: 'unchanged' };

  deps.revalidate(m);
  if (to === 'live') await deps.warm(await imageUrls(m, deps));
  return {
    mobilisationId: m.id,
    result: to === 'live' ? 'went_live' : 'ended',
    from: m.status,
    to,
  };
}

/** After going live by hand (publish now): mirror images, purge caches, warm image URLs. */
export async function announceLive(id: string, deps: SchedulingDeps = defaultSchedulingDeps) {
  const m = await loadJobRow(id);
  if (!m) return;
  await mirrorMedia(m, deps);
  deps.revalidate(m);
  await deps.warm(await imageUrls(m, deps));
}

/** POST /internal/jobs/go-live. Ignored if the mobilisation was rescheduled since (stale). */
export async function runGoLiveJob(
  input: { mobilisationId: string; expectedGoLiveAt: string },
  deps: SchedulingDeps = defaultSchedulingDeps,
): Promise<SyncResult> {
  const m = await loadJobRow(input.mobilisationId);
  if (!m) return { mobilisationId: input.mobilisationId, result: 'not_found' };
  if (m.goLiveAt?.toISOString() !== input.expectedGoLiveAt) {
    return { mobilisationId: m.id, result: 'stale' };
  }
  return syncStatus(m, deps, 'go-live job');
}

/** POST /internal/jobs/end. Ignored if the end time changed since (stale). */
export async function runEndJob(
  input: { mobilisationId: string; expectedEndsAt: string },
  deps: SchedulingDeps = defaultSchedulingDeps,
): Promise<SyncResult> {
  const m = await loadJobRow(input.mobilisationId);
  if (!m) return { mobilisationId: input.mobilisationId, result: 'not_found' };
  if (m.endsAt?.toISOString() !== input.expectedEndsAt) {
    return { mobilisationId: m.id, result: 'stale' };
  }
  return syncStatus(m, deps, 'end job');
}

/**
 * POST /internal/jobs/reconcile, every 5 minutes: fixes any status that disagrees with its
 * times (a job that never arrived), and re-creates missing go-live jobs.
 */
export async function reconcile(deps: SchedulingDeps = defaultSchedulingDeps) {
  const now = deps.now();
  const due = await getDb().mobilisation.findMany({
    where: {
      OR: [
        { status: 'scheduled', goLiveAt: { lte: now } },
        { status: { in: ['scheduled', 'live'] }, endsAt: { lte: now } },
      ],
    },
    select: jobRow,
    take: 200,
  });
  const synced: SyncResult[] = [];
  for (const m of due) synced.push(await syncStatus(m, deps, 'reconcile'));

  const rescheduled: string[] = [];
  if (deps.queue()) {
    const missing = await getDb().mobilisation.findMany({
      where: { status: 'scheduled', goLiveAt: { gt: now }, goLiveJobId: null },
      select: { id: true },
      take: 50,
    });
    for (const { id } of missing) {
      try {
        await scheduleJobs(id, deps);
        rescheduled.push(id);
      } catch (error) {
        reportError(error, {
          scope: 'scheduling',
          extra: { mobilisationId: id, step: 'reconcile re-create jobs' },
        });
      }
    }
  }
  return {
    checkedAt: now.toISOString(),
    changed: synced.filter((s) => s.result === 'went_live' || s.result === 'ended'),
    rescheduled,
  };
}

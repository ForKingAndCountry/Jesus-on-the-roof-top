import { Prisma } from '@/generated/prisma/client';
import type { MobilisationStatus } from '@/generated/prisma/enums';
import type { RoleGrant } from '@/lib/auth/permissions';
import { getDb } from '@/lib/db';
import { shareCounts } from '@/server/stats/share-counts';
import { getEnv } from '@/lib/env';
import { AppError, businessRule, conflict, notFound } from '@/lib/errors';
import { recordAudit } from '@/server/audit/service';
import { assertCampaignAcceptsMobilisations } from '@/server/campaigns/service';
import { getDeliveryUrl, parseRenditions } from '@/server/media/renditions';
import * as hooks from '@/server/scheduling/hooks';
import { getSettings, type Settings } from '@/server/settings/service';
import { allowedActions, authorize, type LifecycleAction, type Plan } from './lifecycle';
import { findOverlap, targetKey } from './overlap';
import { checkReadiness } from './readiness';
import { mobilisationRepo, type MobilisationDetailRow, type VariantRow } from './repo';

type Tx = Prisma.TransactionClient;

/** The signed-in admin doing something. */
export type Actor = { id: string; ip: string | null; roles: RoleGrant[] };

/** Swappable in tests. */
export type MobilisationDeps = {
  now: () => Date;
  settings: (db?: Tx) => Promise<Settings>;
  delivery: () => 'cloudinary' | 'r2';
  onScheduled: typeof hooks.onScheduled;
  onUnscheduled: typeof hooks.onUnscheduled;
  onPublicChange: typeof hooks.onPublicChange;
};

export const defaultDeps: MobilisationDeps = {
  now: () => new Date(),
  settings: (db) => getSettings(db),
  delivery: () => getEnv().MEDIA_DELIVERY,
  onScheduled: (m) => hooks.onScheduled(m),
  onUnscheduled: (m) => hooks.onUnscheduled(m),
  onPublicChange: (m) => hooks.onPublicChange(m),
};

// ───────────────────────────── DTOs ─────────────────────────────

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function toVariantDto(v: VariantRow, delivery: 'cloudinary' | 'r2') {
  return {
    id: v.id,
    locale: v.locale,
    regionCode: v.regionCode,
    isDefault: v.isDefault,
    caption: v.caption,
    hashtags: v.hashtags,
    ctaLabel: v.ctaLabel,
    ctaUrl: v.ctaUrl,
    altText: v.altText,
    media: v.mediaItems.map((i) => ({
      id: i.id,
      type: i.type,
      position: i.position,
      assetId: i.assetId,
      thumbnailUrl: getDeliveryUrl(parseRenditions(i.asset.renditions), 'display_small', delivery),
    })),
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.updatedAt.toISOString(),
  };
}

export type VariantDto = ReturnType<typeof toVariantDto>;

export function toMobilisationDto(
  m: MobilisationDetailRow,
  ctx: {
    roles: readonly RoleGrant[];
    settings: Settings;
    delivery: 'cloudinary' | 'r2';
    shareCount?: number;
  },
) {
  return {
    id: m.id,
    slug: m.slug,
    previousSlugs: m.previousSlugs,
    title: m.title,
    status: m.status,
    campaign: m.campaign
      ? {
          id: m.campaign.id,
          name: m.campaign.name,
          slug: m.campaign.slug,
          status: m.campaign.status,
        }
      : null,
    goLiveAt: iso(m.goLiveAt),
    endsAt: iso(m.endsAt),
    priority: m.priority,
    shareWindowMinutes: m.shareWindowMinutes,
    createdBy: m.createdBy,
    approvedBy: m.approvedBy,
    approvedAt: iso(m.approvedAt),
    publishedAt: iso(m.publishedAt),
    unpublishedAt: iso(m.unpublishedAt),
    /** Share taps that started a share (Module 10; Postgres, so a few seconds behind live). */
    shareCount: ctx.shareCount ?? 0,
    commentCount: m._count.comments,
    variants: m.variants.map((v) => toVariantDto(v, ctx.delivery)),
    /** What the signed-in admin can do now (for the admin UI's buttons). */
    actions: allowedActions(m.status, {
      approvalRequired: ctx.settings.approvalRequired,
      roles: ctx.roles,
    }),
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  };
}

export type MobilisationDto = ReturnType<typeof toMobilisationDto>;

/** Audit snapshots: stored fields only. */
export const mobilisationSnapshot = (m: {
  slug: string;
  title: string;
  status: MobilisationStatus;
  campaignId: string | null;
  goLiveAt: Date | null;
  endsAt: Date | null;
  priority: number;
  shareWindowMinutes: number | null;
}) => ({
  slug: m.slug,
  title: m.title,
  status: m.status,
  campaignId: m.campaignId,
  goLiveAt: m.goLiveAt,
  endsAt: m.endsAt,
  priority: m.priority,
  shareWindowMinutes: m.shareWindowMinutes,
});

export const variantSnapshot = (v: {
  locale: string;
  regionCode: string | null;
  isDefault: boolean;
  caption: string;
  hashtags: string[];
  ctaLabel: string | null;
  ctaUrl: string | null;
  altText: string | null;
}) => ({
  locale: v.locale,
  regionCode: v.regionCode,
  isDefault: v.isDefault,
  caption: v.caption,
  hashtags: v.hashtags,
  ctaLabel: v.ctaLabel,
  ctaUrl: v.ctaUrl,
  altText: v.altText,
});

// ───────────────────────────── shared checks ─────────────────────────────

export async function loadOr404(id: string, db: Tx = getDb()) {
  const m = await mobilisationRepo.findDetail(id, db);
  if (!m) throw notFound('Mobilisation');
  return m;
}

export async function detailDto(id: string, actor: Actor, deps: MobilisationDeps) {
  const [m, settings, counts] = await Promise.all([
    loadOr404(id),
    deps.settings(),
    shareCounts([id]),
  ]);
  return toMobilisationDto(m, {
    roles: actor.roles,
    settings,
    delivery: deps.delivery(),
    shareCount: counts.get(id) ?? 0,
  });
}

/** The campaign must exist and be active (422 with the field, since it's a body reference). */
export async function assertCampaignUsable(campaignId: string, db: Tx) {
  try {
    await assertCampaignAcceptsMobilisations(campaignId, db);
  } catch (error) {
    if (error instanceof AppError && error.code === 'NOT_FOUND') {
      throw businessRule('CAMPAIGN_NOT_FOUND', 'That campaign does not exist.', {
        field: 'campaignId',
      });
    }
    throw error;
  }
}

export async function assertRegionExists(regionCode: string | null | undefined, db: Tx) {
  if (regionCode && !(await mobilisationRepo.regionExists(regionCode, db))) {
    throw businessRule('UNKNOWN_REGION', `There is no region with the code "${regionCode}".`, {
      field: 'regionCode',
    });
  }
}

export function notReady(problems: ReturnType<typeof checkReadiness>) {
  return businessRule('NOT_READY', problems.map((p) => p.message).join(' '), { problems });
}

/**
 * Checks before a mobilisation (re)enters or stays in "scheduled", or a live one changes:
 * content complete, times valid, and no overlap with another scheduled/live mobilisation.
 * Takes the scheduling lock, so call it inside the transaction that saves the change.
 */
export async function assertSchedulable(
  m: MobilisationDetailRow,
  tx: Tx,
  now: Date,
  opts: { live: boolean } = { live: false },
) {
  // A live one has, by definition, already gone live: its start time can be in the past.
  const problems = checkReadiness(m, now).filter(
    (p) => !(opts.live && p.code === 'GO_LIVE_IN_PAST'),
  );
  if (problems.length) throw notReady(problems);

  await mobilisationRepo.lockScheduling(tx);
  const others = await mobilisationRepo.scheduleCandidates(m.id, tx);
  const overlap = findOverlap(
    {
      id: m.id,
      goLiveAt: m.goLiveAt!,
      endsAt: m.endsAt,
      keys: m.variants.map((v) => targetKey(v.locale, v.regionCode)),
    },
    others.map((o) => ({
      ...o,
      goLiveAt: o.goLiveAt!,
      keys: o.variants.map((v) => targetKey(v.locale, v.regionCode)),
    })),
  );
  if (overlap) {
    const o = overlap.with;
    const [locale, region] = overlap.key.split('|');
    throw conflict(
      'MOBILISATION_OVERLAP',
      `"${o.title}" is already ${o.status} for ${locale}${region === '*' ? '' : `/${region}`} at an overlapping time.`,
      {
        locale,
        regionCode: region === '*' ? null : region,
        conflictingMobilisation: {
          id: o.id,
          slug: o.slug,
          title: o.title,
          status: o.status,
          goLiveAt: o.goLiveAt.toISOString(),
          endsAt: o.endsAt?.toISOString() ?? null,
        },
      },
    );
  }
}

/** Move status only if it is still `from` (someone else may have acted in the meantime). */
export async function moveStatus(
  tx: Tx,
  id: string,
  from: MobilisationStatus,
  data: Prisma.MobilisationUncheckedUpdateManyInput & { status: MobilisationStatus },
) {
  const { count } = await tx.mobilisation.updateMany({ where: { id, status: from }, data });
  if (count === 0) {
    throw conflict(
      'STATUS_CHANGED',
      'This mobilisation was changed by someone else. Reload and try again.',
    );
  }
}

export function rethrowUnique(
  error: unknown,
  code: string,
  message: string,
  details?: unknown,
): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    throw conflict(code, message, details);
  }
  throw error;
}

// ───────────────────────────── the edit flow ─────────────────────────────

/**
 * Every content change (PATCH, variants, media) goes through here:
 * 1. the state machine says whether this admin may edit in this status, and what follows;
 * 2. `change` writes the edit and its audit entries (returns false if nothing changed);
 * 3. the status follows the plan: scheduled → in_review (approval on), or stays scheduled /
 *    live after re-checking the rules and the overlap;
 * 4. after commit, the scheduling hooks run.
 */
export async function editMobilisation(
  id: string,
  actor: Actor,
  deps: MobilisationDeps,
  change: (tx: Tx, m: MobilisationDetailRow, plan: Plan) => Promise<boolean>,
  action: LifecycleAction = 'edit',
) {
  const settings = await deps.settings();
  const current = await loadOr404(id);
  const plan = authorize(current.status, action, {
    approvalRequired: settings.approvalRequired,
    roles: actor.roles,
  });

  let changed = false;
  await getDb().$transaction(async (tx) => {
    changed = await change(tx, current, plan);
    if (!changed) return;

    if (plan.to !== current.status) {
      // scheduled → in_review: the approval no longer covers the new content.
      await moveStatus(tx, id, current.status, {
        status: plan.to,
        approvedById: null,
        approvedAt: null,
      });
      await recordAudit(
        {
          adminId: actor.id,
          action: 'mobilisation.back_to_review',
          entityType: 'mobilisation',
          entityId: id,
          before: { status: current.status },
          after: { status: plan.to },
          ip: actor.ip,
        },
        tx,
      );
    } else if (plan.schedules || current.status === 'live') {
      await assertSchedulable(await loadOr404(id, tx), tx, deps.now(), {
        live: current.status === 'live',
      });
    }
  });

  if (changed && plan.unschedules) await deps.onUnscheduled(await loadOr404(id));
  if (changed && plan.schedules) await deps.onScheduled(await loadOr404(id));
  // Scheduled rows are public as "upcoming", live ones in full: drop cached public copies.
  if (changed && (current.status === 'scheduled' || current.status === 'live')) {
    deps.onPublicChange(current);
    deps.onPublicChange(await loadOr404(id));
  }
  return detailDto(id, actor, deps);
}

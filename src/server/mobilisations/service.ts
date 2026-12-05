import type { Prisma } from '@/generated/prisma/client';
import { getDb } from '@/lib/db';
import { shareCounts } from '@/server/stats/share-counts';
import { businessRule, conflict, notFound, validation } from '@/lib/errors';
import { toPage, type Page } from '@/lib/pagination';
import { auditDiff } from '@/server/audit/diff';
import { recordAudit } from '@/server/audit/service';
import { nextPreviousSlugs, pickAvailableSlug, slugify } from '@/server/campaigns/slug';
import { getDeliveryUrl, parseRenditions } from '@/server/media/renditions';
import { buildPublicResponse, type PublicResponse } from '@/server/public/serialize';
import { selectVariant } from '@/server/public/select-variant';
import {
  assertCampaignUsable,
  assertRegionExists,
  assertSchedulable,
  defaultDeps,
  detailDto,
  editMobilisation,
  loadOr404,
  mobilisationSnapshot,
  moveStatus,
  notReady,
  rethrowUnique,
  type Actor,
  type MobilisationDeps,
  type MobilisationDto,
} from './core';
import { authorize } from './lifecycle';
import { checkReadiness } from './readiness';
import { mobilisationRepo, type MobilisationListRow } from './repo';
import {
  mobilisationIssues,
  variantIssues,
  type CreateMobilisationInput,
  type ListMobilisationsQuery,
  type PreviewQuery,
  type UpdateMobilisationInput,
} from './schemas';

export type { Actor, MobilisationDto };

const slugTaken = (slug: string) =>
  conflict('SLUG_TAKEN', `The slug "${slug}" is already used by another mobilisation.`, {
    field: 'slug',
    slug,
  });

// ───────────────────────────── list / get ─────────────────────────────

function toListItem(m: MobilisationListRow, delivery: 'cloudinary' | 'r2', shareCount = 0) {
  const firstImage = m.variants[0]?.mediaItems[0]?.asset;
  return {
    id: m.id,
    slug: m.slug,
    title: m.title,
    status: m.status,
    campaign: m.campaign,
    goLiveAt: m.goLiveAt?.toISOString() ?? null,
    endsAt: m.endsAt?.toISOString() ?? null,
    priority: m.priority,
    variants: m.variants.map((v) => ({
      id: v.id,
      locale: v.locale,
      regionCode: v.regionCode,
      isDefault: v.isDefault,
    })),
    thumbnailUrl: firstImage
      ? getDeliveryUrl(parseRenditions(firstImage.renditions), 'display_small', delivery)
      : null,
    /** Share taps that started a share (Module 10; Postgres, so a few seconds behind live). */
    shareCount,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  };
}

export type MobilisationListItem = ReturnType<typeof toListItem>;

export async function listMobilisations(
  query: ListMobilisationsQuery,
  deps: MobilisationDeps = defaultDeps,
): Promise<Page<MobilisationListItem>> {
  const page = toPage(await mobilisationRepo.list(query), query.limit);
  const counts = await shareCounts(page.items.map((m) => m.id));
  return {
    items: page.items.map((m) => toListItem(m, deps.delivery(), counts.get(m.id) ?? 0)),
    nextCursor: page.nextCursor,
  };
}

export function getMobilisation(id: string, actor: Actor, deps: MobilisationDeps = defaultDeps) {
  return detailDto(id, actor, deps);
}

// ───────────────────────────── create / update ─────────────────────────────

export async function createMobilisation(
  input: CreateMobilisationInput,
  actor: Actor,
  deps: MobilisationDeps = defaultDeps,
): Promise<MobilisationDto> {
  const v = input.variant ?? {};
  const issues = [
    ...mobilisationIssues({ goLiveAt: input.goLiveAt ?? null, endsAt: input.endsAt ?? null }),
    ...variantIssues({ ctaLabel: v.ctaLabel ?? null, ctaUrl: v.ctaUrl ?? null }).map((i) => ({
      ...i,
      path: `variant.${i.path}`,
    })),
  ];
  if (issues.length) throw validation(undefined, issues);

  const db = getDb();
  if (input.campaignId) await assertCampaignUsable(input.campaignId, db);
  await assertRegionExists(v.regionCode, db);

  let slug: string;
  if (input.slug) {
    if (await mobilisationRepo.isSlugTaken(input.slug)) throw slugTaken(input.slug);
    slug = input.slug;
  } else {
    slug = await pickAvailableSlug(slugify(input.title, 'mobilisation'), (s) =>
      mobilisationRepo.isSlugTaken(s),
    );
  }

  let id = '';
  try {
    await db.$transaction(async (tx) => {
      const m = await tx.mobilisation.create({
        data: {
          slug,
          title: input.title,
          campaignId: input.campaignId ?? null,
          goLiveAt: input.goLiveAt ?? null,
          endsAt: input.endsAt ?? null,
          priority: input.priority ?? 0,
          shareWindowMinutes: input.shareWindowMinutes ?? null,
          createdById: actor.id,
          variants: {
            create: {
              locale: v.locale ?? 'en',
              regionCode: v.regionCode ?? null,
              isDefault: true,
              caption: v.caption ?? '',
              hashtags: v.hashtags ?? [],
              ctaLabel: v.ctaLabel ?? null,
              ctaUrl: v.ctaUrl ?? null,
              altText: v.altText ?? null,
            },
          },
        },
      });
      id = m.id;
      await recordAudit(
        {
          adminId: actor.id,
          action: 'mobilisation.create',
          entityType: 'mobilisation',
          entityId: m.id,
          after: { ...mobilisationSnapshot(m), defaultVariant: v },
          ip: actor.ip,
        },
        tx,
      );
    });
  } catch (error) {
    rethrowUnique(error, 'SLUG_TAKEN', `The slug "${slug}" is already used.`, {
      field: 'slug',
      slug,
    });
  }
  return detailDto(id, actor, deps);
}

export async function updateMobilisation(
  id: string,
  input: UpdateMobilisationInput,
  actor: Actor,
  deps: MobilisationDeps = defaultDeps,
): Promise<MobilisationDto> {
  return editMobilisation(id, actor, deps, async (tx, current) => {
    const data: Prisma.MobilisationUncheckedUpdateInput = {};
    for (const key of Object.keys(input) as (keyof UpdateMobilisationInput)[]) {
      if (input[key] !== undefined) (data as Record<string, unknown>)[key] = input[key];
    }

    const merged = { ...mobilisationSnapshot(current), ...data } as ReturnType<
      typeof mobilisationSnapshot
    >;
    const changes = auditDiff(mobilisationSnapshot(current), merged);
    if (Object.keys(changes.after ?? {}).length === 0) return false;

    const issues = mobilisationIssues(merged);
    if (issues.length) throw validation(undefined, issues);

    if (current.status === 'live' && 'goLiveAt' in (changes.after ?? {})) {
      throw businessRule(
        'LIVE_GO_LIVE_LOCKED',
        'This mobilisation is already live, so its go-live time cannot change.',
        { field: 'goLiveAt' },
      );
    }
    if (merged.campaignId && merged.campaignId !== current.campaignId) {
      await assertCampaignUsable(merged.campaignId, tx);
    }
    if (merged.slug !== current.slug) {
      if (await mobilisationRepo.isSlugTaken(merged.slug, id, tx)) throw slugTaken(merged.slug);
      data.previousSlugs = nextPreviousSlugs(current.previousSlugs, current.slug, merged.slug);
    }

    try {
      await tx.mobilisation.update({ where: { id }, data });
    } catch (error) {
      rethrowUnique(error, 'SLUG_TAKEN', `The slug "${merged.slug}" is already used.`, {
        field: 'slug',
        slug: merged.slug,
      });
    }
    await recordAudit(
      {
        adminId: actor.id,
        action: 'mobilisation.update',
        entityType: 'mobilisation',
        entityId: id,
        before: mobilisationSnapshot(current),
        after: merged,
        ip: actor.ip,
      },
      tx,
    );
    return true;
  });
}

// ───────────────────────────── workflow actions ─────────────────────────────

/** draft → in_review (or straight to scheduled when approval is off). */
export async function submitMobilisation(
  id: string,
  actor: Actor,
  deps: MobilisationDeps = defaultDeps,
): Promise<MobilisationDto> {
  const settings = await deps.settings();
  const m = await loadOr404(id);
  const plan = authorize(m.status, 'submit', {
    approvalRequired: settings.approvalRequired,
    roles: actor.roles,
  });
  const problems = checkReadiness(m, deps.now());
  if (problems.length) throw notReady(problems);

  await getDb().$transaction(async (tx) => {
    if (plan.schedules) await assertSchedulable(m, tx, deps.now());
    await moveStatus(tx, id, m.status, {
      status: plan.to,
      // No approver when approval is off: the submit is the approval.
      ...(plan.schedules ? { approvedAt: deps.now(), approvedById: null } : {}),
    });
    await recordAudit(
      {
        adminId: actor.id,
        action: 'mobilisation.submit',
        entityType: 'mobilisation',
        entityId: id,
        before: { status: m.status },
        after: { status: plan.to },
        ip: actor.ip,
      },
      tx,
    );
  });
  if (plan.schedules) await deps.onScheduled(await loadOr404(id));
  return detailDto(id, actor, deps);
}

/** in_review → scheduled. Re-checks the content, the go-live time and the overlap rule. */
export async function approveMobilisation(
  id: string,
  actor: Actor,
  deps: MobilisationDeps = defaultDeps,
): Promise<MobilisationDto> {
  const settings = await deps.settings();
  const m = await loadOr404(id);
  const plan = authorize(m.status, 'approve', {
    approvalRequired: settings.approvalRequired,
    roles: actor.roles,
  });

  await getDb().$transaction(async (tx) => {
    await assertSchedulable(m, tx, deps.now());
    await moveStatus(tx, id, m.status, {
      status: plan.to,
      approvedById: actor.id,
      approvedAt: deps.now(),
    });
    await recordAudit(
      {
        adminId: actor.id,
        action: 'mobilisation.approve',
        entityType: 'mobilisation',
        entityId: id,
        before: { status: m.status },
        after: { status: plan.to },
        ip: actor.ip,
      },
      tx,
    );
  });
  await deps.onScheduled(await loadOr404(id));
  return detailDto(id, actor, deps);
}

/** in_review → draft, with a comment saying what to change. */
export async function returnMobilisation(
  id: string,
  comment: string,
  actor: Actor,
  deps: MobilisationDeps = defaultDeps,
): Promise<MobilisationDto> {
  const settings = await deps.settings();
  const m = await loadOr404(id);
  const plan = authorize(m.status, 'return', {
    approvalRequired: settings.approvalRequired,
    roles: actor.roles,
  });

  await getDb().$transaction(async (tx) => {
    await moveStatus(tx, id, m.status, { status: plan.to });
    const c = await tx.approvalComment.create({
      data: { mobilisationId: id, adminId: actor.id, body: comment },
    });
    await recordAudit(
      {
        adminId: actor.id,
        action: 'mobilisation.return',
        entityType: 'mobilisation',
        entityId: id,
        before: { status: m.status },
        after: { status: plan.to, commentId: c.id, comment },
        ip: actor.ip,
      },
      tx,
    );
  });
  return detailDto(id, actor, deps);
}

/** Drafts only (super admin). Variants, media items and comments go with it. */
export async function deleteMobilisation(
  id: string,
  actor: Actor,
  deps: MobilisationDeps = defaultDeps,
): Promise<void> {
  const settings = await deps.settings();
  const m = await loadOr404(id);
  authorize(m.status, 'delete', {
    approvalRequired: settings.approvalRequired,
    roles: actor.roles,
  });

  await getDb().$transaction(async (tx) => {
    const { count } = await tx.mobilisation.deleteMany({ where: { id, status: 'draft' } });
    if (count === 0) {
      throw conflict(
        'STATUS_CHANGED',
        'This mobilisation is no longer a draft. Reload and try again.',
      );
    }
    await recordAudit(
      {
        adminId: actor.id,
        action: 'mobilisation.delete',
        entityType: 'mobilisation',
        entityId: id,
        before: mobilisationSnapshot(m),
        ip: actor.ip,
      },
      tx,
    );
  });
}

/**
 * A new draft copy (any status; the usual way to reuse an ended or unpublished one): same
 * content, variants and images; no times; a new slug. The campaign link is kept only if the
 * campaign is still active.
 */
export async function duplicateMobilisation(
  id: string,
  actor: Actor,
  deps: MobilisationDeps = defaultDeps,
): Promise<MobilisationDto> {
  const settings = await deps.settings();
  const m = await loadOr404(id);
  authorize(m.status, 'duplicate', {
    approvalRequired: settings.approvalRequired,
    roles: actor.roles,
  });

  const title = `${m.title} (copy)`.slice(0, 120);
  const slug = await pickAvailableSlug(slugify(title, 'mobilisation'), (s) =>
    mobilisationRepo.isSlugTaken(s),
  );
  const campaignId = m.campaign?.status === 'active' ? m.campaign.id : null;

  let newId = '';
  try {
    await getDb().$transaction(async (tx) => {
      const copy = await tx.mobilisation.create({
        data: {
          slug,
          title,
          campaignId,
          priority: m.priority,
          shareWindowMinutes: m.shareWindowMinutes,
          createdById: actor.id,
        },
      });
      newId = copy.id;
      for (const v of m.variants) {
        await tx.variant.create({
          data: {
            mobilisationId: copy.id,
            locale: v.locale,
            regionCode: v.regionCode,
            isDefault: v.isDefault,
            caption: v.caption,
            hashtags: v.hashtags,
            ctaLabel: v.ctaLabel,
            ctaUrl: v.ctaUrl,
            altText: v.altText,
            mediaItems: {
              create: v.mediaItems.map((i) => ({
                type: i.type,
                position: i.position,
                assetId: i.assetId,
              })),
            },
          },
        });
      }
      await recordAudit(
        {
          adminId: actor.id,
          action: 'mobilisation.duplicate',
          entityType: 'mobilisation',
          entityId: copy.id,
          after: { ...mobilisationSnapshot(copy), duplicatedFrom: m.id },
          ip: actor.ip,
        },
        tx,
      );
    });
  } catch (error) {
    rethrowUnique(error, 'SLUG_TAKEN', `The slug "${slug}" is already used.`, {
      field: 'slug',
      slug,
    });
  }
  return detailDto(newId, actor, deps);
}

// ───────────────────────────── comments / preview ─────────────────────────────

export async function listComments(id: string, query: { cursor?: string; limit: number }) {
  await loadOr404(id);
  const page = toPage(
    await mobilisationRepo.listComments(id, query.cursor, query.limit),
    query.limit,
  );
  return {
    items: page.items.map((c) => ({
      id: c.id,
      body: c.body,
      admin: c.admin,
      createdAt: c.createdAt.toISOString(),
    })),
    nextCursor: page.nextCursor,
  };
}

/**
 * Exactly the JSON the public API will return once this mobilisation is live, for the chosen
 * variant (?variantId=) or the one a visitor with ?locale=&region= would get.
 */
export async function previewMobilisation(
  id: string,
  query: PreviewQuery,
  deps: MobilisationDeps = defaultDeps,
): Promise<PublicResponse> {
  const [m, settings] = await Promise.all([loadOr404(id), deps.settings()]);
  const variant = query.variantId
    ? m.variants.find((v) => v.id === query.variantId)
    : selectVariant(m.variants, query.locale, query.region);
  if (!variant) throw notFound('Variant');

  const now = deps.now();
  return buildPublicResponse({
    state: 'live',
    now,
    // A draft without a time yet previews as if it went live now.
    mobilisation: { ...m, goLiveAt: m.goLiveAt ?? now },
    variant,
    opts: {
      delivery: deps.delivery(),
      defaultShareWindowMinutes: settings.shareWindowMinutes,
      captionFooter: settings.captionFooter,
    },
  });
}

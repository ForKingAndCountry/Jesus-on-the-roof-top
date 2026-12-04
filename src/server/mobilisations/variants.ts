import { businessRule, notFound, validation } from '@/lib/errors';
import { auditDiff } from '@/server/audit/diff';
import { recordAudit } from '@/server/audit/service';
import {
  assertRegionExists,
  defaultDeps,
  editMobilisation,
  rethrowUnique,
  variantSnapshot,
  type Actor,
  type MobilisationDeps,
  type MobilisationDto,
} from './core';
import type { MobilisationDetailRow } from './repo';
import {
  variantIssues,
  type CreateVariantInput,
  type SetMediaInput,
  type UpdateVariantInput,
} from './schemas';
import { assertCanDelete } from './variant-rules';

/**
 * Variants (language/region versions) and their ordered media. Every change goes through
 * editMobilisation(), so the state machine applies: e.g. editing a scheduled mobilisation's
 * variant sends it back to review, and a live one needs an approver.
 * Each returns the whole mobilisation, so the admin UI sees any status change at once.
 */

const variantExists = (v: { locale: string; regionCode?: string | null }) =>
  [
    'VARIANT_EXISTS',
    `There is already a ${v.locale}${v.regionCode ? `/${v.regionCode}` : ''} version.`,
    { fields: ['locale', 'regionCode'] },
  ] as const;

function findVariant(m: MobilisationDetailRow, variantId: string) {
  const v = m.variants.find((x) => x.id === variantId);
  if (!v) throw notFound('Variant');
  return v;
}

export function createVariant(
  mobilisationId: string,
  input: CreateVariantInput,
  actor: Actor,
  deps: MobilisationDeps = defaultDeps,
): Promise<MobilisationDto> {
  return editMobilisation(mobilisationId, actor, deps, async (tx) => {
    const issues = variantIssues({
      ctaLabel: input.ctaLabel ?? null,
      ctaUrl: input.ctaUrl ?? null,
    });
    if (issues.length) throw validation(undefined, issues);
    await assertRegionExists(input.regionCode, tx);

    // Only one default: unset the old one first so the unique index never sees two.
    if (input.isDefault) {
      await tx.variant.updateMany({
        where: { mobilisationId, isDefault: true },
        data: { isDefault: false },
      });
    }
    try {
      const v = await tx.variant.create({
        data: {
          mobilisationId,
          locale: input.locale,
          regionCode: input.regionCode ?? null,
          isDefault: input.isDefault ?? false,
          caption: input.caption ?? '',
          hashtags: input.hashtags ?? [],
          ctaLabel: input.ctaLabel ?? null,
          ctaUrl: input.ctaUrl ?? null,
          altText: input.altText ?? null,
        },
      });
      await recordAudit(
        {
          adminId: actor.id,
          action: 'variant.create',
          entityType: 'variant',
          entityId: v.id,
          after: { mobilisationId, ...variantSnapshot(v) },
          ip: actor.ip,
        },
        tx,
      );
    } catch (error) {
      rethrowUnique(error, ...variantExists(input));
    }
    return true;
  });
}

export function updateVariant(
  mobilisationId: string,
  variantId: string,
  input: UpdateVariantInput,
  actor: Actor,
  deps: MobilisationDeps = defaultDeps,
): Promise<MobilisationDto> {
  return editMobilisation(mobilisationId, actor, deps, async (tx, m) => {
    const current = findVariant(m, variantId);
    const before = variantSnapshot(current);
    const after = { ...before };
    for (const key of Object.keys(input) as (keyof UpdateVariantInput)[]) {
      if (input[key] !== undefined) (after as Record<string, unknown>)[key] = input[key];
    }
    if (Object.keys(auditDiff(before, after).after ?? {}).length === 0) return false;

    const issues = variantIssues(after);
    if (issues.length) throw validation(undefined, issues);
    if (after.regionCode !== before.regionCode) await assertRegionExists(after.regionCode, tx);

    if (input.isDefault && !current.isDefault) {
      await tx.variant.updateMany({
        where: { mobilisationId, isDefault: true },
        data: { isDefault: false },
      });
    }
    try {
      await tx.variant.update({
        where: { id: variantId },
        data: {
          locale: after.locale,
          regionCode: after.regionCode,
          isDefault: after.isDefault,
          caption: after.caption,
          hashtags: after.hashtags,
          ctaLabel: after.ctaLabel,
          ctaUrl: after.ctaUrl,
          altText: after.altText,
        },
      });
    } catch (error) {
      rethrowUnique(error, ...variantExists(after));
    }
    await recordAudit(
      {
        adminId: actor.id,
        action: 'variant.update',
        entityType: 'variant',
        entityId: variantId,
        before: { mobilisationId, ...before },
        after: { mobilisationId, ...after },
        ip: actor.ip,
      },
      tx,
    );
    return true;
  });
}

export function deleteVariant(
  mobilisationId: string,
  variantId: string,
  actor: Actor,
  deps: MobilisationDeps = defaultDeps,
): Promise<MobilisationDto> {
  return editMobilisation(mobilisationId, actor, deps, async (tx, m) => {
    const current = findVariant(m, variantId);
    assertCanDelete(m.variants, variantId);
    await tx.variant.delete({ where: { id: variantId } });
    await recordAudit(
      {
        adminId: actor.id,
        action: 'variant.delete',
        entityType: 'variant',
        entityId: variantId,
        before: { mobilisationId, ...variantSnapshot(current) },
        ip: actor.ip,
      },
      tx,
    );
    return true;
  });
}

/** Phase 1 shares images only; the list and the type field are ready for more. */
const SUPPORTED_MEDIA_TYPES = new Set(['image']);

/** Replaces the variant's media with this ordered list (position = index). */
export function setVariantMedia(
  mobilisationId: string,
  variantId: string,
  input: SetMediaInput,
  actor: Actor,
  deps: MobilisationDeps = defaultDeps,
): Promise<MobilisationDto> {
  return editMobilisation(mobilisationId, actor, deps, async (tx, m) => {
    const current = findVariant(m, variantId);

    const unsupported = input.items.filter((i) => !SUPPORTED_MEDIA_TYPES.has(i.type));
    if (unsupported.length) {
      throw businessRule('MEDIA_TYPE_NOT_SUPPORTED', 'Only images can be shared for now.', {
        types: [...new Set(unsupported.map((i) => i.type))],
      });
    }
    const assetIds = input.items.map((i) => i.assetId);
    const found = await tx.asset.findMany({
      where: { id: { in: assetIds } },
      select: { id: true },
    });
    const missing = assetIds.filter((a) => !found.some((f) => f.id === a));
    if (missing.length) {
      throw businessRule('ASSET_NOT_FOUND', 'Some images do not exist (upload them first).', {
        assetIds: missing,
      });
    }

    const before = current.mediaItems.map((i) => ({ type: i.type, assetId: i.assetId }));
    const after = input.items.map((i) => ({ type: i.type, assetId: i.assetId }));
    if (JSON.stringify(before) === JSON.stringify(after)) return false;

    await tx.mediaItem.deleteMany({ where: { variantId } });
    await tx.mediaItem.createMany({
      data: input.items.map((i, position) => ({
        variantId,
        type: i.type,
        assetId: i.assetId,
        position,
      })),
    });
    await recordAudit(
      {
        adminId: actor.id,
        action: 'variant.media.set',
        entityType: 'variant',
        entityId: variantId,
        before: { mobilisationId, media: before },
        after: { mobilisationId, media: after },
        ip: actor.ip,
      },
      tx,
    );
    return true;
  });
}

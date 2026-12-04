import { z } from 'zod';
import { MobilisationStatus } from '@/generated/prisma/enums';
import { paginationQuery } from '@/lib/pagination';
import { hashtagList, httpsUrl, isoDateTime, optionalText } from '@/lib/validation';
import { SLUG_MAX, SLUG_MIN, SLUG_PATTERN } from '@/server/campaigns/slug';

// ───────────────────────────── shared fields ─────────────────────────────

const title = z
  .string()
  .trim()
  .min(3, 'Title must be at least 3 characters.')
  .max(120, 'Title must be at most 120 characters.');

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .min(SLUG_MIN, `Slug must be at least ${SLUG_MIN} characters.`)
  .max(SLUG_MAX, `Slug must be at most ${SLUG_MAX} characters.`)
  .regex(SLUG_PATTERN, 'Use lowercase letters, numbers and single hyphens, e.g. "easter-2027".');

const id = z.uuid('Must be an id.');

/** Language, optionally with a country: "en", "fr", "pt-BR" (stored as typed: lower-UPPER). */
export const locale = z
  .string()
  .trim()
  .regex(/^[a-zA-Z]{2,3}(-[a-zA-Z]{2})?$/, 'Use a language code such as "en", "fr" or "pt-BR".')
  .transform((s) => {
    const [lang, country] = s.split('-');
    return country ? `${lang!.toLowerCase()}-${country.toUpperCase()}` : lang!.toLowerCase();
  });

/** Region code from the regions table (ISO country code or a custom field code). */
export const regionCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9_-]{2,20}$/, 'Use a region code such as "NG".');

const mobilisationFields = {
  title,
  slug,
  campaignId: id.nullable(),
  goLiveAt: isoDateTime.nullable(),
  endsAt: isoDateTime.nullable(),
  priority: z.number().int().min(-1000).max(1000),
  shareWindowMinutes: z
    .number()
    .int()
    .min(1)
    .max(7 * 24 * 60)
    .nullable(),
};

export const MAX_CAPTION = 2200; // Instagram's caption limit, the strictest of the four
export const MAX_HASHTAGS = 30; // Instagram's limit

const variantFields = {
  locale,
  regionCode: regionCode.nullable(),
  caption: z.string().trim().max(MAX_CAPTION, `Caption must be at most ${MAX_CAPTION} characters.`),
  hashtags: hashtagList(MAX_HASHTAGS),
  ctaLabel: optionalText(40),
  ctaUrl: httpsUrl.nullable(),
  altText: optionalText(1000),
};

// ───────────────────────────── mobilisations ─────────────────────────────

const variantContent = z
  .object({
    locale: variantFields.locale.optional(),
    regionCode: variantFields.regionCode.optional(),
    caption: variantFields.caption.optional(),
    hashtags: variantFields.hashtags.optional(),
    ctaLabel: variantFields.ctaLabel.optional(),
    ctaUrl: variantFields.ctaUrl.optional(),
    altText: variantFields.altText.optional(),
  })
  .strict();

/**
 * POST /admin/mobilisations. Creates the default variant too (locale "en", all regions, unless
 * `variant` says otherwise). Slug is generated from the title when omitted.
 */
export const createMobilisationBody = z
  .object({
    title: mobilisationFields.title,
    slug: mobilisationFields.slug.optional(),
    campaignId: mobilisationFields.campaignId.optional(),
    goLiveAt: mobilisationFields.goLiveAt.optional(),
    endsAt: mobilisationFields.endsAt.optional(),
    priority: mobilisationFields.priority.optional(),
    shareWindowMinutes: mobilisationFields.shareWindowMinutes.optional(),
    variant: variantContent.optional(),
  })
  .strict();

/** PATCH /admin/mobilisations/{id}: any subset; null clears. Status changes use the actions. */
export const updateMobilisationBody = z
  .object({
    title: mobilisationFields.title.optional(),
    slug: mobilisationFields.slug.optional(),
    campaignId: mobilisationFields.campaignId.optional(),
    goLiveAt: mobilisationFields.goLiveAt.optional(),
    endsAt: mobilisationFields.endsAt.optional(),
    priority: mobilisationFields.priority.optional(),
    shareWindowMinutes: mobilisationFields.shareWindowMinutes.optional(),
  })
  .strict();

const statusList = z
  .string()
  .transform((s) => s.split(',').map((x) => x.trim()))
  .pipe(z.array(z.enum(MobilisationStatus)).min(1));

export const listMobilisationsQuery = paginationQuery.extend({
  /** One or more, comma-separated: ?status=scheduled,live */
  status: statusList.optional(),
  /** A campaign id, or "none" for standalone mobilisations. */
  campaignId: z.union([z.literal('none'), id]).optional(),
  /** goLiveAt range (inclusive from, exclusive to). */
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

export const returnBody = z
  .object({
    comment: z
      .string()
      .trim()
      .min(1, 'Say what needs to change.')
      .max(2000, 'Comment must be at most 2000 characters.'),
  })
  .strict();

export const previewQuery = z.object({
  variantId: id.optional(),
  locale: locale.optional(),
  region: regionCode.optional(),
});

// ───────────────────────────── variants ─────────────────────────────

export const createVariantBody = z
  .object({
    locale: variantFields.locale,
    regionCode: variantFields.regionCode.optional(),
    caption: variantFields.caption.optional(),
    hashtags: variantFields.hashtags.optional(),
    ctaLabel: variantFields.ctaLabel.optional(),
    ctaUrl: variantFields.ctaUrl.optional(),
    altText: variantFields.altText.optional(),
    /** true = this becomes the default variant (the previous default stops being one). */
    isDefault: z.boolean().optional(),
  })
  .strict();

export const updateVariantBody = z
  .object({
    locale: variantFields.locale.optional(),
    regionCode: variantFields.regionCode.optional(),
    caption: variantFields.caption.optional(),
    hashtags: variantFields.hashtags.optional(),
    ctaLabel: variantFields.ctaLabel.optional(),
    ctaUrl: variantFields.ctaUrl.optional(),
    altText: variantFields.altText.optional(),
    /** Only `true` (make this the default). To change the default, set it on another variant. */
    isDefault: z
      .literal(true, { error: 'To change the default, make another variant the default.' })
      .optional(),
  })
  .strict();

export const MAX_MEDIA_ITEMS = 10; // the largest carousel the platforms accept

/** PUT .../media: the full ordered list; replaces what was there. */
export const setMediaBody = z
  .object({
    items: z
      .array(
        z
          .object({
            type: z.enum(['image', 'video', 'text']),
            assetId: id,
          })
          .strict(),
      )
      .max(MAX_MEDIA_ITEMS, `At most ${MAX_MEDIA_ITEMS} items.`)
      .refine((items) => new Set(items.map((i) => i.assetId)).size === items.length, {
        message: 'The same image can only be used once per variant.',
      }),
  })
  .strict();

export type CreateMobilisationInput = z.infer<typeof createMobilisationBody>;
export type UpdateMobilisationInput = z.infer<typeof updateMobilisationBody>;
export type ListMobilisationsQuery = z.infer<typeof listMobilisationsQuery>;
export type CreateVariantInput = z.infer<typeof createVariantBody>;
export type UpdateVariantInput = z.infer<typeof updateVariantBody>;
export type SetMediaInput = z.infer<typeof setMediaBody>;
export type PreviewQuery = z.infer<typeof previewQuery>;

// ───────────────────────────── cross-field rules ─────────────────────────────

type Issue = { path: string; code: string; message: string };

/** Checked on the merged record (create and PATCH). */
export function mobilisationIssues(m: { goLiveAt: Date | null; endsAt: Date | null }): Issue[] {
  if (m.endsAt && !m.goLiveAt) {
    return [{ path: 'endsAt', code: 'custom', message: 'Set a go-live time before an end time.' }];
  }
  if (m.goLiveAt && m.endsAt && m.endsAt <= m.goLiveAt) {
    return [
      { path: 'endsAt', code: 'custom', message: 'The end time must be after the go-live time.' },
    ];
  }
  return [];
}

export function variantIssues(v: { ctaLabel: string | null; ctaUrl: string | null }): Issue[] {
  if (v.ctaLabel && !v.ctaUrl) {
    return [
      {
        path: 'ctaUrl',
        code: 'custom',
        message: 'Add a link for the call-to-action label, or remove the label.',
      },
    ];
  }
  return [];
}

import { z } from 'zod';
import { paginationQuery } from '@/lib/pagination';
import { hashtagList, httpsUrl, isoDateTime, optionalText } from '@/lib/validation';
import { SLUG_MAX, SLUG_MIN, SLUG_PATTERN } from './slug';

const name = z
  .string()
  .trim()
  .min(3, 'Name must be at least 3 characters.')
  .max(120, 'Name must be at most 120 characters.');

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .min(SLUG_MIN, `Slug must be at least ${SLUG_MIN} characters.`)
  .max(SLUG_MAX, `Slug must be at most ${SLUG_MAX} characters.`)
  .regex(SLUG_PATTERN, 'Use lowercase letters, numbers and single hyphens, e.g. "mlr-2026".');

const fields = {
  name,
  slug,
  description: optionalText(500),
  eventStartsAt: isoDateTime.nullable(),
  eventEndsAt: isoDateTime.nullable(),
  defaultCtaLabel: optionalText(40),
  defaultCtaUrl: httpsUrl.nullable(),
  defaultHashtags: hashtagList(10),
};

/** POST /admin/campaigns. Slug is optional: generated from the name when omitted. */
export const createCampaignBody = z
  .object({
    name: fields.name,
    slug: fields.slug.optional(),
    description: fields.description.optional(),
    eventStartsAt: fields.eventStartsAt.optional(),
    eventEndsAt: fields.eventEndsAt.optional(),
    defaultCtaLabel: fields.defaultCtaLabel.optional(),
    defaultCtaUrl: fields.defaultCtaUrl.optional(),
    defaultHashtags: fields.defaultHashtags.optional(),
  })
  .strict();

/**
 * PATCH /admin/campaigns/{id}: any subset; null clears an optional field.
 * Status is not editable here: use /archive and /unarchive.
 */
export const updateCampaignBody = z
  .object({
    name: fields.name.optional(),
    slug: fields.slug.optional(),
    description: fields.description.optional(),
    eventStartsAt: fields.eventStartsAt.optional(),
    eventEndsAt: fields.eventEndsAt.optional(),
    defaultCtaLabel: fields.defaultCtaLabel.optional(),
    defaultCtaUrl: fields.defaultCtaUrl.optional(),
    defaultHashtags: fields.defaultHashtags.optional(),
  })
  .strict();

export const listCampaignsQuery = paginationQuery.extend({
  status: z.enum(['active', 'archived']).optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

export type CreateCampaignInput = z.infer<typeof createCampaignBody>;
export type UpdateCampaignInput = z.infer<typeof updateCampaignBody>;
export type ListCampaignsQuery = z.infer<typeof listCampaignsQuery>;

/** Rules that look at several fields together; checked on the merged record (create and PATCH). */
export type CampaignRuleFields = {
  eventStartsAt: Date | null;
  eventEndsAt: Date | null;
  defaultCtaLabel: string | null;
  defaultCtaUrl: string | null;
};

export function crossFieldIssues(c: CampaignRuleFields) {
  const issues: { path: string; code: string; message: string }[] = [];
  if (c.eventStartsAt && c.eventEndsAt && c.eventEndsAt < c.eventStartsAt) {
    issues.push({
      path: 'eventEndsAt',
      code: 'custom',
      message: 'The event cannot end before it starts.',
    });
  }
  if (c.defaultCtaLabel && !c.defaultCtaUrl) {
    issues.push({
      path: 'defaultCtaUrl',
      code: 'custom',
      message: 'Add a link for the call-to-action label, or remove the label.',
    });
  }
  return issues;
}

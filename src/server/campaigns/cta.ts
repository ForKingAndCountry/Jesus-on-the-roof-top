import { dedupeHashtags } from '@/lib/validation';

/**
 * Call to action and hashtags for a mobilisation (product rule 2): the variant's own values win,
 * else the campaign's defaults, else nothing. Standalone mobilisations pass campaign = null.
 */

export type CtaSource = { ctaLabel: string | null; ctaUrl: string | null };
export type CampaignDefaults = {
  defaultCtaLabel: string | null;
  defaultCtaUrl: string | null;
  defaultHashtags: readonly string[];
};
export type Cta = { label: string | null; url: string };

/**
 * The CTA is resolved as a PAIR: a variant with its own link uses its own label too, so a
 * campaign's "Register for MLR 2026" label is never shown on a variant's different link.
 * A null label means "use the page's default wording" (frontend translation).
 */
export function resolveCta(
  variant: CtaSource | null | undefined,
  campaign: Pick<CampaignDefaults, 'defaultCtaLabel' | 'defaultCtaUrl'> | null | undefined,
): Cta | null {
  if (variant?.ctaUrl) return { label: variant.ctaLabel ?? null, url: variant.ctaUrl };
  if (campaign?.defaultCtaUrl) {
    return { label: campaign.defaultCtaLabel ?? null, url: campaign.defaultCtaUrl };
  }
  return null;
}

/**
 * Variant hashtags first, then the campaign's defaults; duplicates removed ignoring case
 * (#MLR2026 and #mlr2026 are the same tag on every platform).
 */
export function resolveHashtags(
  variant: { hashtags: readonly string[] } | null | undefined,
  campaign: Pick<CampaignDefaults, 'defaultHashtags'> | null | undefined,
): string[] {
  return dedupeHashtags([...(variant?.hashtags ?? []), ...(campaign?.defaultHashtags ?? [])]);
}

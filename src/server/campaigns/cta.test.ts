import { describe, expect, it } from 'vitest';
import { resolveCta, resolveHashtags } from './cta';

const campaign = {
  defaultCtaLabel: 'Register for MLR 2026',
  defaultCtaUrl: 'https://example.org/mlr/register',
  defaultHashtags: ['MLR2026', 'JesusOnTheRooftop'],
};
const noVariantCta = { ctaLabel: null, ctaUrl: null, hashtags: [] as string[] };

describe('resolveCta: variant, else campaign, else none', () => {
  it('uses the variant CTA when the variant has a link', () => {
    expect(
      resolveCta({ ctaLabel: 'Watch live', ctaUrl: 'https://example.org/live' }, campaign),
    ).toEqual({ label: 'Watch live', url: 'https://example.org/live' });
  });

  it("never mixes the campaign label with the variant's link", () => {
    expect(resolveCta({ ctaLabel: null, ctaUrl: 'https://example.org/live' }, campaign)).toEqual({
      label: null,
      url: 'https://example.org/live',
    });
  });

  it('falls back to the campaign defaults', () => {
    expect(resolveCta(noVariantCta, campaign)).toEqual({
      label: 'Register for MLR 2026',
      url: 'https://example.org/mlr/register',
    });
  });

  it('ignores a variant label that has no link', () => {
    expect(resolveCta({ ctaLabel: 'Orphan label', ctaUrl: null }, campaign)?.label).toBe(
      'Register for MLR 2026',
    );
  });

  it('returns null for a standalone mobilisation with no CTA', () => {
    expect(resolveCta(noVariantCta, null)).toBeNull();
    expect(resolveCta(null, undefined)).toBeNull();
  });

  it('returns null when the campaign has a label but no link', () => {
    expect(
      resolveCta(noVariantCta, { defaultCtaLabel: 'Register', defaultCtaUrl: null }),
    ).toBeNull();
  });
});

describe('resolveHashtags: merge and de-duplicate', () => {
  it('puts variant tags first, then campaign tags, without duplicates (case-insensitive)', () => {
    expect(resolveHashtags({ hashtags: ['Lagos', 'mlr2026'] }, campaign)).toEqual([
      'Lagos',
      'mlr2026',
      'JesusOnTheRooftop',
    ]);
  });

  it('works for standalone mobilisations and empty lists', () => {
    expect(resolveHashtags({ hashtags: ['Easter'] }, null)).toEqual(['Easter']);
    expect(resolveHashtags(null, null)).toEqual([]);
    expect(resolveHashtags({ hashtags: [] }, campaign)).toEqual(['MLR2026', 'JesusOnTheRooftop']);
  });
});

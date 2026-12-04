import { describe, expect, it } from 'vitest';
import { nextPreviousSlugs, pickAvailableSlug, SLUG_MAX, SLUG_PATTERN, slugify } from './slug';

describe('slugify', () => {
  it.each([
    ['MLR 2026 – Ministers Leadership Retreat', 'mlr-2026-ministers-leadership-retreat'],
    ['  Easter   Conference!! ', 'easter-conference'],
    ['Réveil à Abidjan', 'reveil-a-abidjan'],
    ['Youth & Young Adults', 'youth-and-young-adults'],
    ['Lagos/Accra 2027', 'lagos-accra-2027'],
  ])('%s → %s', (input, expected) => {
    expect(slugify(input)).toBe(expected);
    expect(expected).toMatch(SLUG_PATTERN);
  });

  it('falls back to a generic slug for names with no Latin letters or digits', () => {
    expect(slugify('ምስክርነት')).toBe('campaign');
    expect(slugify('A')).toBe('campaign-a');
  });

  it('caps the length, preferring a word boundary, with no trailing hyphen', () => {
    const slug = slugify('word '.repeat(40));
    expect(slug.length).toBeLessThanOrEqual(SLUG_MAX);
    expect(slug).toMatch(SLUG_PATTERN);
    expect(slug.endsWith('word')).toBe(true);
  });
});

describe('pickAvailableSlug', () => {
  const takenSet = (...slugs: string[]) => {
    const set = new Set(slugs);
    return async (s: string) => set.has(s);
  };

  it('uses the base when free', async () => {
    expect(await pickAvailableSlug('mlr-2026', takenSet())).toBe('mlr-2026');
  });

  it('adds -2, -3 ... until free', async () => {
    expect(await pickAvailableSlug('mlr-2026', takenSet('mlr-2026', 'mlr-2026-2'))).toBe(
      'mlr-2026-3',
    );
  });

  it('keeps suffixed slugs within the maximum length', async () => {
    const base = 'a'.repeat(SLUG_MAX);
    const slug = await pickAvailableSlug(base, takenSet(base));
    expect(slug.length).toBeLessThanOrEqual(SLUG_MAX);
    expect(slug.endsWith('-2')).toBe(true);
  });

  it('gives up after too many attempts', async () => {
    await expect(pickAvailableSlug('x', async () => true, 3)).rejects.toThrow(/No free slug/);
  });
});

describe('previous slugs after a slug change', () => {
  it('keeps the old slug so old links redirect', () => {
    expect(nextPreviousSlugs([], 'mlr', 'mlr-2026')).toEqual(['mlr']);
  });

  it('moving back to an old slug removes it from the redirect list', () => {
    expect(nextPreviousSlugs(['mlr'], 'mlr-2026', 'mlr')).toEqual(['mlr-2026']);
  });

  it('does not duplicate entries and ignores no-op changes', () => {
    expect(nextPreviousSlugs(['a', 'b'], 'a', 'c')).toEqual(['a', 'b']);
    expect(nextPreviousSlugs(['a'], 'b', 'b')).toEqual(['a']);
  });
});

import { describe, expect, it } from 'vitest';
import { createCampaignBody, crossFieldIssues, updateCampaignBody } from './schemas';

const paths = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  (result.error?.issues ?? []).map((i) => i.path.join('.')).sort();

describe('campaign validation', () => {
  it('accepts a full valid campaign and normalises it', () => {
    const parsed = createCampaignBody.parse({
      name: '  MLR 2026  ',
      slug: 'MLR-2026',
      description: '',
      eventStartsAt: '2026-06-01T09:00:00+01:00',
      defaultCtaLabel: 'Register',
      defaultCtaUrl: 'https://example.org/register',
      defaultHashtags: ['#MLR2026', 'mlr2026', 'Rooftop'],
    });
    expect(parsed).toMatchObject({
      name: 'MLR 2026',
      slug: 'mlr-2026',
      description: null,
      defaultHashtags: ['MLR2026', 'Rooftop'],
    });
    expect(parsed.eventStartsAt?.toISOString()).toBe('2026-06-01T08:00:00.000Z');
  });

  it.each([
    [{ name: 'ab' }, ['name']],
    [{ name: 'x'.repeat(121) }, ['name']],
    [{ name: 'Valid', slug: 'Not a slug!' }, ['slug']],
    [{ name: 'Valid', slug: 'a--b' }, ['slug']],
    [{ name: 'Valid', description: 'x'.repeat(501) }, ['description']],
    [{ name: 'Valid', defaultCtaLabel: 'x'.repeat(41) }, ['defaultCtaLabel']],
    [{ name: 'Valid', defaultCtaUrl: 'http://example.org' }, ['defaultCtaUrl']],
    [{ name: 'Valid', defaultCtaUrl: 'javascript:alert(1)' }, ['defaultCtaUrl']],
    [{ name: 'Valid', defaultHashtags: ['two words'] }, ['defaultHashtags.0']],
    [
      { name: 'Valid', defaultHashtags: Array.from({ length: 11 }, (_, i) => `t${i}`) },
      ['defaultHashtags'],
    ],
    [{ name: 'Valid', eventStartsAt: '2026-06-01' }, ['eventStartsAt']],
  ])('rejects %j', (input, expectedPaths) => {
    expect(paths(createCampaignBody.safeParse(input))).toEqual(expectedPaths);
  });

  it('rejects unknown fields such as status (use /archive instead)', () => {
    expect(updateCampaignBody.safeParse({ status: 'archived' }).success).toBe(false);
  });

  it('lets PATCH clear optional fields with null', () => {
    expect(updateCampaignBody.parse({ defaultCtaUrl: null, eventEndsAt: null })).toEqual({
      defaultCtaUrl: null,
      eventEndsAt: null,
    });
  });
});

describe('cross-field rules', () => {
  const base = {
    eventStartsAt: null,
    eventEndsAt: null,
    defaultCtaLabel: null,
    defaultCtaUrl: null,
  };

  it('the event cannot end before it starts (same instant is fine)', () => {
    const start = new Date('2026-06-01T09:00:00Z');
    expect(
      crossFieldIssues({
        ...base,
        eventStartsAt: start,
        eventEndsAt: new Date('2026-05-31T09:00:00Z'),
      }),
    ).toEqual([expect.objectContaining({ path: 'eventEndsAt' })]);
    expect(crossFieldIssues({ ...base, eventStartsAt: start, eventEndsAt: start })).toEqual([]);
  });

  it('a CTA label needs a link; a link alone is fine (default wording)', () => {
    expect(crossFieldIssues({ ...base, defaultCtaLabel: 'Register' })).toEqual([
      expect.objectContaining({ path: 'defaultCtaUrl' }),
    ]);
    expect(crossFieldIssues({ ...base, defaultCtaUrl: 'https://example.org' })).toEqual([]);
  });
});

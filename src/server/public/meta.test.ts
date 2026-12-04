import { describe, expect, it, vi } from 'vitest';
import { min, record } from '@/lib/testing/public';
import { SETTING_DEFAULTS } from '@/server/settings/service';
import { describe as describeCaption, getShareMeta } from './meta';
import type { StoredRecord } from './repo';
import type { PublicDeps } from './service';

vi.mock('@/lib/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/env')>();
  return {
    ...actual,
    getEnv: () => ({
      APP_BASE_URL: 'https://api.example.org',
      PUBLIC_SITE_URL: 'https://rooftop.example.org',
    }),
  };
});

const deps = (rows: StoredRecord[]): PublicDeps => ({
  now: () => min(10),
  settings: async () => SETTING_DEFAULTS,
  delivery: () => 'cloudinary',
  timeline: async () => rows,
  mobilisation: async (slug) =>
    rows.find((r) => r.slug === slug) ?? rows.find((r) => r.previousSlugs.includes(slug)) ?? null,
  campaign: async () => null,
});

describe('getShareMeta', () => {
  it('live: title, description from the caption, og image, canonical URL', async () => {
    const meta = await getShareMeta('x', undefined, deps([record('x', { start: 0 })]));
    expect(meta).toMatchObject({
      title: 'Title x',
      description: 'Jesus is Lord',
      canonicalUrl: 'https://rooftop.example.org/m/x',
      robots: 'index',
      image: { width: 1200, height: 630, alt: 'A man on a rooftop' },
      twitter: { card: 'summary_large_image' },
      openGraph: { url: 'https://rooftop.example.org/m/x', locale: 'en' },
    });
    expect(meta?.image?.url).toContain('/og/');
  });

  it('upcoming: the title only, no image or description, noindex', async () => {
    const meta = await getShareMeta('x', undefined, deps([record('x', { start: 60 })]));
    expect(meta).toMatchObject({
      title: 'Title x',
      description: null,
      image: null,
      robots: 'noindex',
      twitter: { card: 'summary', images: [] },
      openGraph: { images: [] },
    });
    expect(JSON.stringify(meta)).not.toMatch(/Jesus is Lord|cloudinary/);
  });

  it('hidden or unknown: null', async () => {
    expect(
      await getShareMeta('x', undefined, deps([record('x', { status: 'unpublished' })])),
    ).toBeNull();
    expect(await getShareMeta('nope', undefined, deps([]))).toBeNull();
  });

  it('old slug: canonical is the current one', async () => {
    const meta = await getShareMeta(
      'old',
      undefined,
      deps([record('new', { start: 0, previousSlugs: ['old'] })]),
    );
    expect(meta?.canonicalUrl).toBe('https://rooftop.example.org/m/new');
  });
});

describe('description', () => {
  it('drops hashtags, collapses spaces, cuts long text at a word', () => {
    expect(describeCaption('Pray  with us\n#rooftop #MLR2026')).toBe('Pray with us');
    expect(describeCaption('#only #tags')).toBeNull();
    const long = describeCaption('word '.repeat(80))!;
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long.endsWith('word…')).toBe(true);
  });
});

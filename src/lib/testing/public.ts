import type { MobilisationStatus } from '@/generated/prisma/enums';
import type { StoredRecord } from '@/server/public/repo';

/** Test rows shaped like repo.ts output (JSON-safe, as they come out of the data cache). */
const rendition = (name: string, width: number, height: number) => ({
  url: `https://res.cloudinary.com/demo/image/upload/${name}/rooftop/test/img.jpg`,
  format: 'jpg',
  width,
  height,
  provider: 'cloudinary',
});

export const RENDITIONS = {
  display: rendition('display', 1080, 1350),
  display_small: rendition('display_small', 540, 675),
  share: rendition('share', 1080, 1350),
  og: rendition('og', 1200, 630),
};

type VariantInput = Partial<StoredRecord['variants'][number]>;

export function variant(v: VariantInput = {}): StoredRecord['variants'][number] {
  return {
    locale: 'en',
    regionCode: null,
    isDefault: true,
    caption: 'Jesus is Lord #rooftop',
    hashtags: ['rooftop'],
    ctaLabel: null,
    ctaUrl: null,
    altText: 'A man on a rooftop',
    mediaItems: [{ type: 'image', position: 0, asset: { renditions: RENDITIONS } }],
    ...v,
  };
}

export const T0 = Date.UTC(2026, 11, 24, 18, 0, 0);
export const min = (m: number) => new Date(T0 + m * 60_000);

export function record(
  slug: string,
  opts: {
    status?: MobilisationStatus;
    start?: number | null;
    end?: number | null;
    priority?: number;
    variants?: StoredRecord['variants'];
    previousSlugs?: string[];
    campaign?: StoredRecord['campaign'];
  } = {},
): StoredRecord {
  const start = opts.start === undefined ? 0 : opts.start;
  return {
    title: `Title ${slug}`,
    slug,
    previousSlugs: opts.previousSlugs ?? [],
    status: opts.status ?? 'scheduled',
    goLiveAt: start === null ? null : min(start).toISOString(),
    endsAt: opts.end == null ? null : min(opts.end).toISOString(),
    priority: opts.priority ?? 0,
    shareWindowMinutes: null,
    campaign: opts.campaign ?? null,
    variants: opts.variants ?? [variant()],
  };
}

export const campaign = {
  name: 'MLR 2026',
  slug: 'mlr-2026',
  defaultCtaLabel: 'Register',
  defaultCtaUrl: 'https://example.org/mlr',
  defaultHashtags: ['MLR2026'],
};

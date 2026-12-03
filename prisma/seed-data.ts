/**
 * Reference data the seed writes. Kept separate from seed.ts so it can be unit-tested
 * without a database.
 */
import type { ShareMethods } from '../src/server/platforms/share-methods';

export type SeedPlatform = {
  key: string;
  label: string;
  position: number;
  enabled: boolean;
  hintKey: string | null;
  methods: ShareMethods;
};

/** The four Phase 1 platforms, with the share methods from the Technical Specification. */
export const PLATFORMS: SeedPlatform[] = [
  {
    key: 'whatsapp',
    label: 'WhatsApp',
    position: 1,
    enabled: true,
    hintKey: null,
    methods: [
      { id: 'native-file', config: {} },
      { id: 'web-intent', config: { urlTemplate: 'https://wa.me/?text={caption}%20{url}' } },
      { id: 'download-open', config: { appUrl: 'whatsapp://', hintKey: 'share.hint.whatsapp' } },
    ],
  },
  {
    key: 'facebook',
    label: 'Facebook',
    position: 2,
    enabled: true,
    hintKey: null,
    methods: [
      { id: 'native-file', config: {} },
      {
        id: 'web-intent',
        config: { urlTemplate: 'https://www.facebook.com/sharer/sharer.php?u={url}' },
      },
      { id: 'download-open', config: { hintKey: 'share.hint.facebook' } },
    ],
  },
  {
    key: 'instagram',
    label: 'Instagram',
    position: 3,
    enabled: true,
    hintKey: 'share.hint.instagram',
    methods: [
      { id: 'native-file', config: {} },
      {
        id: 'download-open',
        config: { appUrl: 'instagram://app', hintKey: 'share.hint.instagram' },
      },
      { id: 'download-open', config: { hintKey: 'share.hint.instagram' } },
    ],
  },
  {
    key: 'tiktok',
    label: 'TikTok',
    position: 4,
    enabled: true,
    hintKey: 'share.hint.tiktok',
    methods: [
      { id: 'native-file', config: {} },
      { id: 'download-open', config: { appUrl: 'snssdk1233://', hintKey: 'share.hint.tiktok' } },
      { id: 'download-open', config: { hintKey: 'share.hint.tiktok' } },
    ],
  },
];

/** Default platform settings (Setting table, key → JSON value). */
export const DEFAULT_SETTINGS: Record<string, unknown> = {
  approvalRequired: true,
  shareWindowMinutes: 60,
  captionFooter: '',
  siteNotice: null,
  defaultLocale: 'en',
};

/** A few nations for stats now and regional scopes later. */
export const REGIONS = [
  { code: 'NG', name: 'Nigeria' },
  { code: 'GH', name: 'Ghana' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'US', name: 'United States' },
  { code: 'KE', name: 'Kenya' },
  { code: 'ZA', name: 'South Africa' },
];

export const SAMPLE_CAMPAIGN = {
  slug: 'mlr-2026',
  name: 'MLR 2026 – Ministers Leadership Retreat',
  description: 'Sample campaign created by the seed. Edit the dates and call to action.',
  defaultCtaLabel: 'Register for MLR 2026',
  defaultCtaUrl: 'https://example.org/mlr-2026/register',
  defaultHashtags: ['MLR2026', 'JesusOnTheRooftop'],
};

export const SAMPLE_MOBILISATION = {
  slug: 'mlr-2026-sample-draft',
  title: 'MLR 2026 – sample draft',
  caption: 'Sample caption created by the seed. Replace it, upload an image and submit for review.',
  altText: 'Placeholder: describe the image for screen-reader users.',
};

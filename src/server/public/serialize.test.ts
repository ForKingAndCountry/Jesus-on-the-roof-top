import { describe, expect, it } from 'vitest';
import {
  buildPublicResponse,
  serializeMobilisation,
  type SerializableMobilisation,
  type SerializableVariant,
} from './serialize';

const now = new Date('2026-12-24T18:05:00Z');
const r = (name: string, width: number, height: number) => ({
  url: `https://res.cloudinary.com/demo/image/upload/${name}/rooftop/production/abc`,
  format: 'jpg',
  width,
  height,
  provider: 'cloudinary',
  transformation: name,
});
const asset = {
  // Internal fields that must never appear publicly:
  id: 'asset-internal-id',
  originalKey: 'rooftop/production/abc',
  renditions: {
    display: r('d', 1080, 1350),
    display_small: r('ds', 640, 800),
    share: {
      ...r('s', 1080, 1350),
      mirror: { url: 'https://media.example.org/rooftop/a/share.jpg', key: 'rooftop/a/share.jpg' },
    },
    og: r('og', 1200, 630),
  },
};

// Admin-side rows carry lots of internal data; the serializer must drop all of it.
const mobilisation = {
  id: 'mob-internal-id',
  title: 'Christmas Eve',
  slug: 'christmas-eve',
  status: 'live',
  goLiveAt: new Date('2026-12-24T18:00:00Z'),
  endsAt: new Date('2026-12-24T18:30:00Z'),
  shareWindowMinutes: null,
  createdById: 'admin-secret-id',
  approvedById: 'approver-secret-id',
  goLiveJobId: 'qstash-job',
  campaign: {
    id: 'camp-internal-id',
    name: 'MLR 2026',
    slug: 'mlr-2026',
    status: 'active',
    defaultCtaLabel: 'Register',
    defaultCtaUrl: 'https://example.org/register',
    defaultHashtags: ['MLR2026'],
  },
} as unknown as SerializableMobilisation;

const variant = {
  id: 'variant-internal-id',
  locale: 'en',
  regionCode: null,
  isDefault: true,
  caption: 'He is born!',
  hashtags: ['Christmas', 'mlr2026'],
  ctaLabel: null,
  ctaUrl: null,
  altText: 'A manger at night',
  mediaItems: [
    { id: 'mi-2', type: 'image', position: 1, assetId: 'x', asset: { ...asset, id: 'second' } },
    { id: 'mi-1', type: 'image', position: 0, assetId: 'x', asset },
  ],
} as unknown as SerializableVariant;

const opts = { delivery: 'cloudinary' as const, defaultShareWindowMinutes: 60, captionFooter: '' };

describe('public serializer', () => {
  it('live: the exact public shape', () => {
    const res = buildPublicResponse({ state: 'live', now, mobilisation, variant, opts });
    expect(Object.keys(res)).toEqual(['state', 'serverTime', 'mobilisation', 'campaign']);
    expect(res.campaign).toEqual({ name: 'MLR 2026', slug: 'mlr-2026' });
    expect(res.mobilisation).toEqual({
      title: 'Christmas Eve',
      slug: 'christmas-eve',
      goLiveAt: '2026-12-24T18:00:00.000Z',
      endsAt: '2026-12-24T18:30:00.000Z',
      locale: 'en',
      regionCode: null,
      caption: 'He is born!',
      hashtags: ['Christmas', 'mlr2026'], // campaign's MLR2026 de-duplicated
      cta: { label: 'Register', url: 'https://example.org/register' }, // from the campaign
      altText: 'A manger at night',
      media: [
        {
          type: 'image',
          renditions: {
            display: { url: asset.renditions.display.url, width: 1080, height: 1350 },
            display_small: { url: asset.renditions.display_small.url, width: 640, height: 800 },
            share: { url: asset.renditions.share.url, width: 1080, height: 1350 },
            og: { url: asset.renditions.og.url, width: 1200, height: 630 },
          },
        },
        expect.objectContaining({ type: 'image' }),
      ],
      // 60-minute window, but the mobilisation ends after 30.
      shareWindow: { endsAt: '2026-12-24T18:30:00.000Z' },
    });
  });

  it('never leaks internal ids, statuses, job ids or storage keys', () => {
    const json = JSON.stringify(
      buildPublicResponse({ state: 'live', now, mobilisation, variant, opts }),
    );
    for (const secret of [
      'mob-internal-id',
      'admin-secret-id',
      'approver-secret-id',
      'qstash-job',
      'camp-internal-id',
      'variant-internal-id',
      'asset-internal-id',
      'mi-1',
      '"status"',
      '"originalKey"',
      '"transformation"',
      'rooftop/a/share.jpg',
    ]) {
      expect(json).not.toContain(secret);
    }
  });

  it('upcoming: only title, slug and go-live time', () => {
    const res = buildPublicResponse({ state: 'upcoming', now, mobilisation, variant, opts });
    expect(res).toEqual({
      state: 'upcoming',
      serverTime: now.toISOString(),
      mobilisation: {
        title: 'Christmas Eve',
        slug: 'christmas-eve',
        goLiveAt: '2026-12-24T18:00:00.000Z',
      },
    });
  });

  it('none: no mobilisation; next when given', () => {
    expect(buildPublicResponse({ state: 'none', now, opts, next: null })).toEqual({
      state: 'none',
      serverTime: now.toISOString(),
      next: null,
    });
  });

  it('r2 delivery uses mirrored copies; the share window defaults; the caption footer is added', () => {
    const open = { ...mobilisation, endsAt: null, campaign: null };
    const m = serializeMobilisation(open, variant, {
      delivery: 'r2',
      defaultShareWindowMinutes: 45,
      captionFooter: 'Share at jesusontherooftop.org',
    });
    expect(m.media[0]!.renditions.share!.url).toBe('https://media.example.org/rooftop/a/share.jpg');
    expect(m.media[0]!.renditions.og!.url).toBe(asset.renditions.og.url); // not mirrored
    expect(m.shareWindow.endsAt).toBe('2026-12-24T18:45:00.000Z');
    expect(m.caption).toBe('He is born!\n\nShare at jesusontherooftop.org');
    expect(m.cta).toBeNull(); // standalone, no variant CTA
  });
});

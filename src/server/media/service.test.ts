import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { fakeCloudinary, fakeImageFetch, fakeR2 } from '@/lib/testing/media';
import { createCloudinaryClient } from './cloudinary';
import { SHARE_MAX_BYTES } from './renditions';
import { PUBLIC_ID_PATTERN } from './schemas';
import { createUploadParams, makeRenditions, type MediaDeps } from './service';

function deps(overrides: Partial<MediaDeps> = {}) {
  const cloudinary = fakeCloudinary();
  const fetch = fakeImageFetch();
  const d: MediaDeps = {
    cloudinary: () => cloudinary,
    r2: () => fakeR2(),
    fetch,
    deliveryMode: () => 'cloudinary',
    envName: () => 'production',
    now: () => new Date('2026-12-04T10:00:00Z'),
    ...overrides,
  };
  return { d, cloudinary, fetch };
}

describe('signed upload parameters', () => {
  it('signs a random public_id in rooftop/<env> limited to jpg, png, webp', () => {
    const { d } = deps();
    const a = createUploadParams(d);
    const b = createUploadParams(d);

    expect(a.publicId).toMatch(/^rooftop\/production\/[0-9a-f-]{36}$/);
    expect(a.publicId).toMatch(PUBLIC_ID_PATTERN);
    expect(a.publicId).not.toBe(b.publicId); // unguessable, never reused
    expect(a).toMatchObject({
      uploadUrl: 'https://api.cloudinary.com/v1_1/demo-cloud/image/upload',
      folder: 'rooftop/production',
      timestamp: 1_796_378_400,
      expiresAt: '2026-12-04T11:00:00.000Z',
      fields: {
        api_key: 'test-key',
        timestamp: '1796378400',
        allowed_formats: 'jpg,png,webp',
        public_id: a.publicId,
        // Exactly these params are signed; the browser must send the same ones.
        signature: 'signed(allowed_formats,public_id,timestamp)',
      },
    });
  });

  it("uses Cloudinary's signature rule (SHA-1 of the sorted params + secret)", () => {
    const client = createCloudinaryClient({ cloudName: 'c', apiKey: 'k', apiSecret: 'shh' });
    const params = { timestamp: 1700000000, public_id: 'rooftop/x/y', allowed_formats: 'jpg,png' };
    const expected = createHash('sha1')
      .update('allowed_formats=jpg,png&public_id=rooftop/x/y&timestamp=1700000000shh')
      .digest('hex');
    expect(client.sign(params)).toBe(expected);
  });
});

describe('renditions', () => {
  const original = (c: ReturnType<typeof fakeCloudinary>) =>
    c.upload({ publicId: 'rooftop/production/img', width: 3000, height: 4000 });

  it('makes all four sizes; share and og in advance, display sizes warmed per format', async () => {
    const { d, cloudinary, fetch } = deps();
    const r = await makeRenditions(cloudinary, original(cloudinary), d);

    expect(Object.keys(r)).toEqual(['display', 'display_small', 'share', 'og']);
    expect(cloudinary.generated).toEqual([
      ['c_limit,w_1080,h_1920/f_jpg,q_auto:good', 'c_pad,w_1200,h_630,b_auto/f_jpg,q_auto'],
    ]);
    expect(r.display).toMatchObject({ format: 'auto', width: 1080, height: 1440 });
    expect(r.display_small).toMatchObject({ width: 640, height: 853 });
    expect(r.share).toMatchObject({ format: 'jpg', width: 1080, height: 1440, bytes: 600_000 });
    expect(r.og).toMatchObject({ width: 1200, height: 630 });

    // 2 display sizes × 3 formats (AVIF, WebP, JPEG) requested once each.
    expect(fetch.requested).toHaveLength(6);
    expect(new Set(fetch.requested.map((q) => q.accept)).size).toBe(3);
  });

  it('lowers the share quality step by step until it is ≤ 1.5 MB', async () => {
    const sizes: Record<string, number> = {
      'q_auto:good': 2_400_000,
      q_80: 1_700_000,
      q_70: 1_400_000,
    };
    const cloudinary = fakeCloudinary({
      shareBytes: (t) => sizes[t.split(',').pop()!] ?? 1_000_000,
    });
    const { d } = deps({ cloudinary: () => cloudinary });
    const r = await makeRenditions(cloudinary, original(cloudinary), d);

    expect(r.share!.transformation).toBe('c_limit,w_1080,h_1920/f_jpg,q_70');
    expect(r.share!.bytes).toBeLessThanOrEqual(SHARE_MAX_BYTES);
    expect(cloudinary.generated.slice(1)).toEqual([
      ['c_limit,w_1080,h_1920/f_jpg,q_80'],
      ['c_limit,w_1080,h_1920/f_jpg,q_70'],
    ]);
  });

  it('rejects (and deletes) an image whose share size never fits', async () => {
    const cloudinary = fakeCloudinary({ shareBytes: () => SHARE_MAX_BYTES + 1 });
    const { d } = deps({ cloudinary: () => cloudinary });
    await expect(makeRenditions(cloudinary, original(cloudinary), d)).rejects.toMatchObject({
      status: 422,
      code: 'IMAGE_REJECTED',
      details: { problems: [{ code: 'SHARE_IMAGE_TOO_LARGE' }] },
    });
    expect(cloudinary.destroyed).toEqual(['rooftop/production/img']);
  });

  it('a failed warm-up does not fail the upload', async () => {
    const failing = (async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const { d, cloudinary } = deps({ fetch: failing });
    await expect(makeRenditions(cloudinary, original(cloudinary), d)).resolves.toHaveProperty(
      'display',
    );
  });
});

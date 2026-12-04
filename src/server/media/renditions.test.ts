import { describe, expect, it } from 'vitest';
import {
  cloudinaryUrl,
  fittedSize,
  getDeliveryUrl,
  parseRenditions,
  r2KeyFor,
  RENDITIONS,
  transformationFor,
} from './renditions';

const display = {
  url: 'https://res.cloudinary.com/demo/image/upload/c_limit,w_1080/rooftop/abc.jpg',
  format: 'auto',
  width: 1080,
  height: 1350,
  provider: 'cloudinary' as const,
};

describe('Asset.renditions JSON', () => {
  it('parses a valid map of renditions', () => {
    const parsed = parseRenditions({
      display,
      share: { ...display, format: 'jpg', bytes: 900_000 },
    });
    expect(Object.keys(parsed)).toEqual(['display', 'share']);
    expect(parsed.share!.bytes).toBe(900_000);
  });

  it('treats a null/empty column as no renditions', () => {
    expect(parseRenditions(null)).toEqual({});
    expect(parseRenditions({})).toEqual({});
  });

  it('rejects malformed entries', () => {
    expect(() => parseRenditions({ display: { ...display, url: 'not-a-url' } })).toThrow();
    expect(() => parseRenditions({ display: { ...display, provider: 's3' } })).toThrow();
    expect(() => parseRenditions({ display: { ...display, width: 0 } })).toThrow();
  });
});

describe('rendition sizes and URLs', () => {
  it('never crops: limited sizes only shrink and keep the aspect ratio', () => {
    expect(fittedSize({ width: 4000, height: 5000 }, RENDITIONS.display.box)).toEqual({
      width: 1080,
      height: 1350,
    });
    expect(fittedSize({ width: 1080, height: 1080 }, RENDITIONS.display_small.box)).toEqual({
      width: 640,
      height: 640,
    });
    // A very tall image is limited by the share box's height, not its width.
    expect(fittedSize({ width: 1200, height: 4800 }, RENDITIONS.share.box)).toEqual({
      width: 480,
      height: 1920,
    });
    // Smaller than the box: left as is.
    expect(fittedSize({ width: 1080, height: 720 }, RENDITIONS.share.box)).toEqual({
      width: 1080,
      height: 720,
    });
    // og pads to exactly 1200 × 630.
    expect(fittedSize({ width: 1080, height: 1920 }, RENDITIONS.og.box)).toEqual({
      width: 1200,
      height: 630,
    });
  });

  it('builds the Cloudinary transformations from the prompt', () => {
    expect(transformationFor(RENDITIONS.display)).toBe('c_limit,w_1080/f_auto,q_auto');
    expect(transformationFor(RENDITIONS.display_small)).toBe('c_limit,w_640/f_auto,q_auto');
    expect(transformationFor(RENDITIONS.share)).toBe('c_limit,w_1080,h_1920/f_jpg,q_auto:good');
    expect(transformationFor(RENDITIONS.share, { quality: 'q_70' })).toBe(
      'c_limit,w_1080,h_1920/f_jpg,q_70',
    );
    expect(transformationFor(RENDITIONS.og)).toBe('c_pad,w_1200,h_630,b_auto/f_jpg,q_auto');
    expect(cloudinaryUrl('demo', 'c_limit,w_640/f_auto,q_auto', 'rooftop/production/x')).toBe(
      'https://res.cloudinary.com/demo/image/upload/c_limit,w_640/f_auto,q_auto/rooftop/production/x',
    );
  });

  it('serves the R2 copy only when MEDIA_DELIVERY=r2 and the copy exists', () => {
    const renditions = parseRenditions({
      display,
      share: {
        ...display,
        format: 'jpg',
        mirror: {
          url: 'https://media.example.org/rooftop/a/share.jpg',
          key: 'rooftop/a/share.jpg',
        },
      },
    });
    expect(getDeliveryUrl(renditions, 'share', 'r2')).toBe(
      'https://media.example.org/rooftop/a/share.jpg',
    );
    expect(getDeliveryUrl(renditions, 'share', 'cloudinary')).toBe(display.url);
    expect(getDeliveryUrl(renditions, 'display', 'r2')).toBe(display.url); // not mirrored yet
    expect(getDeliveryUrl(renditions, 'og', 'r2')).toBeNull();
    expect(r2KeyFor('a', 'display')).toBe('rooftop/a/display.webp');
    expect(r2KeyFor('a', 'og')).toBe('rooftop/a/og.jpg');
  });
});

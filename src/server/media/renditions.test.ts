import { describe, expect, it } from 'vitest';
import { parseRenditions } from './renditions';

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

import { describe, expect, it } from 'vitest';
import { MAX_BYTES } from './renditions';
import { checkOriginal, mimeTypeFor } from './validate';

const good = { format: 'jpg', width: 1080, bytes: 2_000_000 };
const codes = (r: Parameters<typeof checkOriginal>[0]) => checkOriginal(r).map((p) => p.code);

describe('checkOriginal', () => {
  it('accepts JPG, PNG and WebP at exactly 1080 px wide and up to 10 MB', () => {
    expect(codes(good)).toEqual([]);
    expect(codes({ ...good, format: 'png' })).toEqual([]);
    expect(codes({ ...good, format: 'WEBP', bytes: MAX_BYTES })).toEqual([]);
  });

  it('rejects other formats, narrow images and big files, with every reason', () => {
    expect(codes({ ...good, format: 'gif' })).toEqual(['IMAGE_FORMAT_NOT_ALLOWED']);
    expect(codes({ ...good, width: 1079 })).toEqual(['IMAGE_TOO_SMALL']);
    expect(codes({ ...good, bytes: MAX_BYTES + 1 })).toEqual(['IMAGE_TOO_LARGE']);
    expect(codes({ format: 'heic', width: 800, bytes: MAX_BYTES * 2 })).toEqual([
      'IMAGE_FORMAT_NOT_ALLOWED',
      'IMAGE_TOO_SMALL',
      'IMAGE_TOO_LARGE',
    ]);
  });

  it('explains the problem in plain words', () => {
    expect(checkOriginal({ ...good, width: 800 })[0]!.message).toBe(
      'The image is 800 px wide; it must be at least 1080 px wide.',
    );
  });
});

describe('mimeTypeFor', () => {
  it.each([
    ['jpg', 'image/jpeg'],
    ['jpeg', 'image/jpeg'],
    ['png', 'image/png'],
    ['webp', 'image/webp'],
  ])('%s → %s', (format, mime) => expect(mimeTypeFor(format)).toBe(mime));
});

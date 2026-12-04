import { describe, expect, it } from 'vitest';
import { checkReadiness, type ReadinessInput } from './readiness';

const now = new Date('2026-12-01T00:00:00Z');
const complete = (over: Partial<ReadinessInput['variants'][number]> = {}) => ({
  id: 'v1',
  locale: 'en',
  regionCode: null,
  isDefault: true,
  caption: 'Jesus is Lord',
  altText: 'People on a rooftop at sunrise',
  mediaItems: [{ type: 'image' }],
  ...over,
});
const ready: ReadinessInput = {
  goLiveAt: new Date('2026-12-24T18:00:00Z'),
  endsAt: null,
  variants: [complete()],
};
const codes = (m: ReadinessInput) => checkReadiness(m, now).map((p) => p.code);

describe('ready to submit', () => {
  it('a complete mobilisation with a future go-live time is ready', () => {
    expect(codes(ready)).toEqual([]);
  });

  it('needs a go-live time in the future, and an end after it', () => {
    expect(codes({ ...ready, goLiveAt: null })).toEqual(['GO_LIVE_REQUIRED']);
    expect(codes({ ...ready, goLiveAt: now })).toEqual(['GO_LIVE_IN_PAST']);
    expect(codes({ ...ready, endsAt: ready.goLiveAt })).toEqual(['ENDS_BEFORE_GO_LIVE']);
  });

  it('the default variant needs a caption, alt text and an image', () => {
    expect(codes({ ...ready, variants: [complete({ caption: '  ' })] })).toEqual([
      'CAPTION_REQUIRED',
    ]);
    expect(codes({ ...ready, variants: [complete({ altText: null })] })).toEqual([
      'ALT_TEXT_REQUIRED',
    ]);
    expect(codes({ ...ready, variants: [complete({ mediaItems: [] })] })).toEqual([
      'IMAGE_REQUIRED',
    ]);
    expect(codes({ ...ready, variants: [complete({ mediaItems: [{ type: 'text' }] })] })).toEqual([
      'IMAGE_REQUIRED',
    ]);
  });

  it('every other variant must be complete too, and problems name the variant', () => {
    const fr = complete({
      id: 'v2',
      locale: 'fr',
      regionCode: 'CI',
      isDefault: false,
      altText: '',
    });
    const problems = checkReadiness({ ...ready, variants: [complete(), fr] }, now);
    expect(problems).toEqual([
      expect.objectContaining({ code: 'ALT_TEXT_REQUIRED', variantId: 'v2', field: 'altText' }),
    ]);
    expect(problems[0]!.message).toMatch(/^Version fr\/CI:/);
  });

  it('there must be a default variant', () => {
    expect(codes({ ...ready, variants: [complete({ isDefault: false })] })).toEqual([
      'NO_DEFAULT_VARIANT',
    ]);
  });
});

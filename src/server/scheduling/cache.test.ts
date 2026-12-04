import { describe, expect, it } from 'vitest';
import { revalidateMobilisation, tagsFor } from './cache';

const m = {
  slug: 'christmas-eve',
  previousSlugs: ['xmas-eve'],
  campaign: { slug: 'mlr-2026', previousSlugs: ['mlr'] },
};

describe('cache tags', () => {
  it('current + every slug the mobilisation and its campaign were ever reachable at', () => {
    expect(tagsFor(m)).toEqual([
      'current',
      'mobilisation:christmas-eve',
      'mobilisation:xmas-eve',
      'campaign:mlr-2026',
      'campaign:mlr',
    ]);
    expect(tagsFor({ slug: 'solo', previousSlugs: [], campaign: null })).toEqual([
      'current',
      'mobilisation:solo',
    ]);
  });

  it('revalidates every tag and keeps going if one fails', () => {
    const done: string[] = [];
    revalidateMobilisation(m, (tag) => {
      if (tag === 'mobilisation:xmas-eve') throw new Error('boom');
      done.push(tag);
    });
    expect(done).toEqual([
      'current',
      'mobilisation:christmas-eve',
      'campaign:mlr-2026',
      'campaign:mlr',
    ]);
  });
});

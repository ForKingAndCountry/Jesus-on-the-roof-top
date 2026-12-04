import { describe, expect, it } from 'vitest';
import { campaign, min, record, variant } from '@/lib/testing/public';
import { SETTING_DEFAULTS } from '@/server/settings/service';
import type { StoredCampaign, StoredRecord } from './repo';
import { getCurrent, getPublicCampaign, getPublicMobilisation, type PublicDeps } from './service';

function deps(rows: StoredRecord[], now = min(10), c: StoredCampaign | null = null): PublicDeps {
  return {
    now: () => now,
    settings: async () => ({ ...SETTING_DEFAULTS, captionFooter: 'jesusontherooftop.org' }),
    delivery: () => 'cloudinary',
    timeline: async () => rows,
    mobilisation: async (slug) =>
      rows.find((r) => r.slug === slug) ?? rows.find((r) => r.previousSlugs.includes(slug)) ?? null,
    campaign: async () => c,
  };
}
const anyone = { locale: null, region: null };

describe('GET /current', () => {
  it('upcoming: ONLY title, slug and goLiveAt (no media, caption, variant data)', async () => {
    const res = await getCurrent(anyone, deps([record('soon', { start: 60, campaign })]));
    expect(res.kind === 'ok' && res.body).toEqual({
      state: 'upcoming',
      serverTime: min(10).toISOString(),
      mobilisation: { title: 'Title soon', slug: 'soon', goLiveAt: min(60).toISOString() },
      next: null,
    });
    const json = JSON.stringify(res);
    for (const leak of [
      'caption',
      'Jesus is Lord',
      'media',
      'cloudinary',
      'altText',
      'MLR',
      'cta',
    ]) {
      expect(json).not.toContain(leak);
    }
  });

  it('live: the full content, campaign, CTA from the campaign, caption footer, share window', async () => {
    const res = await getCurrent(
      { locale: 'en', region: 'NG' },
      deps([record('now', { start: 0, end: 120, campaign }), record('later', { start: 300 })]),
    );
    expect(res.kind).toBe('ok');
    const body = res.kind === 'ok' ? res.body : null;
    expect(body).toMatchObject({
      state: 'live',
      campaign: { name: 'MLR 2026', slug: 'mlr-2026' },
      next: { title: 'Title later', slug: 'later', goLiveAt: min(300).toISOString() },
      mobilisation: {
        slug: 'now',
        caption: 'Jesus is Lord #rooftop\n\njesusontherooftop.org',
        cta: { label: 'Register', url: 'https://example.org/mlr' },
        shareWindow: { endsAt: min(60).toISOString() },
      },
    });
    expect(Object.keys((body?.mobilisation as { media: object[] }).media[0]!)).toEqual([
      'type',
      'renditions',
    ]);
  });

  it('none: nothing to show', async () => {
    const res = await getCurrent(anyone, deps([]));
    expect(res.kind === 'ok' && res.body).toEqual({
      state: 'none',
      serverTime: min(10).toISOString(),
      next: null,
    });
  });

  it('past fallback', async () => {
    const res = await getCurrent(
      anyone,
      deps([record('was', { status: 'ended', start: -60, end: -10 })]),
    );
    expect(res.kind === 'ok' && res.body.state).toBe('past');
    expect(res.kind === 'ok' && (res.body.mobilisation as { slug: string }).slug).toBe('was');
  });

  it('Cache-Control never outlives the next go-live', async () => {
    const res = await getCurrent(anyone, deps([record('soon', { start: 10.25 })]));
    expect(res.cacheControl).toBe('public, max-age=0, s-maxage=15');
  });
});

describe('GET /mobilisations/{slug}', () => {
  it.each(['draft', 'in_review', 'unpublished'] as const)('%s → 404', async (status) => {
    const res = await getPublicMobilisation('x', anyone, deps([record('x', { status, start: 0 })]));
    expect(res.kind).toBe('not_found');
  });

  it('scheduled (still upcoming) → 404, not cached past its go-live', async () => {
    const res = await getPublicMobilisation('x', anyone, deps([record('x', { start: 10.5 })]));
    expect(res).toEqual({ kind: 'not_found', cacheControl: 'public, max-age=0, s-maxage=30' });
  });

  it('unknown → 404', async () => {
    expect((await getPublicMobilisation('nope', anyone, deps([]))).kind).toBe('not_found');
  });

  it('live and past → 200 with the state', async () => {
    const rows = [
      record('live', { start: 0 }),
      record('old', { status: 'ended', start: -90, end: -30 }),
    ];
    const live = await getPublicMobilisation('live', anyone, deps(rows));
    const old = await getPublicMobilisation('old', anyone, deps(rows));
    expect(live.kind === 'ok' && live.body.state).toBe('live');
    expect(old.kind === 'ok' && old.body.state).toBe('past');
  });

  it('a previous slug → redirect to the current one, but only once it is public', async () => {
    const live = [record('new-slug', { start: 0, previousSlugs: ['old-slug'] })];
    expect(await getPublicMobilisation('old-slug', anyone, deps(live))).toMatchObject({
      kind: 'redirect',
      slug: 'new-slug',
    });
    const upcoming = [record('new-slug', { start: 60, previousSlugs: ['old-slug'] })];
    expect((await getPublicMobilisation('old-slug', anyone, deps(upcoming))).kind).toBe(
      'not_found',
    );
  });

  it('variant for the visitor', async () => {
    const rows = [
      record('x', {
        start: 0,
        variants: [
          variant(),
          variant({ locale: 'fr', isDefault: false, caption: 'Jésus est Seigneur' }),
        ],
      }),
    ];
    const res = await getPublicMobilisation('x', { locale: 'fr-CI', region: 'CI' }, deps(rows));
    expect(res.kind === 'ok' && res.body.mobilisation).toMatchObject({ locale: 'fr' });
  });
});

describe('strict output: nothing outside the whitelist', () => {
  // Rows carrying internal fields, as if a future select forgot to leave them out.
  const poisoned = {
    ...record('x', { start: 0, campaign: { ...campaign, id: 'campaign-id-SECRET' } as never }),
    id: 'mobilisation-id-SECRET',
    createdById: 'admin-id-SECRET',
    approvedById: 'admin-id-SECRET',
    goLiveJobId: 'job-SECRET',
    comments: [{ body: 'comment-SECRET', adminId: 'admin-id-SECRET' }],
    variants: [
      {
        ...variant(),
        id: 'variant-id-SECRET',
        mediaItems: [
          {
            id: 'media-id-SECRET',
            type: 'image',
            position: 0,
            assetId: 'asset-id-SECRET',
            asset: {
              id: 'asset-id-SECRET',
              originalKey: 'rooftop/production/SECRET',
              renditions: variant().mediaItems[0]!.asset.renditions,
            },
          },
        ],
      },
    ],
  } as unknown as StoredRecord;

  it.each([
    ['/current', () => getCurrent(anyone, deps([poisoned]))],
    ['/mobilisations/x', () => getPublicMobilisation('x', anyone, deps([poisoned]))],
    [
      '/campaigns/mlr-2026',
      () =>
        getPublicCampaign(
          'mlr-2026',
          anyone,
          deps([], min(10), {
            name: 'MLR 2026',
            slug: 'mlr-2026',
            description: null,
            eventStartsAt: null,
            eventEndsAt: null,
            mobilisations: [poisoned],
          }),
        ),
    ],
  ])('%s', async (_, call) => {
    const res = await call();
    expect(res.kind).toBe('ok');
    expect(JSON.stringify(res)).not.toMatch(/SECRET|status|priority|previousSlugs|isDefault|"id"/);
  });
});

describe('GET /campaigns/{slug}', () => {
  const c = (mobilisations: StoredRecord[], slug = 'mlr-2026'): StoredCampaign => ({
    name: 'MLR 2026',
    slug,
    description: 'Global prayer',
    eventStartsAt: null,
    eventEndsAt: null,
    mobilisations,
  });
  const ms = [
    record('next', { start: 600 }),
    record('live', { start: 0, end: 60 }),
    record('past-2', { status: 'ended', start: -100, end: -50 }),
    record('past-1', { status: 'ended', start: -300, end: -200 }),
    record('hidden', { status: 'draft', start: -10 }),
  ];

  it('live first, then past (newest first); upcoming only as `next`; paginated by slug', async () => {
    const first = await getPublicCampaign(
      'mlr-2026',
      { ...anyone, limit: 2 },
      deps([], min(10), c(ms)),
    );
    expect(
      first.kind === 'ok' && first.body.items.map((i) => [i.state, i.mobilisation.slug]),
    ).toEqual([
      ['live', 'live'],
      ['past', 'past-2'],
    ]);
    expect(first.kind === 'ok' && first.body.next).toEqual({
      title: 'Title next',
      slug: 'next',
      goLiveAt: min(600).toISOString(),
    });
    const cursor = first.kind === 'ok' ? first.body.nextCursor : null;
    expect(cursor).toBe('past-2');
    const second = await getPublicCampaign(
      'mlr-2026',
      { ...anyone, limit: 2, cursor: cursor! },
      deps([], min(10), c(ms)),
    );
    expect(second.kind === 'ok' && second.body.items.map((i) => i.mobilisation.slug)).toEqual([
      'past-1',
    ]);
    expect(second.kind === 'ok' && second.body.nextCursor).toBeNull();
  });

  it('404 while nothing in it is public yet; 404 when unknown', async () => {
    const draftsOnly = c([record('d', { status: 'draft', start: 0 })]);
    expect((await getPublicCampaign('mlr-2026', anyone, deps([], min(10), draftsOnly))).kind).toBe(
      'not_found',
    );
    expect((await getPublicCampaign('mlr-2026', anyone, deps([], min(10), null))).kind).toBe(
      'not_found',
    );
  });

  it('old slug → redirect', async () => {
    const res = await getPublicCampaign('mlr-old', anyone, deps([], min(10), c(ms)));
    expect(res).toMatchObject({ kind: 'redirect', slug: 'mlr-2026' });
  });
});

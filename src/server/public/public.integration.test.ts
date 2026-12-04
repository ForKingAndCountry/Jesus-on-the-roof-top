/**
 * Public endpoints end to end: real route handlers, real SQL against Neon. Next's data cache is
 * replaced by a pass-through (it needs a running Next server); everything else is real.
 * Rows are written directly (as Modules 5/6 would leave them) with times around the real clock.
 * Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import type { MobilisationStatus } from '@/generated/prisma/enums';

vi.mock('next/cache', () => ({
  unstable_cache:
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    (...args: A) =>
      // Same JSON round trip as the real data cache, so Date handling is exercised.
      fn(...args).then((r) => JSON.parse(JSON.stringify(r)) as R),
  revalidateTag: () => undefined,
}));

const enabled = Boolean(process.env.DATABASE_URL?.trim());
const suffix = randomUUID().slice(0, 8);
const MIN = 60_000;
const API = 'http://localhost:3000/api/v1';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe.skipIf(!enabled)('public API (Neon)', { timeout: 180_000 }, () => {
  let db: PrismaClient;
  let adminId: string;
  let assetId: string;
  let campaignId: string;
  const ids: string[] = [];
  const now = Date.now();
  const slug = (s: string) => `${s}-${suffix}`;
  const campaignSlug = slug('pubcamp');

  async function make(
    name: string,
    status: MobilisationStatus,
    startMin: number,
    endMin: number | null,
    extra: { previousSlugs?: string[]; campaign?: boolean } = {},
  ) {
    const m = await db.mobilisation.create({
      data: {
        slug: slug(name),
        title: `Public ${name}`,
        status,
        previousSlugs: extra.previousSlugs ?? [],
        goLiveAt: new Date(now + startMin * MIN),
        endsAt: endMin === null ? null : new Date(now + endMin * MIN),
        campaignId: extra.campaign === false ? null : campaignId,
        createdById: adminId,
        approvedById: adminId,
        goLiveJobId: `job-${suffix}`,
        variants: {
          create: [
            {
              locale: 'en',
              regionCode: `P${suffix}`.toUpperCase(),
              isDefault: true,
              caption: `Caption ${name}`,
              altText: 'A rooftop',
              mediaItems: { create: { position: 0, assetId } },
            },
            {
              locale: 'fr',
              regionCode: null,
              caption: `Légende ${name}`,
              altText: 'Un toit',
              mediaItems: { create: { position: 0, assetId } },
            },
          ],
        },
        comments: { create: { adminId, body: `internal comment ${suffix}` } },
      },
      include: { variants: { include: { mediaItems: true } } },
    });
    ids.push(m.id);
    return m;
  }

  async function get(path: string, headers: Record<string, string> = {}) {
    const url = new URL(`${API}${path}`);
    const req = new Request(url, { headers });
    const [, kind, s] = url.pathname.match(
      /\/api\/v1\/(current|mobilisations|campaigns)\/?([^/]*)/,
    )!;
    const route =
      kind === 'current'
        ? await import('@/app/api/v1/current/route')
        : kind === 'mobilisations'
          ? await import('@/app/api/v1/mobilisations/[slug]/route')
          : await import('@/app/api/v1/campaigns/[slug]/route');
    const res = await (route.GET as (r: Request, c: unknown) => Promise<Response>)(req, {
      params: Promise.resolve({ slug: decodeURIComponent(s ?? '') }),
    });
    const text = await res.text();
    return {
      status: res.status,
      headers: res.headers,
      text,
      body: (text ? JSON.parse(text) : null) as Json,
    };
  }

  let live: Awaited<ReturnType<typeof make>>;

  beforeAll(async () => {
    db = (await import('@/lib/db')).getDb();
    adminId = (
      await db.admin.create({
        data: { email: `test-public-${suffix}@example.org`, name: 'Public tester' },
      })
    ).id;
    const r = (w: number, h: number) => ({
      url: `https://res.cloudinary.com/demo/image/upload/x/rooftop/test/${suffix}.jpg`,
      format: 'jpg',
      width: w,
      height: h,
      provider: 'cloudinary',
    });
    assetId = (
      await db.asset.create({
        data: {
          originalKey: `rooftop/development/public-${suffix}`,
          mimeType: 'image/jpeg',
          width: 1080,
          height: 1350,
          bytes: 1000,
          createdById: adminId,
          renditions: {
            display: r(1080, 1350),
            display_small: r(540, 675),
            share: r(1080, 1350),
            og: r(1200, 630),
          },
        },
      })
    ).id;
    campaignId = (
      await db.campaign.create({
        data: {
          slug: campaignSlug,
          previousSlugs: [slug('oldcamp')],
          name: `Public campaign ${suffix}`,
          defaultCtaLabel: 'Join us',
          defaultCtaUrl: 'https://example.org/join',
        },
      })
    ).id;

    live = await make('live', 'live', -5, 55, { previousSlugs: [slug('old-live')] });
    await make('ended', 'ended', -120, -60);
    await make('soon', 'scheduled', 30, 90);
    await make('pulled', 'unpublished', -10, 50);
    await make('draft', 'draft', -10, null);
  }, 180_000);

  afterAll(async () => {
    if (!db || !adminId) return;
    await db.approvalComment.deleteMany({ where: { adminId } });
    await db.mobilisation.deleteMany({ where: { id: { in: ids } } });
    await db.campaign.deleteMany({ where: { id: campaignId } });
    await db.asset.deleteMany({ where: { createdById: adminId } });
    await db.admin.delete({ where: { id: adminId } });
  }, 180_000);

  it('live slug: 200, cacheable, the visitor’s variant, campaign CTA, nothing internal', async () => {
    const res = await get(`/mobilisations/${slug('live')}?locale=fr&region=CI`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toMatch(/^public, max-age=0, s-maxage=30/);
    expect(res.body).toMatchObject({
      state: 'live',
      campaign: { slug: campaignSlug },
      mobilisation: {
        slug: slug('live'),
        locale: 'fr',
        caption: 'Légende live',
        cta: { label: 'Join us', url: 'https://example.org/join' },
      },
    });
    expect(res.body.mobilisation.media[0].renditions.og).toMatchObject({
      width: 1200,
      height: 630,
    });
    // No database ids of any kind (mobilisation, variants, media, asset, admin, campaign).
    const internal = [live.id, adminId, assetId, campaignId, ...live.variants.map((v) => v.id)];
    for (const id of internal) expect(res.text).not.toContain(id);
    expect(res.text).not.toMatch(/internal comment|job-|status|originalKey|rooftop\/development/);
  });

  it.each([
    ['scheduled (upcoming)', 'soon'],
    ['unpublished', 'pulled'],
    ['draft', 'draft'],
    ['unknown', 'nothing'],
  ])('%s → 404 in the standard error shape', async (_, name) => {
    const res = await get(`/mobilisations/${slug(name)}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Not found.' } });
  });

  it('ended → 200 with state past', async () => {
    const res = await get(`/mobilisations/${slug('ended')}`);
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('past');
  });

  it('previous slug → 301 to the current one', async () => {
    const res = await get(`/mobilisations/${slug('old-live')}?locale=fr`);
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe(`${API}/mobilisations/${slug('live')}?locale=fr`);
  });

  it('locale from Accept-Language: answered, but never stored by a shared cache', async () => {
    const res = await get(`/mobilisations/${slug('live')}`, {
      'accept-language': 'fr-FR,fr;q=0.9',
    });
    expect(res.status).toBe(200);
    expect(res.body.mobilisation.locale).toBe('fr');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('x-resolved-locale')).toBe('fr-FR');
  });

  it('campaign page: live then past, `next` upcoming (title/slug/time only), old slug 301', async () => {
    const res = await get(`/campaigns/${campaignSlug}?limit=10`);
    expect(res.status).toBe(200);
    expect(res.body.campaign).toMatchObject({
      slug: campaignSlug,
      name: `Public campaign ${suffix}`,
    });
    expect(res.body.items.map((i: Json) => [i.state, i.mobilisation.slug])).toEqual([
      ['live', slug('live')],
      ['past', slug('ended')],
    ]);
    expect(Object.keys(res.body.next).sort()).toEqual(['goLiveAt', 'slug', 'title']);
    expect(res.text).not.toContain(slug('pulled'));
    expect(res.text).not.toContain(slug('draft'));

    const old = await get(`/campaigns/${slug('oldcamp')}`);
    expect(old.status).toBe(301);
    expect(old.headers.get('location')).toBe(`${API}/campaigns/${campaignSlug}`);
  });

  it('/current reads the timeline from the database (only this test’s rows considered)', async () => {
    const { loadTimeline } = await import('./repo');
    const { getCurrent, defaultPublicDeps } = await import('./service');
    const mine = async () => (await loadTimeline()).filter((r) => r.slug.endsWith(suffix));
    const res = await getCurrent(
      { locale: 'en', region: `P${suffix}`.toUpperCase() },
      { ...defaultPublicDeps, timeline: mine },
    );
    expect(res.kind === 'ok' && res.body).toMatchObject({
      state: 'live',
      mobilisation: { slug: slug('live'), caption: 'Caption live' },
      next: { slug: slug('soon') },
    });

    // And the real route answers in the public shape.
    const route = await get('/current?locale=en');
    expect(route.status).toBe(200);
    expect(['live', 'upcoming', 'past', 'none']).toContain(route.body.state);
    expect(route.headers.get('x-server-time')).toBeTruthy();
  });

  it('a malformed locale is a 400, not a 500', async () => {
    const res = await get('/current?locale=%3Cscript%3E');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

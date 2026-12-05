/**
 * Stats end to end on Neon:
 * 1. a small hand-made fixture whose numbers are worked out by hand (literal expected values),
 *    including events still "in the Redis queue" and one queued event that was already flushed;
 * 2. ~10,000 generated events compared with an independent JavaScript calculation, plus timing;
 * 3. the routes: sign-in, 404, 400 for too many points, the CSV export and its audit entry, and
 *    the share count in the mobilisation list.
 * The Redis queue is an in-memory store here (the real Upstash read is covered in
 * src/server/events/events.integration.test.ts). Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { Prisma } from '@/generated/prisma/client';
import type { AdminRole } from '@/generated/prisma/enums';
import { uuidv7 } from '@/lib/uuid';
import { createMemoryEventStore } from '@/lib/testing/event-store';
import { referenceStats } from '@/lib/testing/stats-reference';
import { keys, type QueuedEvent } from '@/server/events/ingest';

const actor = vi.hoisted(() => ({ adminId: '', roles: ['analyst'] as AdminRole[] }));

vi.mock('@/lib/auth/guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/guard')>();
  const { testGuardDeps } = await import('@/lib/testing/guard');
  return {
    ...actual,
    requireAdmin: (req: Request, opts?: Parameters<typeof actual.requireAdmin>[1]) =>
      actual.requireAdmin(req, opts, testGuardDeps(actor)),
  };
});
vi.mock('next/cache', () => ({
  unstable_cache:
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    (...args: A) =>
      fn(...args),
  revalidateTag: () => {},
}));

const enabled = Boolean(process.env.DATABASE_URL?.trim());
const suffix = randomUUID().slice(0, 8);
const T0 = Date.parse('2026-11-01T10:00:00.000Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const API = 'http://localhost:3000/api/v1';

type Handler = (
  req: Request,
  ctx: { params: Promise<Record<string, string>> },
) => Promise<Response>;
async function get(handler: unknown, id: string, query = '') {
  const req = new Request(`${API}/x${query}`);
  return (handler as Handler)(req, { params: Promise.resolve({ id }) });
}

describe.skipIf(!enabled)('stats (Neon)', { timeout: 600_000 }, () => {
  let db: PrismaClient;
  let svc: typeof import('./service');
  let insertBatch: typeof import('@/server/events/flush').insertBatch;
  const ids = { campaign: '', a: '', b: '', bigCampaign: '', c1: '', c2: '' };
  const store = createMemoryEventStore();
  const deps = () => ({
    ...svc.defaultStatsDeps,
    store: () => store,
    cache: <T>(fn: () => Promise<T>) => fn(),
  });

  const ev = (
    k: 'visit' | 'share' | 'action',
    id: string,
    mob: string,
    device: string,
    country: string | null,
    s: number,
    extra: Record<string, unknown> = {},
  ): QueuedEvent => {
    const d = {
      id: id === 'new' ? uuidv7(T0 + s * 1000) : id, // time-ordered, like real ingestion
      campaignId: ids.campaign,
      mobilisationId: mob,
      variantId: null,
      countryCode: country,
      deviceType: 'phone' as const,
      osFamily: 'Android',
      anonDeviceId: `${suffix}-${device}`,
      createdAt: at(s),
    };
    if (k === 'visit')
      return { k, d: { ...d, state: 'live', referrer: null, inAppBrowser: false, ...extra } };
    if (k === 'share')
      return {
        k,
        d: { ...d, method: 'native-file', platformKey: 'whatsapp', outcome: 'started', ...extra },
      } as QueuedEvent;
    return { k, d: { ...d, type: 'download', platformKey: null, ...extra } } as QueuedEvent;
  };

  beforeAll(async () => {
    db = (await import('@/lib/db')).getDb();
    svc = await import('./service');
    insertBatch = (await import('@/server/events/flush')).insertBatch;
    actor.adminId = (
      await db.admin.create({
        data: { email: `test-stats-${suffix}@example.org`, name: 'Stats tester' },
      })
    ).id;
    const campaign = await db.campaign.create({
      data: { slug: `stats-${suffix}`, name: 'Stats test' },
    });
    ids.campaign = campaign.id;
    ids.a = (
      await db.mobilisation.create({
        data: {
          slug: `stats-a-${suffix}`,
          title: 'A',
          campaignId: campaign.id,
          goLiveAt: new Date(T0),
        },
      })
    ).id;
    ids.b = (
      await db.mobilisation.create({
        data: {
          slug: `stats-b-${suffix}`,
          title: 'B',
          campaignId: campaign.id,
          goLiveAt: new Date(T0 + 3_600_000),
        },
      })
    ).id;
    const big = await db.campaign.create({
      data: { slug: `stats-big-${suffix}`, name: 'Stats load' },
    });
    ids.bigCampaign = big.id;
    ids.c1 = (
      await db.mobilisation.create({
        data: { slug: `stats-c1-${suffix}`, title: 'C1', campaignId: big.id },
      })
    ).id;
    ids.c2 = (
      await db.mobilisation.create({
        data: { slug: `stats-c2-${suffix}`, title: 'C2', campaignId: big.id },
      })
    ).id;
  }, 180_000);

  beforeEach(() => {
    actor.roles = ['analyst'];
  });

  afterAll(async () => {
    if (!db) return;
    const mobs = [ids.a, ids.b, ids.c1, ids.c2].filter(Boolean);
    await db.visitEvent.deleteMany({ where: { mobilisationId: { in: mobs } } });
    await db.shareEvent.deleteMany({ where: { mobilisationId: { in: mobs } } });
    await db.actionEvent.deleteMany({ where: { mobilisationId: { in: mobs } } });
    await db.mobilisation.deleteMany({ where: { id: { in: mobs } } });
    await db.campaign.deleteMany({
      where: { id: { in: [ids.campaign, ids.bigCampaign].filter(Boolean) } },
    });
    if (actor.adminId) {
      await db.auditLog.deleteMany({ where: { adminId: actor.adminId } });
      await db.admin.delete({ where: { id: actor.adminId } });
    }
  }, 300_000);

  describe('hand-made fixture', () => {
    // Mobilisation A, times in seconds after T0. d1..d4 are phones.
    //   stored visits:  d1 NG @0, d1 NG @600, d2 GH @60, d3 (no country) @120
    //   stored shares:  d1 whatsapp started @30, d1 facebook fallback @700, d2 whatsapp failed @90
    //   stored action:  d2 copy_caption @100
    //   queued (not yet flushed): visit d4 KE @300, share d4 whatsapp started @390,
    //                             action d1 download @40, and the d1 @30 share AGAIN (already stored)
    // Mobilisation B: stored visit d1 GH @3600, share d1 whatsapp started @3610.
    const s1 = randomUUID();

    beforeAll(async () => {
      const A = ids.a;
      await insertBatch([
        ev('visit', 'new', A, 'd1', 'NG', 0),
        ev('visit', 'new', A, 'd1', 'NG', 600),
        ev('visit', 'new', A, 'd2', 'GH', 60),
        ev('visit', 'new', A, 'd3', null, 120),
        ev('share', s1, A, 'd1', 'NG', 30),
        ev('share', 'new', A, 'd1', 'NG', 700, {
          platformKey: 'facebook',
          outcome: 'fallback',
        }),
        ev('share', 'new', A, 'd2', 'GH', 90, { outcome: 'failed' }),
        ev('action', 'new', A, 'd2', 'GH', 100, { type: 'copy_caption' }),
        ev('visit', 'new', ids.b, 'd1', 'GH', 3600),
        ev('share', 'new', ids.b, 'd1', 'GH', 3610),
      ]);
      const queued = [
        ev('visit', 'new', A, 'd4', 'KE', 300),
        ev('share', 'new', A, 'd4', 'KE', 390),
        ev('action', 'new', A, 'd1', 'NG', 40),
        ev('share', s1, A, 'd1', 'NG', 30), // flushed while we read: must count once
        ev('visit', randomUUID(), randomUUID(), 'zz', 'US', 0), // another mobilisation: ignored
      ];
      await store.pushBack(
        keys('').queue,
        queued.map((e) => JSON.stringify(e)),
      );
    }, 120_000);

    it('mobilisation totals, platforms, countries and the time series', async () => {
      const r = await svc.getMobilisationStats(ids.a, { interval: '5m' }, deps());
      expect(r.pendingIncluded).toBe(4);
      expect(r.mobilisation.slug).toBe(`stats-a-${suffix}`);
      expect(r.totals).toEqual({
        visits: 5,
        uniqueVisitors: 4,
        uniqueSharers: 2, // d1 and d4 (d2's only tap failed)
        shareRate: 0.5,
        shareTaps: 4,
        sharesPerSharer: 1.5, // 3 started/fallback taps / 2 sharers
        fallbackRate: 0.3333, // 1 of 3
        medianSecondsToFirstShare: 60, // d1: 30 s, d4: 90 s
        countries: 3, // NG, GH, KE
        actions: { download: 1, copyCaption: 1, ctaClick: 0 },
      });
      expect(r.byPlatform).toEqual([
        { platformKey: 'whatsapp', taps: 3, fallback: 0, failed: 1 },
        { platformKey: 'facebook', taps: 1, fallback: 1, failed: 0 },
      ]);
      expect(r.byCountry).toEqual([
        { countryCode: 'NG', visits: 2, taps: 2 },
        { countryCode: 'GH', visits: 1, taps: 1 },
        { countryCode: 'KE', visits: 1, taps: 1 },
        { countryCode: null, visits: 1, taps: 0 },
      ]);
      expect(r.timeseries).toEqual([
        { bucketStart: at(0), visits: 3, taps: 2 },
        { bucketStart: at(300), visits: 1, taps: 1 },
        { bucketStart: at(600), visits: 1, taps: 1 },
      ]);
    });

    it('a from/to window (to is exclusive) and 1-minute buckets', async () => {
      const r = await svc.getMobilisationStats(
        ids.a,
        { interval: '1m', from: new Date(at(300)), to: new Date(at(600)) },
        deps(),
      );
      expect(r.totals.visits).toBe(1);
      expect(r.totals.shareTaps).toBe(1);
      expect(r.timeseries.map((b) => [b.bucketStart, b.visits, b.taps])).toEqual([
        [at(300), 1, 0],
        [at(360), 0, 1],
        [at(420), 0, 0],
        [at(480), 0, 0],
        [at(540), 0, 0],
      ]);
    });

    it('campaign totals and one row per mobilisation', async () => {
      const r = await svc.getCampaignStats(ids.campaign, { interval: '1h' }, deps());
      expect(r.totals.visits).toBe(6);
      expect(r.totals.uniqueVisitors).toBe(4); // d1 visited both
      expect(r.totals.shareTaps).toBe(5);
      expect(r.perMobilisation).toEqual([
        expect.objectContaining({
          slug: `stats-b-${suffix}`,
          visits: 1,
          uniqueVisitors: 1,
          uniqueSharers: 1,
          shareTaps: 1,
          shareRate: 1,
        }),
        expect.objectContaining({
          slug: `stats-a-${suffix}`,
          visits: 5,
          uniqueVisitors: 4,
          uniqueSharers: 2,
          shareTaps: 4,
          shareRate: 0.5,
        }),
      ]);
    });

    it('without Redis the numbers are Postgres only (no error)', async () => {
      const down = createMemoryEventStore();
      down.state.down = true;
      const r = await svc.getMobilisationStats(
        ids.a,
        { interval: '5m' },
        { ...deps(), store: () => down },
      );
      expect(r.pendingIncluded).toBeNull();
      expect(r.totals.visits).toBe(4);
    });

    it('the mobilisation list and detail show the real share count', async () => {
      const { shareCounts } = await import('./share-counts');
      const counts = await shareCounts([ids.a, ids.b]);
      expect(counts.get(ids.a)).toBe(2); // stored started + fallback (failed not counted)
      expect(counts.get(ids.b)).toBe(1);
    });
  });

  describe('routes', () => {
    it('needs a signed-in admin; 404 for unknown ids', async () => {
      const route = await import('@/app/api/v1/admin/mobilisations/[id]/stats/route');
      const saved = actor.adminId;
      actor.adminId = '';
      expect((await get(route.GET, ids.a)).status).toBe(401);
      actor.adminId = saved;
      const missing = await get(route.GET, randomUUID());
      expect(missing.status).toBe(404);
      expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND');
      const res = await get(route.GET, ids.a, '?interval=1h');
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, max-age=15');
    });

    it('400 when the series would have too many points', async () => {
      const route = await import('@/app/api/v1/admin/campaigns/[id]/stats/route');
      const res = await get(
        route.GET,
        ids.campaign,
        `?interval=1m&from=${at(0)}&to=${at(3 * 86_400)}`,
      );
      expect(res.status).toBe(400);
      const bad = await get(route.GET, ids.campaign, '?interval=2m');
      expect(bad.status).toBe(400);
    });

    it('CSV export: streamed, no device ids, formula-safe, audit-logged', async () => {
      const route = await import('@/app/api/v1/admin/mobilisations/[id]/stats.csv/route');
      const res = await get(route.GET, ids.a);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
      expect(res.headers.get('content-disposition')).toMatch(
        /^attachment; filename="rooftop-stats-a-.+-events-\d{8}\.csv"$/,
      );
      const text = await res.text();
      const lines = text.replace(/^﻿/, '').trimEnd().split('\r\n');
      expect(lines[0]).toBe(
        'event,created_at,mobilisation_slug,variant_locale,variant_region,page_state,platform_key,method,outcome,action,country_code,device_type,os_family,referrer_domain,in_app_browser',
      );
      expect(lines).toHaveLength(1 + 4 + 3 + 1); // stored only: 4 visits, 3 shares, 1 action
      expect(text).not.toContain(suffix + '-d'); // no anonymous device ids
      expect(lines.filter((l) => l.startsWith('share,'))).toHaveLength(3);
      expect(lines[1]).toBe(`visit,${at(0)},stats-a-${suffix},,,live,,,,,NG,phone,Android,,false`);
      const audit = await db.auditLog.findFirst({
        where: { adminId: actor.adminId, action: 'stats.export', entityId: ids.a },
      });
      expect(audit).not.toBeNull();

      const camp = await import('@/app/api/v1/admin/campaigns/[id]/stats.csv/route');
      expect((await get(camp.GET, randomUUID())).status).toBe(404);
      const campText = await (await get(camp.GET, ids.campaign)).text();
      expect(campText.trimEnd().split('\r\n')).toHaveLength(1 + 5 + 4 + 1);
    });
  });

  describe('10,000 generated events', () => {
    let events: QueuedEvent[];

    beforeAll(async () => {
      const { generateFakeEvents } = await import('./fake-events');
      events = generateFakeEvents({
        mobilisations: [
          { id: ids.c1, campaignId: ids.bigCampaign },
          { id: ids.c2, campaignId: ids.bigCampaign },
        ],
        start: new Date(T0),
        devices: 4200,
        seed: 2026,
      });
      // All but the last 400 are "flushed"; the last 400 plus 100 already-stored ones are queued.
      const stored = events.slice(0, -400);
      for (let i = 0; i < stored.length; i += 2500) await insertBatch(stored.slice(i, i + 2500));
      await store.pushBack(
        keys('').queue,
        [...events.slice(-400), ...events.slice(1000, 1100)].map((e) => JSON.stringify(e)),
      );
      console.log(`[stats] generated ${events.length} events`);
    }, 600_000);

    it('match an independent JavaScript calculation', async () => {
      const ref = referenceStats(events, [ids.c1, ids.c2], 300);
      const r = await svc.getCampaignStats(ids.bigCampaign, { interval: '5m' }, deps());
      expect(r.totals).toEqual(ref.totals);
      expect(r.byPlatform).toEqual(ref.byPlatform);
      const sortC = <T extends { countryCode: string | null }>(xs: T[]) =>
        [...xs].sort((a, b) => String(a.countryCode).localeCompare(String(b.countryCode)));
      expect(sortC(r.byCountry)).toEqual(sortC(ref.byCountry));
      expect(r.timeseries).toEqual(ref.timeseries);
      for (const row of r.perMobilisation) {
        const one = referenceStats(events, [row.mobilisationId], 300).totals;
        expect([row.visits, row.uniqueVisitors, row.uniqueSharers, row.shareTaps]).toEqual([
          one.visits,
          one.uniqueVisitors,
          one.uniqueSharers,
          one.shareTaps,
        ]);
      }
    });

    it('run fast enough: under 500 ms in the database', async () => {
      const { statsSql, runStatsQuery } = await import('./query');
      const pending = await svc.readPending([ids.c1, ids.c2], () => store);
      const input = {
        mobilisationIds: [ids.c1, ids.c2],
        pending: pending!,
        intervalSeconds: 300,
        from: null,
        to: null,
        maxBuckets: 2000,
      };
      await runStatsQuery(input); // warm up
      const walls: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t = performance.now();
        await runStatsQuery(input);
        walls.push(performance.now() - t);
      }
      const plan = await db.$queryRaw<
        { 'QUERY PLAN': [{ 'Execution Time': number; 'Planning Time': number }] }[]
      >(Prisma.sql`explain (analyze, format json) ${statsSql(input)}`);
      const { 'Execution Time': exec, 'Planning Time': planning } = plan[0]!['QUERY PLAN'][0];
      walls.sort((a, b) => a - b);
      console.log(
        `[stats] ${events.length} events (+${input.pending.visits.length + input.pending.shares.length + input.pending.actions.length} queued): ` +
          `DB execution ${exec.toFixed(1)} ms, planning ${planning.toFixed(1)} ms, ` +
          `wall median ${walls[2]!.toFixed(0)} ms (min ${walls[0]!.toFixed(0)}, max ${walls[4]!.toFixed(0)})`,
      );
      expect(exec).toBeLessThan(500);
    });
  });
});

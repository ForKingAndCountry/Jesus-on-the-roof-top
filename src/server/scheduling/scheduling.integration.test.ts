/**
 * Go-live, end, reconcile, publish now and unpublish against Neon, with a fake QStash queue and a
 * fake clock. Times are a few minutes around the real clock (so reconcile only ever touches rows
 * that are genuinely due), and every test row gets its own region so overlap checks never meet
 * other rows. Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import type { MobilisationStatus } from '@/generated/prisma/enums';
import type { JobQueue } from '@/lib/qstash';

type Published = { id: string; path: string; body: Record<string, unknown>; notBefore: Date };
const fake = vi.hoisted(() => ({
  published: [] as Published[],
  cancelled: [] as string[],
}));

// The real module (signature checks stay real); only the queue is fake.
vi.mock('@/lib/qstash', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/qstash')>();
  const queue: JobQueue = {
    async publish(input) {
      const id = `msg_${fake.published.length + 1}_${Math.random().toString(36).slice(2, 8)}`;
      fake.published.push({ id, ...input });
      return id;
    },
    async cancel(id) {
      fake.cancelled.push(id);
    },
  };
  return { ...actual, getJobQueue: () => queue };
});

// R2 credentials are not needed: mirrorNow only checks that R2 is configured, and the copy
// itself goes through deps.mirror, which the tests fake.
const r2 = vi.hoisted(() => ({ configured: true }));
vi.mock('@/server/media/r2', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/media/r2')>();
  return {
    ...actual,
    getR2: () =>
      r2.configured
        ? { put: async () => {}, delete: async () => {}, publicUrl: (k: string) => k }
        : null,
  };
});

const enabled = Boolean(process.env.DATABASE_URL?.trim());
const suffix = randomUUID().slice(0, 8);
const MIN = 60_000;

describe.skipIf(!enabled)(
  'scheduling (Neon, fake QStash, fake clock)',
  { timeout: 180_000 },
  () => {
    let db: PrismaClient;
    let adminId: string;
    let assetId: string;
    let s: typeof import('./service');
    let publish: typeof import('./publish');
    let core: typeof import('@/server/mobilisations/core');
    let n = 0;

    const realNow = Date.now();
    let clock = new Date(realNow);
    const tags: string[] = [];
    const warmed: string[] = [];
    const deps = () => ({
      ...s.defaultSchedulingDeps,
      now: () => clock,
      delivery: () => 'cloudinary' as const,
      mirror: async () => undefined,
      revalidate: (m: { slug: string }) => {
        tags.push(`mobilisation:${m.slug}`);
        return [];
      },
      warm: async (urls: string[]) => void warmed.push(...urls),
    });
    const approver = () => ({
      id: adminId,
      ip: null,
      roles: [{ role: 'approver' as const, scopeType: 'global' as const, scopeId: null }],
    });

    /** A row as Module 5 leaves it after approval: scheduled, with a complete default variant. */
    async function scheduled(
      startMin: number,
      endMin: number | null,
      status: MobilisationStatus = 'scheduled',
    ) {
      n += 1;
      return db.mobilisation.create({
        data: {
          slug: `sched-${n}-${suffix}`,
          title: `Scheduling ${n}`,
          status,
          goLiveAt: new Date(realNow + startMin * MIN),
          endsAt: endMin === null ? null : new Date(realNow + endMin * MIN),
          variants: {
            create: {
              locale: 'en',
              regionCode: `T${n}${suffix}`.toUpperCase().slice(0, 20),
              isDefault: true,
              caption: 'Jesus is Lord',
              altText: 'A rooftop',
              mediaItems: { create: { position: 0, assetId } },
            },
          },
        },
      });
    }
    const status = async (id: string) =>
      (await db.mobilisation.findUniqueOrThrow({ where: { id } })).status;
    const at = (minutes: number) => {
      clock = new Date(realNow + minutes * MIN);
    };

    beforeAll(async () => {
      db = (await import('@/lib/db')).getDb();
      s = await import('./service');
      publish = await import('./publish');
      core = await import('@/server/mobilisations/core');
      const admin = await db.admin.create({
        data: { email: `test-sched-${suffix}@example.org`, name: 'Scheduling tester' },
      });
      adminId = admin.id;
      const r = {
        url: 'https://res.cloudinary.com/demo/image/upload/x/y',
        format: 'jpg',
        width: 10,
        height: 10,
        provider: 'cloudinary',
      };
      assetId = (
        await db.asset.create({
          data: {
            originalKey: `rooftop/development/sched-${suffix}`,
            mimeType: 'image/jpeg',
            width: 1080,
            height: 1080,
            bytes: 1000,
            createdById: adminId,
            renditions: { display: r, display_small: r, share: r, og: r },
          },
        })
      ).id;
    }, 180_000);

    beforeEach(() => {
      at(0);
      fake.published.length = 0;
      fake.cancelled.length = 0;
      tags.length = 0;
      warmed.length = 0;
    });

    afterAll(async () => {
      if (!db || !adminId) return;
      const ids = (
        await db.mobilisation.findMany({
          where: { slug: { endsWith: suffix } },
          select: { id: true },
        })
      ).map((m) => m.id);
      await db.auditLog.deleteMany({ where: { entityId: { in: ids } } });
      await db.mobilisation.deleteMany({ where: { id: { in: ids } } });
      await db.asset.deleteMany({ where: { createdById: adminId } });
      await db.auditLog.deleteMany({ where: { adminId } });
      await db.admin.delete({ where: { id: adminId } });
    }, 180_000);

    it('scheduleJobs: a go-live and an end job at the right times; rescheduling cancels the old ones', async () => {
      const m = await scheduled(10, 70);
      const first = await s.scheduleJobs(m.id, deps());
      expect(fake.published.map((p) => [p.path, p.notBefore.getTime(), p.body])).toEqual([
        [
          '/api/v1/internal/jobs/go-live',
          m.goLiveAt!.getTime(),
          { mobilisationId: m.id, expectedGoLiveAt: m.goLiveAt!.toISOString() },
        ],
        [
          '/api/v1/internal/jobs/end',
          m.endsAt!.getTime(),
          { mobilisationId: m.id, expectedEndsAt: m.endsAt!.toISOString() },
        ],
      ]);
      expect(await db.mobilisation.findUnique({ where: { id: m.id } })).toMatchObject(first);

      await db.mobilisation.update({
        where: { id: m.id },
        data: { goLiveAt: new Date(realNow + 20 * MIN) },
      });
      const second = await s.scheduleJobs(m.id, deps());
      expect(fake.cancelled.sort()).toEqual([first.goLiveJobId, first.endJobId].sort());
      expect(second.goLiveJobId).not.toBe(first.goLiveJobId);
    });

    it('on time: goes live once, purges caches, warms images, audited as the system', async () => {
      const m = await scheduled(5, 65);
      at(5);
      const job = { mobilisationId: m.id, expectedGoLiveAt: m.goLiveAt!.toISOString() };
      expect(await s.runGoLiveJob(job, deps())).toMatchObject({ result: 'went_live', to: 'live' });
      expect(await status(m.id)).toBe('live');
      expect(tags).toContain(`mobilisation:${m.slug}`);
      expect(warmed.length).toBeGreaterThan(0);

      // Delivered twice (QStash retries): harmless.
      expect((await s.runGoLiveJob(job, deps())).result).toBe('unchanged');
      const audits = await db.auditLog.findMany({
        where: { entityId: m.id, action: 'mobilisation.go_live' },
      });
      expect(audits).toHaveLength(1);
      expect(audits[0]!.adminId).toBeNull();
    });

    it('late: a go-live job arriving after the end time ends it directly; the end job then does nothing', async () => {
      const m = await scheduled(-30, -1);
      const res = await s.runGoLiveJob(
        { mobilisationId: m.id, expectedGoLiveAt: m.goLiveAt!.toISOString() },
        deps(),
      );
      expect(res).toMatchObject({ result: 'ended', from: 'scheduled', to: 'ended' });
      const row = await db.mobilisation.findUniqueOrThrow({ where: { id: m.id } });
      expect(row.publishedAt?.getTime()).toBe(m.goLiveAt!.getTime());
      expect(
        (
          await s.runEndJob(
            { mobilisationId: m.id, expectedEndsAt: m.endsAt!.toISOString() },
            deps(),
          )
        ).result,
      ).toBe('unchanged');
    });

    it('stale: a job for an old time is ignored after a reschedule', async () => {
      const m = await scheduled(5, null);
      await db.mobilisation.update({
        where: { id: m.id },
        data: { goLiveAt: new Date(realNow + 50 * MIN) },
      });
      at(10);
      const res = await s.runGoLiveJob(
        { mobilisationId: m.id, expectedGoLiveAt: m.goLiveAt!.toISOString() },
        deps(),
      );
      expect(res.result).toBe('stale');
      expect(await status(m.id)).toBe('scheduled');
    });

    it('never arrives: reconcile puts it live, then ends it', async () => {
      const m = await scheduled(-2, 3);
      const live = await s.reconcile(deps());
      expect(live.changed).toContainEqual(
        expect.objectContaining({ mobilisationId: m.id, to: 'live' }),
      );
      expect(await status(m.id)).toBe('live');

      at(4);
      const ended = await s.reconcile(deps());
      expect(ended.changed).toContainEqual(
        expect.objectContaining({ mobilisationId: m.id, to: 'ended' }),
      );
      expect(await status(m.id)).toBe('ended');
    });

    it('reconcile re-creates go-live jobs that are missing', async () => {
      const m = await scheduled(30, null);
      const res = await s.reconcile(deps());
      expect(res.rescheduled).toContain(m.id);
      expect((await db.mobilisation.findUniqueOrThrow({ where: { id: m.id } })).goLiveJobId).toBe(
        fake.published.find((p) => p.body.mobilisationId === m.id)!.id,
      );
    });

    it('publish now: live at once, old go-live job cancelled, end job renewed', async () => {
      const m = await scheduled(60, 120);
      const jobs = await s.scheduleJobs(m.id, deps());
      fake.published.length = 0;

      at(1);
      const res = await publish.publishNow(
        m.id,
        approver(),
        { ...core.defaultDeps, now: () => clock },
        deps(),
      );
      expect(res).toMatchObject({ status: 'live', goLiveAt: clock.toISOString() });
      expect(fake.cancelled).toContain(jobs.goLiveJobId);
      expect(fake.published.map((p) => p.path)).toEqual(['/api/v1/internal/jobs/end']);
      expect(tags).toContain(`mobilisation:${m.slug}`);
    });

    it('unpublish while live: off at once, jobs cancelled, reason audited; editors cannot', async () => {
      const m = await scheduled(-5, 60, 'live');
      const jobs = await s.scheduleJobs(m.id, deps());

      const editor = {
        ...approver(),
        roles: [{ role: 'editor' as const, scopeType: 'global' as const, scopeId: null }],
      };
      await expect(
        publish.unpublish(m.id, 'Wrong image', editor, core.defaultDeps, deps()),
      ).rejects.toMatchObject({
        status: 403,
      });

      const res = await publish.unpublish(
        m.id,
        'Wrong image',
        approver(),
        core.defaultDeps,
        deps(),
      );
      expect(res.status).toBe('unpublished');
      expect(res.unpublishedAt).not.toBeNull();
      expect(tags).toContain(`mobilisation:${m.slug}`);
      expect(fake.cancelled).toContain(jobs.endJobId);
      const audit = await db.auditLog.findFirst({
        where: { entityId: m.id, action: 'mobilisation.unpublish' },
      });
      expect(audit?.after).toMatchObject({ reason: 'Wrong image' });

      // Can't be unpublished twice, or published again.
      await expect(
        publish.unpublish(m.id, 'Again', approver(), core.defaultDeps, deps()),
      ).rejects.toMatchObject({
        code: 'INVALID_TRANSITION',
      });
    });

    it('mirror now copies every image whatever MEDIA_DELIVERY says, reports failures, audits', async () => {
      const m = await scheduled(60, null);
      const tried: string[] = [];
      const res = await s.mirrorNow(
        m.id,
        { id: adminId, ip: null },
        {
          ...deps(),
          mirror: async (id: string) => {
            tried.push(id);
            throw new Error('bucket unreachable');
          },
        },
      );
      expect(tried).toEqual([assetId]);
      expect(res).toEqual({
        assets: 1,
        mirrored: 0,
        failed: [{ assetId, message: 'bucket unreachable' }],
        delivery: 'cloudinary',
      });

      const ok = await s.mirrorNow(m.id, { id: adminId, ip: null }, deps());
      expect(ok).toMatchObject({ assets: 1, mirrored: 1, failed: [] });
      const audits = await db.auditLog.count({
        where: { entityId: m.id, action: 'mobilisation.mirror' },
      });
      expect(audits).toBe(2);

      await expect(
        s.mirrorNow(randomUUID(), { id: adminId, ip: null }, deps()),
      ).rejects.toMatchObject({ status: 404 });
      r2.configured = false;
      try {
        await expect(s.mirrorNow(m.id, { id: adminId, ip: null }, deps())).rejects.toMatchObject({
          code: 'R2_NOT_CONFIGURED',
          status: 503,
        });
      } finally {
        r2.configured = true;
      }
    });

    it('internal job endpoints refuse unsigned calls (401)', async () => {
      const route = await import('@/app/api/v1/internal/jobs/go-live/route');
      const res = await route.POST(
        new Request('http://localhost:3000/api/v1/internal/jobs/go-live', {
          method: 'POST',
          body: JSON.stringify({ mobilisationId: 'x', expectedGoLiveAt: new Date().toISOString() }),
        }),
      );
      expect(res.status).toBe(401);
    });
  },
);

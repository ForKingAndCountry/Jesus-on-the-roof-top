/**
 * Upload endpoints end to end: real route handlers, role checks and Neon database. Cloudinary,
 * R2 and image downloads are fakes (src/lib/testing/media.ts). Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import type { AdminRole, MobilisationStatus } from '@/generated/prisma/enums';

const actor = vi.hoisted(() => ({ adminId: '', roles: ['editor'] as AdminRole[] }));
const fakes = vi.hoisted(() => ({}) as { cloudinary: any; r2: any }); // eslint-disable-line @typescript-eslint/no-explicit-any

vi.mock('@/lib/auth/guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/guard')>();
  const { testGuardDeps } = await import('@/lib/testing/guard');
  return {
    ...actual,
    requireAdmin: (req: Request, opts?: Parameters<typeof actual.requireAdmin>[1]) =>
      actual.requireAdmin(req, opts, testGuardDeps(actor)),
  };
});
vi.mock('@/server/media/cloudinary', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/media/cloudinary')>()),
  getCloudinary: () => fakes.cloudinary,
}));
vi.mock('@/server/media/r2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/media/r2')>()),
  getR2: () => fakes.r2,
}));

const enabled = Boolean(process.env.DATABASE_URL?.trim());
const suffix = randomUUID().slice(0, 8);
const BASE = 'http://localhost:3000/api/v1/admin';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Handler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

async function call(handler: Handler, opts: { method?: string; id?: string; body?: unknown } = {}) {
  const req = new Request(`${BASE}/test`, {
    method: opts.method ?? 'GET',
    headers: { 'content-type': 'application/json' },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = await handler(req, { params: Promise.resolve({ id: opts.id ?? '' }) });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
}

describe.skipIf(!enabled)('media upload endpoints (Neon)', { timeout: 120_000 }, () => {
  let db: PrismaClient;
  let routes: {
    uploads: typeof import('@/app/api/v1/admin/uploads/route');
    complete: typeof import('@/app/api/v1/admin/uploads/complete/route');
    asset: typeof import('@/app/api/v1/admin/assets/[id]/route');
  };
  let service: typeof import('./service');
  const as = (...roles: AdminRole[]) => {
    actor.roles = roles;
  };

  /** Ask for upload params, then "upload" an image to the fake Cloudinary under that id. */
  async function upload(image: Json = {}) {
    const params = await call(routes.uploads.POST, { method: 'POST' });
    expect(params.status).toBe(200);
    fakes.cloudinary.upload({ publicId: params.body.publicId, ...image });
    return params.body.publicId as string;
  }
  const complete = (publicId: string) =>
    call(routes.complete.POST, { method: 'POST', body: { publicId } });

  /** A mobilisation in `status` whose default variant shows the asset. */
  async function useIn(assetId: string, status: MobilisationStatus) {
    return db.mobilisation.create({
      data: {
        slug: `media-test-${status}-${randomUUID().slice(0, 6)}-${suffix}`,
        title: 'Media test',
        status,
        variants: {
          create: {
            locale: 'en',
            isDefault: true,
            mediaItems: { create: { position: 0, assetId } },
          },
        },
      },
    });
  }

  beforeAll(async () => {
    const media = await import('@/lib/testing/media');
    fakes.cloudinary = media.fakeCloudinary();
    fakes.r2 = media.fakeR2();
    // Answer Cloudinary image requests (warm-up, mirror downloads); pass everything else on.
    const realFetch = globalThis.fetch;
    const imageFetch = media.fakeImageFetch();
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input instanceof Request ? input.url : input).startsWith('https://res.cloudinary.com/')
        ? imageFetch(input, init)
        : realFetch(input, init),
    );

    db = (await import('@/lib/db')).getDb();
    service = await import('./service');
    routes = {
      uploads: await import('@/app/api/v1/admin/uploads/route'),
      complete: await import('@/app/api/v1/admin/uploads/complete/route'),
      asset: await import('@/app/api/v1/admin/assets/[id]/route'),
    };
    const admin = await db.admin.create({
      data: { email: `test-media-${suffix}@example.org`, name: 'Media tester' },
    });
    actor.adminId = admin.id;
  }, 120_000);

  beforeEach(() => as('editor'));

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (!db || !actor.adminId) return;
    await db.mobilisation.deleteMany({ where: { slug: { endsWith: suffix } } });
    await db.asset.deleteMany({ where: { createdById: actor.adminId } });
    await db.auditLog.deleteMany({ where: { adminId: actor.adminId } });
    await db.admin.delete({ where: { id: actor.adminId } });
  }, 120_000);

  it('upload → complete creates an asset with all four renditions, audit-logged', async () => {
    const publicId = await upload({ width: 2400, height: 3000, format: 'png', bytes: 5_000_000 });
    expect(publicId).toMatch(/^rooftop\/development\//);

    const res = await complete(publicId);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      originalKey: publicId,
      mimeType: 'image/png',
      width: 2400,
      height: 3000,
      bytes: 5_000_000,
      createdById: actor.adminId,
    });
    expect(Object.keys(res.body.renditions)).toEqual(['display', 'display_small', 'share', 'og']);
    expect(res.body.renditions.display).toMatchObject({ width: 1080, height: 1350, r2Url: null });
    expect(res.body.renditions.share.bytes).toBeLessThanOrEqual(1.5 * 1024 * 1024);

    const audit = await db.auditLog.findFirst({
      where: { entityId: res.body.id, action: 'asset.create' },
    });
    expect(audit?.adminId).toBe(actor.adminId);

    // Completing twice is harmless: same asset, 200.
    const again = await complete(publicId);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(res.body.id);
  });

  it.each([
    ['too small', { width: 800 }, 'IMAGE_TOO_SMALL'],
    ['wrong format', { format: 'gif' }, 'IMAGE_FORMAT_NOT_ALLOWED'],
    ['too large', { bytes: 11 * 1024 * 1024 }, 'IMAGE_TOO_LARGE'],
  ])('rejects a %s image with 422 and removes it from Cloudinary', async (_, image, code) => {
    const publicId = await upload(image);
    const res = await complete(publicId);
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ code: 'IMAGE_REJECTED' });
    expect(res.body.error.details.problems.map((p: Json) => p.code)).toEqual([code]);
    expect(fakes.cloudinary.destroyed).toContain(publicId);
    expect(await db.asset.count({ where: { originalKey: publicId } })).toBe(0);
  });

  it('404 for an id that was never uploaded; 400 for ids we did not issue', async () => {
    const missing = await complete(`rooftop/development/${randomUUID()}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('UPLOAD_NOT_FOUND');

    expect((await complete('someone-elses-image')).status).toBe(400);
    const otherEnv = await complete(`rooftop/production/${randomUUID()}`);
    expect(otherEnv.status).toBe(400);
    expect(otherEnv.body.error.details[0].path).toBe('publicId');
  });

  it('analysts can view assets but not upload or delete', async () => {
    const asset = (await complete(await upload())).body;
    as('analyst');
    expect((await call(routes.uploads.POST, { method: 'POST' })).status).toBe(403);
    expect((await complete('rooftop/development/x')).status).toBe(403);
    expect((await call(routes.asset.DELETE, { method: 'DELETE', id: asset.id })).status).toBe(403);
    const view = await call(routes.asset.GET, { id: asset.id });
    expect(view.status).toBe(200);
    expect(view.body.usedBy).toEqual([]);
  });

  it('delete: refused while a non-draft mobilisation uses it; drafts just lose the image', async () => {
    const asset = (await complete(await upload())).body;
    const draft = await useIn(asset.id, 'draft');
    const scheduled = await useIn(asset.id, 'scheduled');

    const view = await call(routes.asset.GET, { id: asset.id });
    expect(view.body.usedBy).toHaveLength(2);

    const refused = await call(routes.asset.DELETE, { method: 'DELETE', id: asset.id });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({
      code: 'ASSET_IN_USE',
      details: { mobilisationIds: [scheduled.id] },
    });

    await db.mobilisation.delete({ where: { id: scheduled.id } });
    const deleted = await call(routes.asset.DELETE, { method: 'DELETE', id: asset.id });
    expect(deleted.status).toBe(204);
    expect(await db.asset.count({ where: { id: asset.id } })).toBe(0);
    expect(await db.mediaItem.count({ where: { variant: { mobilisationId: draft.id } } })).toBe(0);
    expect(fakes.cloudinary.destroyed).toContain(asset.originalKey);
    expect(await db.auditLog.count({ where: { entityId: asset.id, action: 'asset.delete' } })).toBe(
      1,
    );

    expect((await call(routes.asset.GET, { id: asset.id })).status).toBe(404);
  });

  it('mirrors renditions to R2 once, with immutable caching, and serves them in r2 mode', async () => {
    const asset = (await complete(await upload())).body;
    const mirrored = await service.mirrorAssetToR2(asset.id);

    const keys = [...fakes.r2.objects.keys()].filter((k: string) => k.includes(asset.id));
    expect(keys.sort()).toEqual(
      [
        `rooftop/${asset.id}/display.webp`,
        `rooftop/${asset.id}/display_small.webp`,
        `rooftop/${asset.id}/og.jpg`,
        `rooftop/${asset.id}/share.jpg`,
      ].sort(),
    );
    expect(mirrored.renditions.share?.r2Url).toBe(
      `https://media.example.org/rooftop/${asset.id}/share.jpg`,
    );

    // r2 mode serves the R2 copy; running the mirror again uploads nothing new.
    const r2Deps = { ...service.defaultMediaDeps, deliveryMode: () => 'r2' as const };
    expect((await service.getAsset(asset.id, r2Deps)).renditions.og?.url).toBe(
      `https://media.example.org/rooftop/${asset.id}/og.jpg`,
    );
    fakes.r2.objects.clear();
    await service.mirrorAssetToR2(asset.id);
    expect(fakes.r2.objects.size).toBe(0);
  });
});

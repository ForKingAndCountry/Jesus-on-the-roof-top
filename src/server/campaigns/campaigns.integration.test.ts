/**
 * Campaign endpoints end to end: real route handlers, real role checks, real Neon database.
 * Only the session lookup is faked (src/lib/testing/guard.ts). Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import type { AdminRole } from '@/generated/prisma/enums';

const actor = vi.hoisted(() => ({ adminId: '', roles: ['editor'] as AdminRole[] }));

vi.mock('@/lib/auth/guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/guard')>();
  const { testGuardDeps } = await import('@/lib/testing/guard');
  return {
    ...actual,
    requireAdmin: (req: Request, opts?: Parameters<typeof actual.requireAdmin>[1]) =>
      actual.requireAdmin(req, opts, testGuardDeps(actor)),
  };
});

// Cache purges need a Next request context; here they only need not to fail.
vi.mock('next/cache', () => ({ revalidateTag: () => undefined }));

const enabled = Boolean(process.env.DATABASE_URL?.trim());
const suffix = randomUUID().slice(0, 8);
const BASE = 'http://localhost:3000/api/v1/admin/campaigns';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function call(
  handler: (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>,
  opts: { method?: string; path?: string; id?: string; body?: unknown } = {},
): Promise<{ status: number; body: Json }> {
  const req = new Request(`${BASE}${opts.path ?? ''}`, {
    method: opts.method ?? 'GET',
    headers: { 'content-type': 'application/json' },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = await handler(req, { params: Promise.resolve({ id: opts.id ?? '' }) });
  return { status: res.status, body: await res.json() };
}

describe.skipIf(!enabled)('campaign endpoints (Neon)', { timeout: 120_000 }, () => {
  let db: PrismaClient;
  let routes: {
    list: typeof import('@/app/api/v1/admin/campaigns/route');
    item: typeof import('@/app/api/v1/admin/campaigns/[id]/route');
    archive: typeof import('@/app/api/v1/admin/campaigns/[id]/archive/route');
    unarchive: typeof import('@/app/api/v1/admin/campaigns/[id]/unarchive/route');
  };
  const as = (...roles: AdminRole[]) => {
    actor.roles = roles;
  };
  const create = (body: Json) => call(routes.list.POST, { method: 'POST', body });

  beforeAll(async () => {
    db = (await import('@/lib/db')).getDb();
    routes = {
      list: await import('@/app/api/v1/admin/campaigns/route'),
      item: await import('@/app/api/v1/admin/campaigns/[id]/route'),
      archive: await import('@/app/api/v1/admin/campaigns/[id]/archive/route'),
      unarchive: await import('@/app/api/v1/admin/campaigns/[id]/unarchive/route'),
    };
    const admin = await db.admin.create({
      data: { email: `test-campaigns-${suffix}@example.org`, name: 'Campaign tester' },
    });
    actor.adminId = admin.id;
  }, 120_000);

  beforeEach(() => as('editor'));

  afterAll(async () => {
    if (!db || !actor.adminId) return;
    await db.auditLog.deleteMany({ where: { adminId: actor.adminId } });
    await db.campaign.deleteMany({ where: { slug: { contains: suffix } } });
    await db.admin.delete({ where: { id: actor.adminId } });
  }, 120_000);

  it('creates a campaign, generating the slug from the name, and audit-logs it', async () => {
    const res = await create({
      name: `Test Retreat ${suffix}`,
      description: 'A test campaign',
      defaultCtaLabel: 'Register',
      defaultCtaUrl: 'https://example.org/register',
      defaultHashtags: ['#TestTag', 'testtag'],
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      slug: `test-retreat-${suffix}`,
      status: 'active',
      defaultHashtags: ['TestTag'],
      mobilisationCount: 0,
      previousSlugs: [],
    });
    const audit = await db.auditLog.findFirst({
      where: { entityId: res.body.id, action: 'campaign.create' },
    });
    expect(audit?.adminId).toBe(actor.adminId);
  });

  it('adds -2 when the generated slug is taken; refuses an explicit duplicate with 409', async () => {
    const second = await create({ name: `Test Retreat ${suffix}` });
    expect(second.body.slug).toBe(`test-retreat-${suffix}-2`);

    const dup = await create({ name: 'Another', slug: `test-retreat-${suffix}` });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatchObject({ code: 'SLUG_TAKEN', details: { field: 'slug' } });
  });

  it('returns validation errors in the standard shape', async () => {
    const res = await create({ name: 'ab', defaultCtaUrl: 'http://insecure.example.org' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.map((d: Json) => d.path).sort()).toEqual([
      'defaultCtaUrl',
      'name',
    ]);

    const crossField = await create({ name: `Bad CTA ${suffix}`, defaultCtaLabel: 'Register' });
    expect(crossField.status).toBe(400);
    expect(crossField.body.error.details[0].path).toBe('defaultCtaUrl');
  });

  it('analysts can read but not create', async () => {
    as('analyst');
    expect((await create({ name: `Analyst ${suffix}` })).status).toBe(403);
    expect((await call(routes.list.GET)).status).toBe(200);
  });

  it('changing the slug keeps the old one as a redirect that no other campaign can take', async () => {
    const c = (await create({ name: `Slug Change ${suffix}` })).body;
    const updated = await call(routes.item.PATCH, {
      method: 'PATCH',
      id: c.id,
      body: { slug: `renamed-${suffix}` },
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ slug: `renamed-${suffix}`, previousSlugs: [c.slug] });

    const thief = await create({ name: 'Thief', slug: c.slug });
    expect(thief.status).toBe(409);
  });

  it('PATCH checks rules on the merged record and skips no-op updates', async () => {
    const c = (await create({ name: `Patch ${suffix}`, defaultCtaUrl: 'https://example.org/a' }))
      .body;

    // Removing the link while a label is set would leave a label with no link.
    await call(routes.item.PATCH, { method: 'PATCH', id: c.id, body: { defaultCtaLabel: 'Go' } });
    const bad = await call(routes.item.PATCH, {
      method: 'PATCH',
      id: c.id,
      body: { defaultCtaUrl: null },
    });
    expect(bad.status).toBe(400);

    const before = await db.auditLog.count({ where: { entityId: c.id } });
    const same = await call(routes.item.PATCH, {
      method: 'PATCH',
      id: c.id,
      body: { name: `Patch ${suffix}` },
    });
    expect(same.status).toBe(200);
    expect(await db.auditLog.count({ where: { entityId: c.id } })).toBe(before);
  });

  it('archive: approver+ only, blocks new mobilisations, safe to repeat, reversible', async () => {
    const { assertCampaignAcceptsMobilisations } = await import('./service');
    const c = (await create({ name: `Archive Me ${suffix}` })).body;

    expect((await call(routes.archive.POST, { method: 'POST', id: c.id })).status).toBe(403);

    as('approver');
    const archived = await call(routes.archive.POST, { method: 'POST', id: c.id });
    expect(archived.body).toMatchObject({ status: 'archived' });
    expect(archived.body.archivedAt).not.toBeNull();
    await expect(assertCampaignAcceptsMobilisations(c.id)).rejects.toMatchObject({
      code: 'CAMPAIGN_ARCHIVED',
      status: 422,
    });

    const again = await call(routes.archive.POST, { method: 'POST', id: c.id });
    expect(again.status).toBe(200);
    expect(await db.auditLog.count({ where: { entityId: c.id, action: 'campaign.archive' } })).toBe(
      1,
    );

    const restored = await call(routes.unarchive.POST, { method: 'POST', id: c.id });
    expect(restored.body).toMatchObject({ status: 'active', archivedAt: null });
    await expect(assertCampaignAcceptsMobilisations(c.id)).resolves.toBeUndefined();
  });

  it('lists with filters and cursor pagination', async () => {
    const page1 = await call(routes.list.GET, { path: `?search=${suffix}&limit=2` });
    expect(page1.status).toBe(200);
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.nextCursor).toBeTruthy();

    const page2 = await call(routes.list.GET, {
      path: `?search=${suffix}&limit=2&cursor=${page1.body.nextCursor}`,
    });
    const ids1 = page1.body.items.map((c: Json) => c.id);
    expect(page2.body.items.every((c: Json) => !ids1.includes(c.id))).toBe(true);

    const old = (await create({ name: `Old Meeting ${suffix}` })).body;
    as('approver');
    await call(routes.archive.POST, { method: 'POST', id: old.id });
    const archivedOnly = await call(routes.list.GET, { path: `?search=${suffix}&status=archived` });
    expect(archivedOnly.body.items.map((c: Json) => c.id)).toEqual([old.id]);
  });

  it('404 for an unknown campaign', async () => {
    const res = await call(routes.item.GET, { id: randomUUID() });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

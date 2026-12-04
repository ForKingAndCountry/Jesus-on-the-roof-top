/**
 * Platforms and settings end to end: real route handlers, role checks, Neon. The session lookup
 * is faked (src/lib/testing/guard.ts) and Next's cache is replaced by a pass-through that records
 * purged tags. The dev branch's real platforms and settings are snapshotted first and restored
 * afterwards. Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Platform, PrismaClient, Setting } from '@/generated/prisma/client';
import { Prisma } from '@/generated/prisma/client';
import type { AdminRole } from '@/generated/prisma/enums';

const actor = vi.hoisted(() => ({ adminId: '', roles: ['super_admin'] as AdminRole[] }));
const purged = vi.hoisted(() => [] as string[]);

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
  revalidateTag: (tag: string) => void purged.push(tag),
}));

const enabled = Boolean(process.env.DATABASE_URL?.trim());
const suffix = randomUUID().slice(0, 8);
const API = 'http://localhost:3000/api/v1';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Handler = (
  req: Request,
  ctx: { params: Promise<Record<string, string>> },
) => Promise<Response>;

async function call(
  handler: unknown,
  opts: { method?: string; body?: unknown; params?: Record<string, string> } = {},
) {
  const req = new Request(`${API}/x`, {
    method: opts.method ?? 'GET',
    headers: { 'content-type': 'application/json' },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = await (handler as Handler)(req, { params: Promise.resolve(opts.params ?? {}) });
  return { status: res.status, headers: res.headers, body: (await res.json()) as Json };
}

describe.skipIf(!enabled)('platforms and settings (Neon)', { timeout: 180_000 }, () => {
  let db: PrismaClient;
  let platformsBefore: Platform[];
  let settingsBefore: Setting[];
  let admin: typeof import('@/app/api/v1/admin/platforms/route');
  let adminOne: typeof import('@/app/api/v1/admin/platforms/[key]/route');
  let pub: typeof import('@/app/api/v1/platforms/route');
  let settings: typeof import('@/app/api/v1/admin/settings/route');
  let site: typeof import('@/app/api/v1/site/route');
  const key = `t-${suffix}`;

  beforeAll(async () => {
    db = (await import('@/lib/db')).getDb();
    platformsBefore = await db.platform.findMany();
    settingsBefore = await db.setting.findMany();
    actor.adminId = (
      await db.admin.create({
        data: { email: `test-plat-${suffix}@example.org`, name: 'Platforms tester' },
      })
    ).id;
    admin = await import('@/app/api/v1/admin/platforms/route');
    adminOne = await import('@/app/api/v1/admin/platforms/[key]/route');
    pub = await import('@/app/api/v1/platforms/route');
    settings = await import('@/app/api/v1/admin/settings/route');
    site = await import('@/app/api/v1/site/route');
  }, 180_000);

  beforeEach(() => {
    actor.roles = ['super_admin'];
    purged.length = 0;
  });

  afterAll(async () => {
    if (!db) return;
    // Put the real platforms and settings back exactly as they were.
    await db.platform.deleteMany({ where: { key: { notIn: platformsBefore.map((p) => p.key) } } });
    for (const p of platformsBefore) {
      await db.platform.update({
        where: { key: p.key },
        data: {
          label: p.label,
          enabled: p.enabled,
          position: p.position,
          hintKey: p.hintKey,
          methods: p.methods as Prisma.InputJsonValue,
        },
      });
    }
    await db.setting.deleteMany({ where: { key: { notIn: settingsBefore.map((s) => s.key) } } });
    for (const s of settingsBefore) {
      await db.setting.update({
        where: { key: s.key },
        data: { value: s.value === null ? Prisma.JsonNull : (s.value as Prisma.InputJsonValue) },
      });
    }
    if (actor.adminId) {
      await db.auditLog.deleteMany({ where: { adminId: actor.adminId } });
      await db.admin.delete({ where: { id: actor.adminId } });
    }
  }, 180_000);

  it('only super admins manage platforms and settings', async () => {
    actor.roles = ['approver'];
    expect((await call(admin.GET)).status).toBe(403);
    expect(
      (
        await call(adminOne.PATCH, {
          method: 'PATCH',
          params: { key: 'tiktok' },
          body: { enabled: false },
        })
      ).status,
    ).toBe(403);
    expect((await call(settings.GET)).status).toBe(403);
    expect(
      (await call(settings.PATCH, { method: 'PATCH', body: { approvalRequired: false } })).status,
    ).toBe(403);
  });

  it('add a platform: off by default, placed where asked, audited, purges "platforms"', async () => {
    const res = await call(admin.POST, {
      method: 'POST',
      body: {
        key,
        label: 'Telegram',
        position: 1,
        methods: [
          { id: 'native-file' },
          {
            id: 'web-intent',
            config: { urlTemplate: 'https://t.me/share/url?url={url}&text={caption}' },
          },
        ],
      },
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ key, enabled: false, position: 1 });
    expect(purged).toContain('platforms');

    const list = await call(admin.GET);
    const positions = list.body.items.map((p: Json) => p.position);
    expect(positions).toEqual(positions.map((_: number, i: number) => i + 1)); // 1..n, no gaps
    expect(list.body.items[0].key).toBe(key);

    const dup = await call(admin.POST, {
      method: 'POST',
      body: { key, label: 'Again', methods: [{ id: 'native-file' }] },
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('KEY_TAKEN');

    const audit = await db.auditLog.findFirst({
      where: { action: 'platform.create', entityId: key },
    });
    expect(audit?.adminId).toBe(actor.adminId);
  });

  it('invalid method config: 400 with field-level errors', async () => {
    const res = await call(adminOne.PATCH, {
      method: 'PATCH',
      params: { key },
      body: {
        methods: [
          { id: 'web-intent', config: { urlTemplate: 'https://t.me/share?x={title}' } },
          { id: 'download-open', config: { appUrl: 'javascript://x' } },
        ],
      },
    });
    expect(res.status).toBe(400);
    const paths = res.body.error.details.map((d: Json) => d.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        'methods.0.config.urlTemplate',
        'methods.1.config.appUrl',
        'methods.1.config.hintKey',
      ]),
    );
  });

  it('disabling TikTok removes it from GET /platforms (and the purge makes it immediate)', async () => {
    const tiktok = await db.platform.findUnique({ where: { key: 'tiktok' } });
    if (!tiktok) return; // dev branch not seeded
    await call(adminOne.PATCH, {
      method: 'PATCH',
      params: { key: 'tiktok' },
      body: { enabled: true },
    });
    let res = await call(pub.GET);
    expect(res.body.platforms.map((p: Json) => p.key)).toContain('tiktok');

    purged.length = 0;
    const off = await call(adminOne.PATCH, {
      method: 'PATCH',
      params: { key: 'tiktok' },
      body: { enabled: false },
    });
    expect(off.body.enabled).toBe(false);
    expect(purged).toEqual(['platforms']);
    res = await call(pub.GET);
    expect(res.body.platforms.map((p: Json) => p.key)).not.toContain('tiktok');
    expect(res.headers.get('cache-control')).toBe(
      'public, max-age=0, s-maxage=240, stale-while-revalidate=60',
    );
    // Public shape: no ids, no enabled flag, no positions.
    for (const p of res.body.platforms)
      expect(Object.keys(p).sort()).toEqual(['hintKey', 'key', 'label', 'methods']);
  });

  it('reorder: moving a platform shifts the others; resending the same values is a no-op', async () => {
    const before = (await call(admin.GET)).body.items.map((p: Json) => p.key);
    const res = await call(adminOne.PATCH, {
      method: 'PATCH',
      params: { key },
      body: { position: 3 },
    });
    expect(res.body.position).toBe(3);
    const after = (await call(admin.GET)).body.items.map((p: Json) => p.key);
    const expected = before.filter((k: string) => k !== key);
    expected.splice(2, 0, key);
    expect(after).toEqual(expected);

    purged.length = 0;
    const same = await call(adminOne.PATCH, {
      method: 'PATCH',
      params: { key },
      body: { position: 3, label: 'Telegram' },
    });
    expect(same.status).toBe(200);
    expect(purged).toEqual([]);
    expect(await db.auditLog.count({ where: { action: 'platform.update', entityId: key } })).toBe(
      1,
    );
  });

  it('unknown platform → 404', async () => {
    expect(
      (
        await call(adminOne.PATCH, {
          method: 'PATCH',
          params: { key: `nope-${suffix}` },
          body: { enabled: true },
        })
      ).status,
    ).toBe(404);
  });

  it('settings: PATCH validates per field, saves, audits the change, purges "site"', async () => {
    const bad = await call(settings.PATCH, {
      method: 'PATCH',
      body: { shareWindowMinutes: 0, siteNotice: { text: 'Hi', level: 'panic' } },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.map((d: Json) => d.path)).toEqual(
      expect.arrayContaining(['shareWindowMinutes', 'siteNotice.level']),
    );

    const notice = { text: `Prayer at 6pm ${suffix}`, level: 'urgent' };
    const res = await call(settings.PATCH, {
      method: 'PATCH',
      body: { siteNotice: notice, defaultLocale: 'fr' },
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ siteNotice: notice, defaultLocale: 'fr' });
    expect(purged).toEqual(['site']);

    const audit = await db.auditLog.findFirst({
      where: { action: 'settings.update', adminId: actor.adminId },
      orderBy: { id: 'desc' },
    });
    expect(Object.keys(audit?.after as object).sort()).toEqual(['defaultLocale', 'siteNotice']);

    // Public /site shows only the public keys.
    const pubSite = await call(site.GET);
    expect(pubSite.body).toEqual({ siteNotice: notice, defaultLocale: 'fr' });
    expect(pubSite.headers.get('cache-control')).toMatch(/^public, max-age=0, s-maxage=30/);

    // Removing the notice stores JSON null.
    const cleared = await call(settings.PATCH, { method: 'PATCH', body: { siteNotice: null } });
    expect(cleared.body.siteNotice).toBeNull();
    expect((await call(site.GET)).body.siteNotice).toBeNull();
  });
});

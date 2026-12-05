/**
 * Admin users end to end on Neon + Upstash, through the real route handlers and real Better
 * Auth (sign-in, 2FA, sessions):
 * - invite → accept → signed in → forced 2FA → set up → allowed;
 * - expired, used and replaced tokens refused; pending invitation withdrawn;
 * - roles: not your own; deactivation signs the admin out at once; reactivation;
 * - the last active super admin can't be deactivated or lose the role (run inside a
 *   transaction that is rolled back, so the dev branch's real admins are never touched);
 * - password reset: always 200, link works once, signs out everywhere.
 * Emails are captured, never sent. The acting super admin's session is faked only for requests
 * marked `x-test-actor`; everyone else signs in for real. Skipped without DATABASE_URL + Redis.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import type { AdminRole } from '@/generated/prisma/enums';
import type { EmailMessage } from '@/lib/email';
import { totpFromUri } from '@/lib/testing/totp';

const actor = vi.hoisted(() => ({ adminId: '', roles: ['super_admin'] as AdminRole[] }));
const outbox = vi.hoisted(() => [] as EmailMessage[]);
const background = vi.hoisted(() => [] as Promise<unknown>[]);
const dbOverride = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('@/lib/auth/guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/guard')>();
  const { testGuardDeps } = await import('@/lib/testing/guard');
  return {
    ...actual,
    requireAdmin: (req: Request, opts?: Parameters<typeof actual.requireAdmin>[1]) =>
      req.headers.get('x-test-actor')
        ? actual.requireAdmin(req, opts, testGuardDeps(actor))
        : actual.requireAdmin(req, opts),
  };
});
vi.mock('@/lib/email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/email')>();
  return { ...actual, getMailer: () => ({ send: async (m: EmailMessage) => void outbox.push(m) }) };
});
vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>();
  return { ...actual, after: (task: () => Promise<unknown>) => void background.push(task()) };
});
vi.mock('@/lib/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db')>();
  return {
    ...actual,
    getDb: () => (dbOverride.current as ReturnType<typeof actual.getDb>) ?? actual.getDb(),
  };
});

const enabled = Boolean(
  process.env.DATABASE_URL?.trim() && process.env.UPSTASH_REDIS_REST_URL?.trim(),
);
const BASE = 'http://localhost:3000';
const suffix = randomUUID().slice(0, 8);
const PASSWORD = 'correct-horse-battery-staple';
const NEW_PASSWORD = 'another-long-passphrase-42';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Handler = (
  req: Request,
  ctx: { params: Promise<Record<string, string>> },
) => Promise<Response>;

/** Cookie jar per browser. `asActor` = the faked super admin. */
class Browser {
  cookies = new Map<string, string>();
  constructor(private asActor = false) {}

  absorb(res: Response) {
    for (const raw of res.headers.getSetCookie()) {
      const [pair, ...attrs] = raw.split(';');
      const [name, ...rest] = pair!.split('=');
      const value = rest.join('=');
      if (attrs.some((a) => /max-age=0/i.test(a.trim())) || value === '')
        this.cookies.delete(name!.trim());
      else this.cookies.set(name!.trim(), value);
    }
  }

  async call(
    handler: unknown,
    opts: { method?: string; body?: unknown; params?: Record<string, string>; path?: string } = {},
  ) {
    const headers = new Headers({ origin: BASE, 'content-type': 'application/json' });
    if (this.asActor) headers.set('x-test-actor', '1');
    if (this.cookies.size)
      headers.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    const req = new Request(`${BASE}${opts.path ?? '/api/v1/x'}`, {
      method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const res = await (handler as Handler)(req, { params: Promise.resolve(opts.params ?? {}) });
    this.absorb(res);
    const text = await res.text();
    let body: Json = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { text };
    }
    return { status: res.status, body };
  }

  async auth(path: string, body: unknown) {
    const { POST } = await import('@/app/api/v1/admin/auth/[...all]/route');
    return this.call(POST, { path: `/api/v1/admin/auth${path}`, body });
  }
}

const tokenOf = (m: EmailMessage | undefined) =>
  /#token=([A-Za-z0-9_-]+)/.exec(m?.text ?? '')?.[1] ?? '';
const lastMailTo = (email: string) => outbox.filter((m) => m.to === email).at(-1);

describe.skipIf(!enabled)('admin users end to end (Neon + Upstash)', { timeout: 300_000 }, () => {
  let db: PrismaClient;
  const boss = new Browser(true);
  const emails: string[] = [];
  const email = (tag: string) => {
    const e = `test-users-${tag}-${suffix}@example.org`;
    emails.push(e);
    return e;
  };
  const routes = {} as {
    users: typeof import('@/app/api/v1/admin/users/route');
    invite: typeof import('@/app/api/v1/admin/users/invite/route');
    inviteOne: typeof import('@/app/api/v1/admin/users/invite/[id]/route');
    resend: typeof import('@/app/api/v1/admin/users/invite/[id]/resend/route');
    roles: typeof import('@/app/api/v1/admin/users/[id]/roles/route');
    deactivate: typeof import('@/app/api/v1/admin/users/[id]/deactivate/route');
    reactivate: typeof import('@/app/api/v1/admin/users/[id]/reactivate/route');
    accept: typeof import('@/app/api/v1/admin/auth/accept-invite/route');
    requestReset: typeof import('@/app/api/v1/admin/auth/request-password-reset/route');
    reset: typeof import('@/app/api/v1/admin/auth/reset-password/route');
    me: typeof import('@/app/api/v1/admin/me/route');
    campaigns: typeof import('@/app/api/v1/admin/campaigns/route');
  };

  async function invite(tag: string, roles: unknown[] = ['editor']) {
    const address = email(tag);
    const res = await boss.call(routes.invite.POST, {
      body: { email: address, name: `Test ${tag}`, roles },
    });
    expect(res.status).toBe(201);
    return { id: res.body.id as string, email: address, token: tokenOf(lastMailTo(address)) };
  }

  /** Invite, accept, set up 2FA: a fully working admin in its own browser. */
  async function workingAdmin(tag: string, roles: unknown[] = ['editor']) {
    const inv = await invite(tag, roles);
    const browser = new Browser();
    expect(
      (await browser.call(routes.accept.POST, { body: { token: inv.token, password: PASSWORD } }))
        .status,
    ).toBe(200);
    const enable = await browser.auth('/two-factor/enable', { password: PASSWORD });
    expect(enable.status).toBe(200);
    const uri = enable.body.totpURI as string;
    expect((await browser.auth('/two-factor/verify-totp', { code: totpFromUri(uri) })).status).toBe(
      200,
    );
    return { ...inv, browser, uri };
  }

  beforeAll(async () => {
    db = (await import('@/lib/db')).getDb();
    const boss = await db.admin.create({
      data: { email: email('boss'), name: 'Boss', roles: { create: { role: 'super_admin' } } },
    });
    actor.adminId = boss.id;
    routes.users = await import('@/app/api/v1/admin/users/route');
    routes.invite = await import('@/app/api/v1/admin/users/invite/route');
    routes.inviteOne = await import('@/app/api/v1/admin/users/invite/[id]/route');
    routes.resend = await import('@/app/api/v1/admin/users/invite/[id]/resend/route');
    routes.roles = await import('@/app/api/v1/admin/users/[id]/roles/route');
    routes.deactivate = await import('@/app/api/v1/admin/users/[id]/deactivate/route');
    routes.reactivate = await import('@/app/api/v1/admin/users/[id]/reactivate/route');
    routes.accept = await import('@/app/api/v1/admin/auth/accept-invite/route');
    routes.requestReset = await import('@/app/api/v1/admin/auth/request-password-reset/route');
    routes.reset = await import('@/app/api/v1/admin/auth/reset-password/route');
    routes.me = await import('@/app/api/v1/admin/me/route');
    routes.campaigns = await import('@/app/api/v1/admin/campaigns/route');
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    dbOverride.current = null;
    const admins = await db.admin.findMany({
      where: { email: { in: emails } },
      select: { id: true },
    });
    const ids = admins.map((a) => a.id);
    await db.verification.deleteMany({ where: { value: { in: ids } } });
    await db.auditLog.deleteMany({
      where: { OR: [{ adminId: { in: ids } }, { entityId: { in: ids } }] },
    });
    await db.admin.deleteMany({ where: { id: { in: ids } } });
  }, 120_000);

  it('invite → accept → signed in but must set up 2FA → then allowed', async () => {
    const inv = await invite('new', ['editor']);
    const mail = lastMailTo(inv.email)!;
    expect(mail.subject).toContain('Jesus on the Rooftop');
    expect(mail.text).toContain(`${BASE}/admin/accept-invite#token=`);
    const stored = await db.verification.findMany({ where: { value: inv.id } });
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(inv.token); // only the hash is kept

    const list = await boss.call(routes.users.GET, { path: '/api/v1/admin/users?status=invited' });
    const row = list.body.items.find((u: Json) => u.id === inv.id);
    expect(row).toMatchObject({
      status: 'invited',
      roles: [{ role: 'editor', scopeType: 'global', scopeId: null }],
    });
    expect(row.invitation.expired).toBe(false);

    const browser = new Browser();
    const accepted = await browser.call(routes.accept.POST, {
      body: { token: inv.token, password: PASSWORD },
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ signedIn: true, twoFactorSetupRequired: true });

    expect((await browser.call(routes.me.GET)).body).toMatchObject({ twoFactorEnabled: false });
    const blocked = await browser.call(routes.campaigns.GET);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('TWO_FACTOR_SETUP_REQUIRED');

    const enable = await browser.auth('/two-factor/enable', { password: PASSWORD });
    expect(
      (await browser.auth('/two-factor/verify-totp', { code: totpFromUri(enable.body.totpURI) }))
        .status,
    ).toBe(200);
    expect((await browser.call(routes.campaigns.GET)).status).toBe(200);

    // The link worked once.
    const again = await new Browser().call(routes.accept.POST, {
      body: { token: inv.token, password: PASSWORD },
    });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('TOKEN_INVALID');
    expect(
      await db.auditLog.count({
        where: { entityId: inv.id, action: { in: ['admin.invite', 'auth.invite_accepted'] } },
      }),
    ).toBe(2);
  });

  it('expired and replaced links are refused; a pending invitation can be withdrawn', async () => {
    const inv = await invite('expired');
    await db.verification.updateMany({
      where: { value: inv.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const expired = await new Browser().call(routes.accept.POST, {
      body: { token: inv.token, password: PASSWORD },
    });
    expect(expired.body.error.code).toBe('TOKEN_EXPIRED');

    const resent = await boss.call(routes.resend.POST, { params: { id: inv.id }, body: {} });
    expect(resent.status).toBe(200);
    expect(resent.body.invitation.expired).toBe(false);
    const fresh = tokenOf(lastMailTo(inv.email));
    expect(fresh).not.toBe(inv.token);
    expect(
      (
        await new Browser().call(routes.accept.POST, {
          body: { token: inv.token, password: PASSWORD },
        })
      ).body.error.code,
    ).toBe('TOKEN_INVALID');

    const duplicate = await boss.call(routes.invite.POST, {
      body: { email: inv.email, name: 'x', roles: ['analyst'] },
    });
    expect(duplicate.body.error.code).toBe('INVITE_PENDING');

    expect(
      (await boss.call(routes.inviteOne.DELETE, { method: 'DELETE', params: { id: inv.id } }))
        .status,
    ).toBe(204);
    expect(await db.admin.findUnique({ where: { id: inv.id } })).toBeNull();
    expect(
      (await new Browser().call(routes.accept.POST, { body: { token: fresh, password: PASSWORD } }))
        .body.error.code,
    ).toBe('TOKEN_INVALID');
  });

  it('roles: replaced by a super admin, never your own; non-super-admins get 403', async () => {
    const a = await workingAdmin('roles', ['editor']);
    const changed = await boss.call(routes.roles.PATCH, {
      method: 'PATCH',
      params: { id: a.id },
      body: { roles: ['approver', 'approver'] },
    });
    expect(changed.status).toBe(200);
    expect(changed.body.roles).toEqual([{ role: 'approver', scopeType: 'global', scopeId: null }]);

    const own = await boss.call(routes.roles.PATCH, {
      method: 'PATCH',
      params: { id: actor.adminId },
      body: { roles: ['analyst'] },
    });
    expect(own.body.error.code).toBe('CANNOT_CHANGE_OWN_ROLES');
    const unknownScope = await boss.call(routes.roles.PATCH, {
      method: 'PATCH',
      params: { id: a.id },
      body: { roles: [{ role: 'editor', scopeType: 'campaign', scopeId: randomUUID() }] },
    });
    expect(unknownScope.status).toBe(400);

    expect((await a.browser.call(routes.users.GET)).status).toBe(403); // approver, not super admin
  });

  it('deactivation signs the admin out at once; reactivation lets them sign in again', async () => {
    const a = await workingAdmin('deact');
    expect((await a.browser.call(routes.me.GET)).status).toBe(200);
    expect(await db.adminSession.count({ where: { userId: a.id } })).toBeGreaterThan(0);

    const res = await boss.call(routes.deactivate.POST, { params: { id: a.id }, body: {} });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('deactivated');
    expect(await db.adminSession.count({ where: { userId: a.id } })).toBe(0);
    expect((await a.browser.call(routes.me.GET)).status).toBe(401);

    const signIn = await new Browser().auth('/sign-in/email', {
      email: a.email,
      password: PASSWORD,
    });
    expect(signIn.status).toBe(403); // ACCOUNT_INACTIVE
    expect(
      (await boss.call(routes.deactivate.POST, { params: { id: actor.adminId }, body: {} })).body
        .error.code,
    ).toBe('CANNOT_DEACTIVATE_SELF');

    expect(
      (await boss.call(routes.reactivate.POST, { params: { id: a.id }, body: {} })).body.status,
    ).toBe('active');
    const back = new Browser();
    const again = await back.auth('/sign-in/email', { email: a.email, password: PASSWORD });
    expect(again.body.twoFactorRedirect).toBe(true);
    expect((await back.auth('/two-factor/verify-totp', { code: totpFromUri(a.uri) })).status).toBe(
      200,
    );
    expect((await back.call(routes.me.GET)).status).toBe(200);
  });

  it('the last active super admin cannot be deactivated or lose the role', async () => {
    const other = await db.admin.create({
      data: {
        email: email('sa2'),
        name: 'Second super admin',
        roles: { create: { role: 'super_admin' } },
      },
    });
    const svc = await import('./service');
    const actorA = { id: actor.adminId, name: 'Boss', ip: null };
    const actorB = { id: other.id, name: 'Second', ip: null };
    const rollback = new Error('rollback');
    await expect(
      db.$transaction(
        async (tx) => {
          // In this transaction only: every other super admin is inactive.
          await tx.admin.updateMany({
            where: {
              id: { notIn: [actor.adminId, other.id] },
              status: 'active',
              roles: { some: { role: 'super_admin' } },
            },
            data: { status: 'deactivated' },
          });
          dbOverride.current = new Proxy(tx, {
            get: (t, p) =>
              p === '$transaction'
                ? (fn: (x: typeof tx) => unknown) => fn(t)
                : t[p as keyof typeof t],
          });
          // Two left: one may go…
          await svc.deactivateUser(actorA, other.id);
          // …but not the last one, in either way.
          await expect(svc.deactivateUser(actorB, actor.adminId)).rejects.toMatchObject({
            code: 'LAST_SUPER_ADMIN',
          });
          await expect(
            svc.setRoles(actorB, actor.adminId, {
              roles: [{ role: 'editor', scopeType: 'global', scopeId: null }],
            }),
          ).rejects.toMatchObject({
            code: 'LAST_SUPER_ADMIN',
          });
          // Adding roles while keeping super_admin is fine.
          await svc.setRoles(actorB, actor.adminId, {
            roles: [
              { role: 'super_admin', scopeType: 'global', scopeId: null },
              { role: 'editor', scopeType: 'global', scopeId: null },
            ],
          });
          throw rollback;
        },
        { maxWait: 30_000, timeout: 120_000 },
      ),
    ).rejects.toBe(rollback);
    dbOverride.current = null;
    expect((await db.admin.findUnique({ where: { id: other.id } }))!.status).toBe('active'); // rolled back
  });

  it('password reset: always 200, link works once, everyone signed out, 2FA still needed', async () => {
    const a = await workingAdmin('reset');
    const unknown = await new Browser().call(routes.requestReset.POST, {
      body: { email: `nobody-${suffix}@example.org` },
    });
    const known = await new Browser().call(routes.requestReset.POST, {
      body: { email: a.email.toUpperCase() },
    });
    expect(unknown.status).toBe(200);
    expect(known.body).toEqual(unknown.body);
    await Promise.all(background.splice(0));
    expect(outbox.some((m) => m.to === `nobody-${suffix}@example.org`)).toBe(false);
    const mail = lastMailTo(a.email)!;
    expect(mail.subject).toContain('Reset your');
    const token = tokenOf(mail);

    const short = await new Browser().call(routes.reset.POST, {
      body: { token, password: 'short' },
    });
    expect(short.status).toBe(400);
    const done = await new Browser().call(routes.reset.POST, {
      body: { token, password: NEW_PASSWORD },
    });
    expect(done.status).toBe(200);
    expect((await a.browser.call(routes.me.GET)).status).toBe(401); // signed out everywhere
    expect(
      (await new Browser().call(routes.reset.POST, { body: { token, password: NEW_PASSWORD } }))
        .body.error.code,
    ).toBe('TOKEN_INVALID');

    const old = await new Browser().auth('/sign-in/email', { email: a.email, password: PASSWORD });
    expect(old.status).toBe(401);
    const fresh = new Browser();
    expect(
      (await fresh.auth('/sign-in/email', { email: a.email, password: NEW_PASSWORD })).body
        .twoFactorRedirect,
    ).toBe(true);
    expect(
      await db.auditLog.count({ where: { entityId: a.id, action: 'auth.password_reset' } }),
    ).toBe(1);
  });
});

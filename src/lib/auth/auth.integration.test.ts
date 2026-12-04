/**
 * End-to-end admin sign-in against the real Neon dev branch and Upstash Redis, calling the
 * route handlers directly (no server needed).
 *
 * Runs only when DATABASE_URL and UPSTASH_REDIS_REST_URL are set (from .env.local); skipped in
 * CI. Creates admins with random emails and deletes them (and their audit entries) afterwards.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import { totpFromUri } from '@/lib/testing/totp';

const enabled = Boolean(
  process.env.DATABASE_URL?.trim() && process.env.UPSTASH_REDIS_REST_URL?.trim(),
);

const BASE = 'http://localhost:3000';
const AUTH = `${BASE}/api/v1/admin/auth`;
const PASSWORD = 'correct-horse-battery-staple';

/** Minimal cookie jar: keeps the latest value of each cookie the server sets. */
class Client {
  private cookies = new Map<string, string>();
  constructor(private ip: string) {}

  private absorb(res: Response) {
    for (const raw of res.headers.getSetCookie()) {
      const [pair, ...attrs] = raw.split(';');
      const [name, ...rest] = pair!.split('=');
      const value = rest.join('=');
      const expired = attrs.some((a) => /max-age=0/i.test(a.trim())) || value === '';
      if (expired) this.cookies.delete(name!.trim());
      else this.cookies.set(name!.trim(), value);
    }
  }

  headers(json = false): Headers {
    const h = new Headers({ origin: BASE, 'x-forwarded-for': this.ip });
    if (json) h.set('content-type', 'application/json');
    if (this.cookies.size) {
      h.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    }
    return h;
  }

  async auth(path: string, body?: unknown) {
    const { POST } = await import('@/app/api/v1/admin/auth/[...all]/route');
    const res = await POST(
      new Request(`${AUTH}${path}`, {
        method: 'POST',
        headers: this.headers(true),
        body: JSON.stringify(body ?? {}),
      }),
    );
    this.absorb(res);
    const text = await res.text();
    let parsed: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { text }; // e.g. disabled endpoints answer with plain "Not Found"
    }
    return { status: res.status, body: parsed };
  }

  async get(handler: (req: Request) => Promise<Response>, path: string) {
    const res = await handler(new Request(`${BASE}${path}`, { headers: this.headers() }));
    return { status: res.status, body: await res.json() };
  }
}

// Each sign-in makes several round trips to Neon and Upstash plus a deliberately slow
// password hash, so these tests get generous time limits.
describe.skipIf(!enabled)('admin sign-in end to end (Neon + Upstash)', { timeout: 180_000 }, () => {
  let db: PrismaClient;
  const suffix = randomUUID().slice(0, 8);
  const emails: string[] = [];
  const ip = () => `198.51.100.${Math.floor(Math.random() * 250) + 1}`;

  async function createAdmin(role: 'super_admin' | 'editor') {
    const { hashPassword } = await import('better-auth/crypto');
    const email = `test-${role}-${emails.length}-${suffix}@example.org`;
    emails.push(email);
    const admin = await db.admin.create({
      data: { email, name: `Test ${role}`, emailVerified: true },
    });
    await db.adminAccount.create({
      data: {
        userId: admin.id,
        accountId: admin.id,
        providerId: 'credential',
        password: await hashPassword(PASSWORD),
      },
    });
    await db.roleAssignment.create({ data: { adminId: admin.id, role } });
    return { email, id: admin.id };
  }

  /** Sign in and complete first-time 2FA setup; returns the client and the otpauth URI. */
  async function signInWithNewTwoFactor(email: string) {
    const client = new Client(ip());
    const signIn = await client.auth('/sign-in/email', { email, password: PASSWORD });
    expect(signIn.status).toBe(200);
    const enable = await client.auth('/two-factor/enable', { password: PASSWORD });
    expect(enable.status).toBe(200);
    const uri: string = enable.body.totpURI;
    const verify = await client.auth('/two-factor/verify-totp', { code: totpFromUri(uri) });
    expect(verify.status).toBe(200);
    return { client, uri };
  }

  beforeAll(async () => {
    const { getDb } = await import('@/lib/db');
    db = getDb();
  });

  afterAll(async () => {
    if (!db) return;
    const admins = await db.admin.findMany({
      where: { email: { in: emails } },
      select: { id: true },
    });
    const ids = admins.map((a) => a.id);
    await db.auditLog.deleteMany({
      where: { OR: [{ adminId: { in: ids } }, { entityId: { in: ids } }] },
    });
    await db.admin.deleteMany({ where: { id: { in: ids } } });
    const { createLockout } = await import('./lockout');
    const { getRedis } = await import('@/lib/redis');
    const lockout = createLockout(getRedis());
    for (const e of emails) await lockout.unlock(e);
  });

  it('forces 2FA setup: /me works, other admin endpoints return 403 until then', async () => {
    const { email } = await createAdmin('super_admin');
    const client = new Client(ip());
    expect((await client.auth('/sign-in/email', { email, password: PASSWORD })).status).toBe(200);

    const me = await import('@/app/api/v1/admin/me/route');
    const auditLog = await import('@/app/api/v1/admin/audit-log/route');

    const meRes = await client.get(me.GET, '/api/v1/admin/me');
    expect(meRes.status).toBe(200);
    expect(meRes.body).toMatchObject({
      email,
      requiresTwoFactorSetup: true,
      twoFactorEnabled: false,
    });

    const blocked = await client.get(auditLog.GET, '/api/v1/admin/audit-log');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('TWO_FACTOR_SETUP_REQUIRED');

    // Set up the authenticator app → now allowed.
    const enable = await client.auth('/two-factor/enable', { password: PASSWORD });
    expect(enable.body.totpURI).toMatch(/^otpauth:\/\/totp\//);
    expect(enable.body.backupCodes.length).toBeGreaterThan(0);
    expect(
      (await client.auth('/two-factor/verify-totp', { code: totpFromUri(enable.body.totpURI) }))
        .status,
    ).toBe(200);

    const allowed = await client.get(auditLog.GET, '/api/v1/admin/audit-log?limit=5');
    expect(allowed.status).toBe(200);
    expect(allowed.body).toHaveProperty('items');
  });

  it('sign in with 2FA: password → twoFactorRedirect → correct code works, wrong code fails', async () => {
    const { email, id } = await createAdmin('editor');
    const { uri } = await signInWithNewTwoFactor(email);

    const client = new Client(ip());
    const first = await client.auth('/sign-in/email', { email, password: PASSWORD });
    expect(first.status).toBe(200);
    expect(first.body.twoFactorRedirect).toBe(true);

    const me = await import('@/app/api/v1/admin/me/route');
    // Not signed in yet: password alone is not enough.
    expect((await client.get(me.GET, '/api/v1/admin/me')).status).toBe(401);

    const correct = totpFromUri(uri);
    const wrong = correct === '000000' ? '111111' : '000000';
    expect(
      (await client.auth('/two-factor/verify-totp', { code: wrong })).status,
    ).toBeGreaterThanOrEqual(400);
    expect(
      (await client.auth('/two-factor/verify-totp', { code: correct, trustDevice: true })).status,
    ).toBe(200);

    const meRes = await client.get(me.GET, '/api/v1/admin/me');
    expect(meRes.status).toBe(200);
    expect(meRes.body.roles).toEqual([{ role: 'editor', scopeType: 'global', scopeId: null }]);

    // The sign-in was audit-logged and lastLoginAt recorded.
    const entries = await db.auditLog.count({ where: { adminId: id, action: 'auth.sign_in' } });
    expect(entries).toBeGreaterThan(0);
    expect((await db.admin.findUniqueOrThrow({ where: { id } })).lastLoginAt).not.toBeNull();
  });

  it('an editor gets 403 on a super-admin endpoint', async () => {
    const { email } = await createAdmin('editor');
    const { client } = await signInWithNewTwoFactor(email);
    const auditLog = await import('@/app/api/v1/admin/audit-log/route');
    const res = await client.get(auditLog.GET, '/api/v1/admin/audit-log');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('locks the account after 5 wrong passwords, even for the right password', async () => {
    const { email, id } = await createAdmin('editor');
    for (let i = 0; i < 5; i++) {
      const res = await new Client(ip()).auth('/sign-in/email', {
        email,
        password: 'wrong-password-123',
      });
      expect(res.status).toBe(401);
    }
    const locked = await new Client(ip()).auth('/sign-in/email', { email, password: PASSWORD });
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe('ACCOUNT_LOCKED');
    expect(await db.auditLog.count({ where: { entityId: id, action: 'auth.locked' } })).toBe(1);
  });

  it('a deactivated admin cannot sign in', async () => {
    const { email, id } = await createAdmin('editor');
    await db.admin.update({ where: { id }, data: { status: 'deactivated' } });
    const res = await new Client(ip()).auth('/sign-in/email', { email, password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ACCOUNT_INACTIVE');
  });

  it('public sign-up is disabled', async () => {
    const res = await new Client(ip()).auth('/sign-up/email', {
      email: `test-signup-${suffix}@example.org`,
      password: PASSWORD,
      name: 'Intruder',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await db.admin.count({ where: { email: `test-signup-${suffix}@example.org` } })).toBe(0);
  });
});

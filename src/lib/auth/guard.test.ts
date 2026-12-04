import { describe, expect, it, vi } from 'vitest';
import type { AdminRole } from '@/generated/prisma/enums';
import { ok, withErrorHandling } from '@/lib/http';
import { requireAdmin, type GuardDeps, type RequireAdminOptions } from './guard';
import type { RoleGrant } from './permissions';

const NOW = new Date('2026-12-04T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600_000);

type FakeAdmin = Awaited<ReturnType<GuardDeps['loadAdmin']>>;

function fakeDeps(opts: {
  session?: { createdAt: Date } | null;
  admin?: Partial<NonNullable<FakeAdmin>> | null;
  roles?: AdminRole[];
}) {
  const roles: RoleGrant[] = (opts.roles ?? []).map((role) => ({
    role,
    scopeType: 'global',
    scopeId: null,
  }));
  const revokeSession = vi.fn(async () => {});
  const deps: GuardDeps = {
    getSession: async () =>
      opts.session === null
        ? null
        : { sessionId: 's1', userId: 'a1', createdAt: opts.session?.createdAt ?? hoursAgo(1) },
    loadAdmin: async () =>
      opts.admin === null
        ? null
        : {
            id: 'a1',
            email: 'admin@example.org',
            name: 'Admin',
            status: 'active',
            twoFactorEnabled: true,
            roles,
            ...opts.admin,
          },
    revokeSession,
    now: () => NOW,
  };
  return { deps, revokeSession };
}

/** A sample protected handler, as every admin route will be written. */
function protectedHandler(options: RequireAdminOptions, deps: GuardDeps) {
  return withErrorHandling(async (req: Request) => {
    const admin = await requireAdmin(req, options, deps);
    return ok({ adminId: admin.id });
  });
}

const call = (options: RequireAdminOptions, deps: GuardDeps) =>
  protectedHandler(options, deps)(new Request('http://localhost/api/v1/admin/sample'));

const ALL: AdminRole[] = ['analyst', 'editor', 'approver', 'super_admin'];

describe('requireAdmin: role checks against a sample protected handler', () => {
  // [required role] → roles that must pass
  const cases: [AdminRole, AdminRole[]][] = [
    ['analyst', ['analyst', 'editor', 'approver', 'super_admin']],
    ['editor', ['editor', 'approver', 'super_admin']],
    ['approver', ['approver', 'super_admin']],
    ['super_admin', ['super_admin']],
  ];

  for (const [required, allowed] of cases) {
    for (const role of ALL) {
      const pass = allowed.includes(role);
      it(`${role} ${pass ? 'is allowed' : 'gets 403'} on a ${required}+ endpoint`, async () => {
        const { deps } = fakeDeps({ roles: [role] });
        const res = await call({ roles: [required] }, deps);
        expect(res.status).toBe(pass ? 200 : 403);
        if (!pass) expect((await res.json()).error.code).toBe('FORBIDDEN');
      });
    }
  }

  it('checks named permissions too (audit.read is super admin only)', async () => {
    expect(
      (await call({ permission: 'audit.read' }, fakeDeps({ roles: ['approver'] }).deps)).status,
    ).toBe(403);
    expect(
      (await call({ permission: 'audit.read' }, fakeDeps({ roles: ['super_admin'] }).deps)).status,
    ).toBe(200);
  });

  it('an admin with no roles can only reach endpoints that need no role', async () => {
    const { deps } = fakeDeps({ roles: [] });
    expect((await call({}, deps)).status).toBe(200);
    expect((await call({ roles: ['analyst'] }, deps)).status).toBe(403);
  });
});

describe('requireAdmin: session and account checks', () => {
  it('401 when not signed in', async () => {
    const res = await call({}, fakeDeps({ session: null }).deps);
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe('UNAUTHORIZED');
  });

  it('401 SESSION_EXPIRED and revokes the session after 8 hours', async () => {
    const { deps, revokeSession } = fakeDeps({
      session: { createdAt: hoursAgo(8) },
      roles: ['editor'],
    });
    const res = await call({}, deps);
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe('SESSION_EXPIRED');
    expect(revokeSession).toHaveBeenCalledWith('s1');
  });

  it('allows a session just under 8 hours old', async () => {
    const { deps } = fakeDeps({ session: { createdAt: hoursAgo(7.99) } });
    expect((await call({}, deps)).status).toBe(200);
  });

  it.each(['deactivated', 'invited'] as const)(
    '401 ACCOUNT_INACTIVE for a %s admin',
    async (status) => {
      const { deps, revokeSession } = fakeDeps({ admin: { status }, roles: ['super_admin'] });
      const res = await call({}, deps);
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe('ACCOUNT_INACTIVE');
      expect(revokeSession).toHaveBeenCalled();
    },
  );

  it('403 TWO_FACTOR_SETUP_REQUIRED until 2FA is set up, even for a super admin', async () => {
    const { deps } = fakeDeps({ admin: { twoFactorEnabled: false }, roles: ['super_admin'] });
    const res = await call({ roles: ['analyst'] }, deps);
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe('TWO_FACTOR_SETUP_REQUIRED');
  });

  it('allowWithoutTwoFactor lets /me through before 2FA setup', async () => {
    const { deps } = fakeDeps({ admin: { twoFactorEnabled: false } });
    expect((await call({ allowWithoutTwoFactor: true }, deps)).status).toBe(200);
  });

  it('returns the client IP for audit entries', async () => {
    const { deps } = fakeDeps({ roles: ['editor'] });
    const req = new Request('http://localhost/x', {
      headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' },
    });
    const admin = await requireAdmin(req, {}, deps);
    expect(admin.ip).toBe('203.0.113.7');
  });
});

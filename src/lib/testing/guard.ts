import type { AdminRole } from '@/generated/prisma/enums';
import type { GuardDeps } from '@/lib/auth/guard';

/**
 * Test-only: stands in for the signed-in session so route handlers can be called directly.
 * Route tests mock '@/lib/auth/guard' to call the REAL requireAdmin (real role checks) with
 * these deps:
 *
 *   const actor = vi.hoisted(() => ({ adminId: '', roles: ['editor'] as AdminRole[] }));
 *   vi.mock('@/lib/auth/guard', async (importOriginal) => {
 *     const actual = await importOriginal<typeof import('@/lib/auth/guard')>();
 *     const { testGuardDeps } = await import('@/lib/testing/guard');
 *     return { ...actual, requireAdmin: (req: Request, opts?: Parameters<typeof actual.requireAdmin>[1]) =>
 *       actual.requireAdmin(req, opts, testGuardDeps(actor)) };
 *   });
 */
export type TestActor = { adminId: string; roles: AdminRole[] };

export function testGuardDeps(actor: TestActor): GuardDeps {
  return {
    getSession: async () =>
      actor.adminId
        ? { sessionId: 'test-session', userId: actor.adminId, createdAt: new Date() }
        : null,
    loadAdmin: async () => ({
      id: actor.adminId,
      email: 'test-actor@example.org',
      name: 'Test actor',
      status: 'active',
      twoFactorEnabled: true,
      roles: actor.roles.map((role) => ({ role, scopeType: 'global' as const, scopeId: null })),
    }),
    revokeSession: async () => {},
    now: () => new Date(),
  };
}

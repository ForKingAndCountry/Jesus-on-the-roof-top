import { requireAdmin } from '@/lib/auth/guard';
import { ok, withErrorHandling } from '@/lib/http';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/admin/me — the signed-in admin, their roles and scopes.
 * Works before 2FA is set up, so the admin UI can send the user to setup
 * (requiresTwoFactorSetup: true). Every other admin endpoint refuses until then.
 */
export const GET = withErrorHandling(async (req: Request) => {
  const admin = await requireAdmin(req, { allowWithoutTwoFactor: true });
  return ok(
    {
      id: admin.id,
      email: admin.email,
      name: admin.name,
      twoFactorEnabled: admin.twoFactorEnabled,
      requiresTwoFactorSetup: !admin.twoFactorEnabled,
      roles: admin.roles.map((r) => ({ role: r.role, scopeType: r.scopeType, scopeId: r.scopeId })),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
});

import { ok, withErrorHandling } from '@/lib/http';
import { requireUserManager } from '@/server/users/actor';
import { deactivateUser } from '@/server/users/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/v1/admin/users/{id}/deactivate (super_admin)
 * Signs the admin out everywhere at once. Not yourself; never the last active super admin.
 */
export const POST = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  return ok(await deactivateUser(await requireUserManager(req), id));
});

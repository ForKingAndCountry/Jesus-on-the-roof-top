import { ok, withErrorHandling } from '@/lib/http';
import { requireUserManager } from '@/server/users/actor';
import { reactivateUser } from '@/server/users/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/v1/admin/users/{id}/reactivate (super_admin)
 * Same password and authenticator as before.
 */
export const POST = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  return ok(await reactivateUser(await requireUserManager(req), id));
});

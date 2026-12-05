import { ok, readJson, withErrorHandling } from '@/lib/http';
import { requireUserManager } from '@/server/users/actor';
import { rolesBody } from '@/server/users/schemas';
import { setRoles } from '@/server/users/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * PATCH /api/v1/admin/users/{id}/roles { roles[] } (super_admin)
 * Replaces the admin's roles. Not your own; never removes the last active super admin.
 */
export const PATCH = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  const actor = await requireUserManager(req);
  return ok(await setRoles(actor, id, await readJson(req, rolesBody)));
});

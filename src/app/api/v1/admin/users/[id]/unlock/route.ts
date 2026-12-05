import { noContent, withErrorHandling } from '@/lib/http';
import { requireUserManager } from '@/server/users/actor';
import { unlockUser } from '@/server/users/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/v1/admin/users/{id}/unlock (super_admin): lift a sign-in lockout early. */
export const POST = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  await unlockUser(await requireUserManager(req), id);
  return noContent();
});

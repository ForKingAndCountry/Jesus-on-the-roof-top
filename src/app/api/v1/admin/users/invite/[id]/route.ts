import { noContent, withErrorHandling } from '@/lib/http';
import { requireUserManager } from '@/server/users/actor';
import { deleteInvite } from '@/server/users/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** DELETE /api/v1/admin/users/invite/{id} (super_admin): withdraw a pending invitation. */
export const DELETE = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  await deleteInvite(await requireUserManager(req), id);
  return noContent();
});

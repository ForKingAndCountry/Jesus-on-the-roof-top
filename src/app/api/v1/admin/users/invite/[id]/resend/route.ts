import { ok, withErrorHandling } from '@/lib/http';
import { requireUserManager } from '@/server/users/actor';
import { resendInvite } from '@/server/users/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/v1/admin/users/invite/{id}/resend (super_admin): new link, old one stops working. */
export const POST = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  return ok(await resendInvite(await requireUserManager(req), id));
});

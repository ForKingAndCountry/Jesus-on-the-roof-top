import { requireAdmin } from '@/lib/auth/guard';
import { ok, withErrorHandling } from '@/lib/http';
import { approveMobilisation } from '@/server/mobilisations/service';

export const dynamic = 'force-dynamic';

/** POST /api/v1/admin/mobilisations/{id}/approve: in review → scheduled. Approver+. Checks content, time and overlap. */
export const POST = withErrorHandling(
  async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
    const admin = await requireAdmin(req, { permission: 'mobilisation.approve' });
    return ok(await approveMobilisation((await ctx.params).id, admin));
  },
);

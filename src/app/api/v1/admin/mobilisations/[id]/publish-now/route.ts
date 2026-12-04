import { requireAdmin } from '@/lib/auth/guard';
import { ok, withErrorHandling } from '@/lib/http';
import { publishNow } from '@/server/scheduling/publish';

export const dynamic = 'force-dynamic';

/** POST /api/v1/admin/mobilisations/{id}/publish-now (approver+): scheduled → live now. */
export const POST = withErrorHandling(
  async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
    const admin = await requireAdmin(req, { permission: 'mobilisation.publish' });
    return ok(await publishNow((await ctx.params).id, admin));
  },
);

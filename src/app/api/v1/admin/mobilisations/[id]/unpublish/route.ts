import { requireAdmin } from '@/lib/auth/guard';
import { ok, readJson, withErrorHandling } from '@/lib/http';
import { unpublish } from '@/server/scheduling/publish';
import { unpublishBody } from '@/server/scheduling/schemas';

export const dynamic = 'force-dynamic';

/** POST /api/v1/admin/mobilisations/{id}/unpublish { reason } (approver+): off public at once. */
export const POST = withErrorHandling(
  async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
    const admin = await requireAdmin(req, { permission: 'mobilisation.publish' });
    const { reason } = await readJson(req, unpublishBody);
    return ok(await unpublish((await ctx.params).id, reason, admin));
  },
);

import { requireAdmin } from '@/lib/auth/guard';
import { created, withErrorHandling } from '@/lib/http';
import { duplicateMobilisation } from '@/server/mobilisations/service';

export const dynamic = 'force-dynamic';

/** POST /api/v1/admin/mobilisations/{id}/duplicate: a new draft copy (any status). Editor+. */
export const POST = withErrorHandling(
  async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
    const admin = await requireAdmin(req, { permission: 'mobilisation.write' });
    return created(await duplicateMobilisation((await ctx.params).id, admin));
  },
);

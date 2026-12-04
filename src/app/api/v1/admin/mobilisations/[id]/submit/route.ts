import { requireAdmin } from '@/lib/auth/guard';
import { ok, withErrorHandling } from '@/lib/http';
import { submitMobilisation } from '@/server/mobilisations/service';

export const dynamic = 'force-dynamic';

/** POST /api/v1/admin/mobilisations/{id}/submit: draft → in review (or scheduled when approval is off). Editor+. */
export const POST = withErrorHandling(
  async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
    const admin = await requireAdmin(req, { permission: 'mobilisation.submit' });
    return ok(await submitMobilisation((await ctx.params).id, admin));
  },
);

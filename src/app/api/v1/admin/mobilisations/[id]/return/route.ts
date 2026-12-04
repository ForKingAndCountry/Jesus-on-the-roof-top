import { requireAdmin } from '@/lib/auth/guard';
import { ok, readJson, withErrorHandling } from '@/lib/http';
import { returnBody } from '@/server/mobilisations/schemas';
import { returnMobilisation } from '@/server/mobilisations/service';

export const dynamic = 'force-dynamic';

/** POST /api/v1/admin/mobilisations/{id}/return { comment }: in review → draft. Approver+. */
export const POST = withErrorHandling(
  async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
    const admin = await requireAdmin(req, { permission: 'mobilisation.approve' });
    const { comment } = await readJson(req, returnBody);
    return ok(await returnMobilisation((await ctx.params).id, comment, admin));
  },
);

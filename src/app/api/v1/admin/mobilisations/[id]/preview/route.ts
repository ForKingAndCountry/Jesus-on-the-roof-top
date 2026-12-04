import { requireAdmin } from '@/lib/auth/guard';
import { ok, readQuery, withErrorHandling } from '@/lib/http';
import { previewQuery } from '@/server/mobilisations/schemas';
import { previewMobilisation } from '@/server/mobilisations/service';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/admin/mobilisations/{id}/preview?variantId= | ?locale=&region=
 * Exactly the public JSON this mobilisation will have once live.
 */
export const GET = withErrorHandling(
  async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
    await requireAdmin(req, { permission: 'admin.read' });
    return ok(await previewMobilisation((await ctx.params).id, readQuery(req, previewQuery)));
  },
);

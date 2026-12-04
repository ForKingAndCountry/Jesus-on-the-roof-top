import { requireAdmin } from '@/lib/auth/guard';
import { ok, readQuery, withErrorHandling } from '@/lib/http';
import { paginationQuery } from '@/lib/pagination';
import { listComments } from '@/server/mobilisations/service';

export const dynamic = 'force-dynamic';

/** GET /api/v1/admin/mobilisations/{id}/comments: review comments, newest first. */
export const GET = withErrorHandling(
  async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
    await requireAdmin(req, { permission: 'admin.read' });
    return ok(await listComments((await ctx.params).id, readQuery(req, paginationQuery)));
  },
);

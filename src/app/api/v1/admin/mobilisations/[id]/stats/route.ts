import { requireAdmin } from '@/lib/auth/guard';
import { ok, readQuery, withErrorHandling } from '@/lib/http';
import { statsQuery } from '@/server/stats/schemas';
import { getMobilisationStats } from '@/server/stats/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/v1/admin/mobilisations/{id}/stats?interval=5m&from=&to= (analyst+)
 * Near real time (includes events not yet flushed from Redis); cached 15 s. See docs/stats.md.
 */
export const GET = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  await requireAdmin(req, { permission: 'stats.read' });
  const res = ok(await getMobilisationStats(id, readQuery(req, statsQuery)));
  res.headers.set('Cache-Control', 'private, max-age=15');
  return res;
});

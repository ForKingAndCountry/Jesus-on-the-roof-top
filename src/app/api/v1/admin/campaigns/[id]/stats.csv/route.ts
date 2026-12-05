import { requireAdmin } from '@/lib/auth/guard';
import { notFound } from '@/lib/errors';
import { withErrorHandling } from '@/lib/http';
import { recordAudit } from '@/server/audit/service';
import { csvChunks, csvResponse, exportTarget } from '@/server/stats/csv';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/v1/admin/campaigns/{id}/stats.csv (analyst+)
 * Streams the raw events (no personal data, no device ids). Audit-logged.
 */
export const GET = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const { id } = await ctx.params;
  const admin = await requireAdmin(req, {
    permission: 'stats.read',
    scope: { type: 'campaign', id },
  });
  const target = await exportTarget('campaign', id, new Date());
  if (!target) throw notFound('Campaign');
  await recordAudit({
    adminId: admin.id,
    action: 'stats.export',
    entityType: 'campaign',
    entityId: id,
    after: { filename: target.filename },
    ip: admin.ip,
  });
  return csvResponse(csvChunks(target.ids), target.filename);
});

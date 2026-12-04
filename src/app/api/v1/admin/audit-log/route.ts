import { requireAdmin } from '@/lib/auth/guard';
import { ok, readQuery, withErrorHandling } from '@/lib/http';
import { auditLogQuery } from '@/server/audit/schemas';
import { listAuditLog } from '@/server/audit/service';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/admin/audit-log (super admin)
 * ?entityType=&entityId=&adminId=&action=&from=&to=&cursor=&limit=
 * Newest first → { items, nextCursor }.
 */
export const GET = withErrorHandling(async (req: Request) => {
  await requireAdmin(req, { permission: 'audit.read' });
  const query = readQuery(req, auditLogQuery);
  return ok(await listAuditLog(query), { headers: { 'Cache-Control': 'no-store' } });
});

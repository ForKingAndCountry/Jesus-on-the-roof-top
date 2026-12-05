import { requireAdmin } from '@/lib/auth/guard';
import { ok, withErrorHandling } from '@/lib/http';
import { mirrorNow } from '@/server/scheduling/service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/v1/admin/mobilisations/{id}/mirror (approver+): copy its images to R2 now, so
 * delivery can be switched to R2 during the moment (docs/runbook-moment.md). 503 without R2.
 */
export const POST = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const admin = await requireAdmin(req, { permission: 'mobilisation.publish' });
  return ok(await mirrorNow((await ctx.params).id, admin));
});

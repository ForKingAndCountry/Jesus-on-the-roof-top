import { requireAdmin } from '@/lib/auth/guard';
import { ok, readJson, withErrorHandling } from '@/lib/http';
import { updateCampaignBody } from '@/server/campaigns/schemas';
import { getCampaign, updateCampaign } from '@/server/campaigns/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/v1/admin/campaigns/{id} (all admins) */
export const GET = withErrorHandling(async (req: Request, ctx: Ctx) => {
  await requireAdmin(req, { permission: 'admin.read' });
  return ok(await getCampaign((await ctx.params).id));
});

/** PATCH /api/v1/admin/campaigns/{id} (editor+). Any subset of fields; null clears. */
export const PATCH = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const admin = await requireAdmin(req, { permission: 'campaign.write' });
  const body = await readJson(req, updateCampaignBody);
  return ok(await updateCampaign((await ctx.params).id, body, admin));
});

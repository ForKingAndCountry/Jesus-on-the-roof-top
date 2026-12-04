import { requireAdmin } from '@/lib/auth/guard';
import { created, ok, readJson, readQuery, withErrorHandling } from '@/lib/http';
import { createCampaignBody, listCampaignsQuery } from '@/server/campaigns/schemas';
import { createCampaign, listCampaigns } from '@/server/campaigns/service';

export const dynamic = 'force-dynamic';

/** GET /api/v1/admin/campaigns?status=&search=&cursor=&limit= (all admins) */
export const GET = withErrorHandling(async (req: Request) => {
  await requireAdmin(req, { permission: 'admin.read' });
  return ok(await listCampaigns(readQuery(req, listCampaignsQuery)));
});

/** POST /api/v1/admin/campaigns (editor+) */
export const POST = withErrorHandling(async (req: Request) => {
  const admin = await requireAdmin(req, { permission: 'campaign.write' });
  const body = await readJson(req, createCampaignBody);
  return created(await createCampaign(body, admin));
});

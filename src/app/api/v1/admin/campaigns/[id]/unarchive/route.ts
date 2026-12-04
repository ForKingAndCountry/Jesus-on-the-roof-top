import { requireAdmin } from '@/lib/auth/guard';
import { ok, withErrorHandling } from '@/lib/http';
import { setCampaignArchived } from '@/server/campaigns/service';

export const dynamic = 'force-dynamic';

/** POST /api/v1/admin/campaigns/{id}/unarchive (approver+). Safe to repeat. */
export const POST = withErrorHandling(
  async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
    const admin = await requireAdmin(req, { permission: 'campaign.archive' });
    return ok(await setCampaignArchived((await ctx.params).id, false, admin));
  },
);

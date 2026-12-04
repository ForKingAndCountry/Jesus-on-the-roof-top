import { readQuery, withErrorHandling } from '@/lib/http';
import { paginationQuery } from '@/lib/pagination';
import { resolveAudience } from '@/server/public/audience';
import { respond } from '@/server/public/respond';
import { getPublicCampaign } from '@/server/public/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ slug: string }> };

/**
 * GET /api/v1/campaigns/{slug}?locale=&region=&cursor=&limit= (public)
 * The campaign and its live and past mobilisations (live first, newest first), paginated;
 * plus `next`, its soonest upcoming one. 404 until it has anything public. Old slug → 301.
 */
export const GET = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const { slug } = await ctx.params;
  const audience = resolveAudience(req);
  const page = readQuery(req, paginationQuery);
  return respond(
    await getPublicCampaign(slug, { ...audience, ...page }),
    audience,
    (s) => `/api/v1/campaigns/${encodeURIComponent(s)}`,
    req,
  );
});

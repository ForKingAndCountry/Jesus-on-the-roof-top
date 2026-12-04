import { withErrorHandling } from '@/lib/http';
import { resolveAudience } from '@/server/public/audience';
import { respond } from '@/server/public/respond';
import { getPublicMobilisation } from '@/server/public/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ slug: string }> };

/**
 * GET /api/v1/mobilisations/{slug}?locale=&region= (public)
 * Live or past only; 404 otherwise. An old slug answers 301 to the current one.
 */
export const GET = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const { slug } = await ctx.params;
  const audience = resolveAudience(req);
  return respond(
    await getPublicMobilisation(slug, audience),
    audience,
    (s) => `/api/v1/mobilisations/${encodeURIComponent(s)}`,
    req,
  );
});

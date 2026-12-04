import { withErrorHandling } from '@/lib/http';
import { resolveAudience } from '@/server/public/audience';
import { respond } from '@/server/public/respond';
import { getCurrent } from '@/server/public/service';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/current?locale=&region= (public)
 * What the share page shows now: { state: live | upcoming | past | none, serverTime,
 * mobilisation?, campaign?, next? }. Before go-live only { title, slug, goLiveAt }.
 */
export const GET = withErrorHandling(async (req: Request) => {
  const audience = resolveAudience(req);
  return respond(await getCurrent(audience), audience, () => '/api/v1/current', req);
});

import { ok, withErrorHandling } from '@/lib/http';
import { runGoLiveJob } from '@/server/scheduling/service';
import { goLiveJobBody } from '@/server/scheduling/schemas';
import { readSignedJson } from '@/server/scheduling/signed';

export const dynamic = 'force-dynamic';

/** POST /api/v1/internal/jobs/go-live (QStash only). Idempotent. */
export const POST = withErrorHandling(async (req: Request) => {
  return ok(await runGoLiveJob(await readSignedJson(req, goLiveJobBody)));
});

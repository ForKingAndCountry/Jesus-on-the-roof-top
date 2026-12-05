import { ok, withErrorHandling } from '@/lib/http';
import { runEndJob } from '@/server/scheduling/service';
import { endJobBody } from '@/server/scheduling/schemas';
import { readSignedJson } from '@/server/scheduling/signed';

export const dynamic = 'force-dynamic';

/** POST /api/v1/internal/jobs/end (QStash only). Idempotent. */
export const POST = withErrorHandling(async (req: Request) => {
  return ok(await runEndJob(await readSignedJson(req, endJobBody)));
});

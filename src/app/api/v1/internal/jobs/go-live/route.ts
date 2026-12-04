import { z } from 'zod';
import { ok, withErrorHandling } from '@/lib/http';
import { runGoLiveJob } from '@/server/scheduling/service';
import { readSignedJson } from '@/server/scheduling/signed';

export const dynamic = 'force-dynamic';

const body = z.object({ mobilisationId: z.string().min(1), expectedGoLiveAt: z.iso.datetime() });

/** POST /api/v1/internal/jobs/go-live (QStash only). Idempotent. */
export const POST = withErrorHandling(async (req: Request) => {
  return ok(await runGoLiveJob(await readSignedJson(req, body)));
});

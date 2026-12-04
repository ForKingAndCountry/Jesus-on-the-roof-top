import { z } from 'zod';
import { ok, withErrorHandling } from '@/lib/http';
import { runEndJob } from '@/server/scheduling/service';
import { readSignedJson } from '@/server/scheduling/signed';

export const dynamic = 'force-dynamic';

const body = z.object({ mobilisationId: z.string().min(1), expectedEndsAt: z.iso.datetime() });

/** POST /api/v1/internal/jobs/end (QStash only). Idempotent. */
export const POST = withErrorHandling(async (req: Request) => {
  return ok(await runEndJob(await readSignedJson(req, body)));
});

import { z } from 'zod';
import { ok, withErrorHandling } from '@/lib/http';
import { reconcile } from '@/server/scheduling/service';
import { readSignedJson } from '@/server/scheduling/signed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** POST /api/v1/internal/jobs/reconcile (QStash schedule, every 5 minutes). Safety net. */
export const POST = withErrorHandling(async (req: Request) => {
  await readSignedJson(req, z.unknown());
  return ok(await reconcile());
});

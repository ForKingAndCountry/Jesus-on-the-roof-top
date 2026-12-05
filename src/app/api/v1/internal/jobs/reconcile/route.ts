import { z } from 'zod';
import { ok, withErrorHandling } from '@/lib/http';
import { flushLeftovers } from '@/server/events/service';
import { reconcile } from '@/server/scheduling/service';
import { readSignedJson } from '@/server/scheduling/signed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/v1/internal/jobs/reconcile (QStash schedule, every 5 minutes). Safety net: fixes
 * statuses (Module 6) and flushes events left in the Redis queue when traffic stopped (Module 9).
 */
export const POST = withErrorHandling(async (req: Request) => {
  await readSignedJson(req, z.unknown());
  const result = await reconcile();
  return ok({ ...result, events: await flushLeftovers() });
});

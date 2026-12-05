import { getDb } from '@/lib/db';

/**
 * Share count shown in the Module 5 list and detail: share taps that started a share
 * (outcome started or fallback), from Postgres. Events still in the Redis queue (seconds old)
 * appear once flushed; the stats endpoint includes them.
 */
export async function shareCounts(ids: readonly string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await getDb().shareEvent.groupBy({
    by: ['mobilisationId'],
    where: { mobilisationId: { in: [...ids] }, outcome: { not: 'failed' } },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.mobilisationId, r._count._all]));
}

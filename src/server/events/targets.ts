import { unstable_cache } from 'next/cache';
import { getDb } from '@/lib/db';
import { mobilisationTag } from '@/server/scheduling/cache';
import type { EventTarget } from './ingest';

/**
 * slug → the ids an event row needs, plus what decides whether it's public. Cached (60 s,
 * tag "mobilisation:<slug>", purged by Module 6/7 on every relevant change), so a surge of
 * events costs no database reads. Dates are rehydrated after the cache's JSON round trip.
 */
async function loadTarget(slug: string) {
  const m = await getDb().mobilisation.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      campaignId: true,
      status: true,
      goLiveAt: true,
      endsAt: true,
      variants: { select: { id: true, locale: true, regionCode: true } },
    },
  });
  return m
    ? { ...m, goLiveAt: m.goLiveAt?.toISOString() ?? null, endsAt: m.endsAt?.toISOString() ?? null }
    : null;
}

export async function cachedTarget(slug: string): Promise<EventTarget | null> {
  const t = await unstable_cache(() => loadTarget(slug), ['events', 'target', slug], {
    tags: [mobilisationTag(slug)],
    revalidate: 60,
  })();
  return t
    ? {
        ...t,
        goLiveAt: t.goLiveAt ? new Date(t.goLiveAt) : null,
        endsAt: t.endsAt ? new Date(t.endsAt) : null,
      }
    : null;
}

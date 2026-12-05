import { revalidateTag } from 'next/cache';
import { getDb } from '@/lib/db';
import { CURRENT_TAG, campaignTag, mobilisationTag } from '@/server/scheduling/cache';
import { log } from '@/lib/log';

/**
 * A campaign's name, description, dates, default CTA or hashtags changed: those appear in
 * /current, the campaign page and every one of its public mobilisations. Never throws (the
 * edit is already saved; the 30 s data cache is the fallback).
 */
export async function revalidateCampaign(
  campaign: { id: string; slug: string; previousSlugs: readonly string[] },
  before: { slug: string; previousSlugs: readonly string[] } | null = null,
  revalidate: (tag: string) => void = (tag) => revalidateTag(tag, { expire: 0 }),
): Promise<string[]> {
  const tags = new Set<string>([CURRENT_TAG]);
  for (const slug of [campaign.slug, ...campaign.previousSlugs, ...(before ? [before.slug] : [])]) {
    tags.add(campaignTag(slug));
  }
  try {
    const mobilisations = await getDb().mobilisation.findMany({
      where: { campaignId: campaign.id, status: { in: ['scheduled', 'live', 'ended'] } },
      select: { slug: true, previousSlugs: true },
    });
    for (const m of mobilisations) {
      for (const slug of [m.slug, ...m.previousSlugs]) tags.add(mobilisationTag(slug));
    }
  } catch (error) {
    log.error('[cache] listing campaign mobilisations to purge failed', campaign.id, error);
  }
  for (const tag of tags) {
    try {
      revalidate(tag);
    } catch (error) {
      log.error(`[cache] revalidating "${tag}" failed`, error);
    }
  }
  return [...tags];
}

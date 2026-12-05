import { revalidateTag } from 'next/cache';
import { log } from '@/lib/log';

/**
 * Cache tags used by the public API (Module 7 tags its responses with these):
 *   "current"                  /api/v1/current
 *   "mobilisation:<slug>"      /api/v1/mobilisations/<slug>
 *   "campaign:<slug>"          /api/v1/campaigns/<slug>
 */
export const CURRENT_TAG = 'current';
export const mobilisationTag = (slug: string) => `mobilisation:${slug}`;
export const campaignTag = (slug: string) => `campaign:${slug}`;

export type TaggedMobilisation = {
  slug: string;
  previousSlugs: readonly string[];
  campaign: { slug: string; previousSlugs?: readonly string[] } | null;
};

export function tagsFor(m: TaggedMobilisation): string[] {
  return [
    CURRENT_TAG,
    ...[m.slug, ...m.previousSlugs].map(mobilisationTag),
    ...(m.campaign ? [m.campaign.slug, ...(m.campaign.previousSlugs ?? [])].map(campaignTag) : []),
  ];
}

/**
 * Drops the cached public responses for this mobilisation. `expire: 0` means stale content is
 * never served afterwards: the next request waits for fresh data. That is what makes go-live
 * appear and unpublish disappear immediately, rather than after the cache time.
 * Never throws: a failed purge must not undo a status change (the cache TTL is the fallback).
 */
export function revalidateMobilisation(
  m: TaggedMobilisation,
  revalidate: (tag: string) => void = (tag) => revalidateTag(tag, { expire: 0 }),
): string[] {
  const tags = tagsFor(m);
  for (const tag of tags) {
    try {
      revalidate(tag);
    } catch (error) {
      log.error(`[cache] revalidating "${tag}" failed`, error);
    }
  }
  return tags;
}

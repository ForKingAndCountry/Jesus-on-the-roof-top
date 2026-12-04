import { unstable_cache } from 'next/cache';
import { CURRENT_TAG, campaignTag, mobilisationTag } from '@/server/scheduling/cache';
import { loadPublicPlatforms, PLATFORMS_TAG } from '@/server/platforms/service';
import { getSettings } from '@/server/settings/service';
import { loadBySlug, loadCampaign, loadTimeline } from './repo';

/**
 * Next's data cache in front of the public reads. Module 6 (and edits) call
 * revalidateTag(tag, { expire: 0 }) for these tags, so a change is visible on the next request;
 * DATA_TTL is only the fallback if a purge is lost.
 *
 * The cache holds DATA, never a decision: whether something is live is computed on every
 * request from these rows and the real clock (isLive.ts), so go-live is exact to the second
 * even when the rows come from the cache.
 *
 * `unstable_cache` is used rather than 'use cache' because 'use cache' needs `cacheComponents`,
 * which removes the route `dynamic` setting every handler here relies on.
 */
export const DATA_TTL = 30;

/**
 * All settings (public and the ones the serializer needs: caption footer, share window).
 * PATCH /admin/settings revalidates "site" (Module 8).
 */
export const SITE_TAG = 'site';
export const cachedSettings = () =>
  unstable_cache(() => getSettings(), ['public', 'settings'], {
    tags: [SITE_TAG],
    revalidate: 60, // a site notice can be urgent; the purge normally makes this moot
  })();

export const cachedTimeline = () =>
  unstable_cache(loadTimeline, ['public', 'timeline'], {
    tags: [CURRENT_TAG],
    revalidate: DATA_TTL,
  })();

export const cachedMobilisation = (slug: string) =>
  unstable_cache(() => loadBySlug(slug), ['public', 'mobilisation', slug], {
    tags: [mobilisationTag(slug)],
    revalidate: DATA_TTL,
  })();

export const cachedCampaign = (slug: string) =>
  unstable_cache(() => loadCampaign(slug), ['public', 'campaign', slug], {
    tags: [campaignTag(slug)],
    revalidate: DATA_TTL,
  })();

/** Share buttons. Purged on every admin change (Module 8); 300 s is only the fallback. */
export const cachedPlatforms = () =>
  unstable_cache(loadPublicPlatforms, ['public', 'platforms'], {
    tags: [PLATFORMS_TAG],
    revalidate: 300,
  })();

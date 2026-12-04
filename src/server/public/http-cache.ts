/**
 * Cache-Control for public responses (shared caches: Vercel's CDN, Cloudflare later).
 *
 * The 60-second unpublish promise (Module 6) must hold even if a purge is lost, so a response
 * may be served for at most CDN_MAX_AGE + CDN_STALE = 60 s after it was produced.
 * The Module 7 prompt suggested stale-while-revalidate=300 and 300 s on slug endpoints; that
 * would break the promise whenever a purge fails, so it is capped here (decision D57).
 *
 * A response must also never outlive the next go-live or end time it depends on: an "upcoming"
 * answer cached at 17:59:50 must not be served at 18:00:05. So both numbers shrink to fit the
 * time left before `nextChange`, and nothing is cached in the last second.
 */
export const CDN_MAX_AGE = 30;
export const CDN_STALE = 30;

export const NO_STORE = 'private, no-store';

export function publicCacheControl(now: Date, nextChange: Date | null = null): string {
  const left = nextChange ? Math.floor((nextChange.getTime() - now.getTime()) / 1000) : Infinity;
  if (left < 1) return NO_STORE;
  const maxAge = Math.min(CDN_MAX_AGE, left);
  const stale = Math.min(CDN_STALE, left - maxAge);
  return stale > 0
    ? `public, max-age=0, s-maxage=${maxAge}, stale-while-revalidate=${stale}`
    : `public, max-age=0, s-maxage=${maxAge}`;
}

/**
 * Share buttons (GET /platforms): not time-critical, so cached longer, but a button switched
 * off is gone from every cache within 300 s even if the purge is lost (240 + 60).
 */
export const PLATFORMS_CACHE_CONTROL = 'public, max-age=0, s-maxage=240, stale-while-revalidate=60';

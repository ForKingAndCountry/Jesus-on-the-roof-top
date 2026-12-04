import { ok, withErrorHandling } from '@/lib/http';
import { cachedSettings } from '@/server/public/cached';
import { publicCacheControl } from '@/server/public/http-cache';
import { toPublicSite } from '@/server/settings/service';

export const dynamic = 'force-dynamic';

/** GET /api/v1/site (public): { siteNotice: { text, level } | null, defaultLocale } only. */
export const GET = withErrorHandling(async () => {
  const res = ok(toPublicSite(await cachedSettings()));
  res.headers.set('Cache-Control', publicCacheControl(new Date()));
  return res;
});

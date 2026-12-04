import { ok, withErrorHandling } from '@/lib/http';
import { cachedPlatforms } from '@/server/public/cached';
import { PLATFORMS_CACHE_CONTROL } from '@/server/public/http-cache';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/platforms (public)
 * Enabled share buttons in order: { platforms: [{ key, label, hintKey, methods: [{ id, config }] }] }
 */
export const GET = withErrorHandling(async () => {
  const res = ok({ platforms: await cachedPlatforms() });
  res.headers.set('Cache-Control', PLATFORMS_CACHE_CONTROL);
  return res;
});

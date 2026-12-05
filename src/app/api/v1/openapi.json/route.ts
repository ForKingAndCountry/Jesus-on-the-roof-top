import { getEnv } from '@/lib/env';
import { ok, withErrorHandling } from '@/lib/http';
import { appVersion } from '@/lib/version';
import { buildOpenApi } from '@/server/openapi/spec';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/openapi.json (public): the OpenAPI 3.1 document, generated from the Zod schemas.
 * Knowing the API's shape grants nothing; every admin operation still needs a session and 2FA.
 */
export const GET = withErrorHandling(() =>
  ok(buildOpenApi({ serverUrl: getEnv().APP_BASE_URL, version: appVersion() }), {
    headers: { 'Cache-Control': 'public, max-age=300, s-maxage=3600' },
  }),
);

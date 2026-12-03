import { ok, withErrorHandling } from '@/lib/http';
import { appVersion } from '@/lib/version';

export const dynamic = 'force-dynamic';

/** GET /api/v1/health — liveness check for uptime monitors. Never cached. */
export const GET = withErrorHandling(() =>
  ok(
    { status: 'ok', time: new Date().toISOString(), version: appVersion() },
    { headers: { 'Cache-Control': 'no-store' } },
  ),
);

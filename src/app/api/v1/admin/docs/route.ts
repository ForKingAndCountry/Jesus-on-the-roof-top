import { requireAdmin } from '@/lib/auth/guard';
import { getEnv } from '@/lib/env';
import { withErrorHandling } from '@/lib/http';
import { appVersion } from '@/lib/version';
import { renderDocsPage } from '@/server/openapi/page';
import { buildOpenApi } from '@/server/openapi/spec';

export const dynamic = 'force-dynamic';

/** GET /api/v1/admin/docs (any admin): the API reference as a page. */
export const GET = withErrorHandling(async (req: Request) => {
  await requireAdmin(req, { permission: 'admin.read' });
  const html = renderDocsPage(
    buildOpenApi({ serverUrl: getEnv().APP_BASE_URL, version: appVersion() }),
  );
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      // Inline styles only; no scripts, images, frames or forms.
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    },
  });
});

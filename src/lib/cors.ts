/**
 * Cross-origin rules for /api/v1 (applied in src/proxy.ts, before any route runs).
 *
 * Admin (/api/v1/admin/*): only the admin app's origin (APP_BASE_URL) may call it from a
 * browser, with cookies. A state-changing request (POST, PATCH, PUT, DELETE) carrying any other
 * Origin is refused with 403 even before the route runs — a second guard against cross-site
 * request forgery on top of SameSite cookies and Better Auth's own origin check. Requests with
 * no Origin (curl, server to server) are not affected; they still need a session.
 *
 * Public (/api/v1/current, /events/*, …): any origin, no cookies (`*`). The data is public and
 * a single CORS answer keeps the CDN cache whole (no Vary: Origin).
 *
 * Internal (/api/v1/internal/*, QStash callbacks): no CORS at all.
 */
export type CorsDecision =
  | { kind: 'preflight'; status: number; headers: Record<string, string> }
  | { kind: 'reject'; status: number; code: string; message: string }
  | { kind: 'pass'; headers: Record<string, string> };

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
const METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
const ALLOWED_HEADERS = 'Content-Type, X-Request-Id';
const EXPOSED_HEADERS = 'X-Request-Id, X-Server-Time, Retry-After, Content-Disposition';

export function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function corsDecision(
  req: { method: string; pathname: string; origin: string | null },
  opts: { adminOrigin: string | null },
): CorsDecision {
  const { method, pathname, origin } = req;
  const preflight = method === 'OPTIONS';

  if (pathname.startsWith('/api/v1/internal/')) {
    return preflight
      ? { kind: 'preflight', status: 403, headers: {} }
      : { kind: 'pass', headers: {} };
  }

  if (pathname.startsWith('/api/v1/admin/') || pathname === '/api/v1/admin') {
    const allowed = origin !== null && origin === opts.adminOrigin;
    const headers: Record<string, string> = allowed
      ? {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Expose-Headers': EXPOSED_HEADERS,
          Vary: 'Origin',
        }
      : { Vary: 'Origin' };
    if (preflight) {
      if (!allowed) return { kind: 'preflight', status: 403, headers };
      return {
        kind: 'preflight',
        status: 204,
        headers: {
          ...headers,
          'Access-Control-Allow-Methods': METHODS,
          'Access-Control-Allow-Headers': ALLOWED_HEADERS,
          'Access-Control-Max-Age': '600',
        },
      };
    }
    if (origin !== null && !allowed && !SAFE.has(method)) {
      return {
        kind: 'reject',
        status: 403,
        code: 'FORBIDDEN_ORIGIN',
        message: 'Requests from this origin are not allowed.',
      };
    }
    return { kind: 'pass', headers };
  }

  // Public API.
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': EXPOSED_HEADERS,
  };
  if (preflight) {
    return {
      kind: 'preflight',
      status: 204,
      headers: {
        ...headers,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': ALLOWED_HEADERS,
        'Access-Control-Max-Age': '86400',
      },
    };
  }
  return { kind: 'pass', headers };
}

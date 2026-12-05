import { NextResponse, type NextRequest } from 'next/server';
import { corsDecision, originOf } from '@/lib/cors';

/**
 * Runs before every /api/v1 request (Next 16 "proxy", formerly middleware):
 * - CORS and the admin origin check (src/lib/cors.ts);
 * - refuses bodies declared larger than 1 MB before any route reads them (routes enforce
 *   their own, smaller limits while reading: 256 KB JSON, 32 KB events, 16 KB jobs).
 * Security headers are set in next.config.ts. Authentication stays in each route
 * (requireAdmin); a test checks every admin route calls it.
 */
const MAX_DECLARED_BODY = 1024 * 1024;

const adminOrigin = originOf(process.env.APP_BASE_URL);

function jsonError(
  status: number,
  code: string,
  message: string,
  headers: Record<string, string> = {},
) {
  return NextResponse.json({ error: { code, message } }, { status, headers });
}

export function proxy(request: NextRequest) {
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_DECLARED_BODY) {
    return jsonError(413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.');
  }

  const decision = corsDecision(
    {
      method: request.method,
      pathname: request.nextUrl.pathname,
      origin: request.headers.get('origin'),
    },
    { adminOrigin },
  );
  if (decision.kind === 'preflight') {
    return new NextResponse(null, { status: decision.status, headers: decision.headers });
  }
  if (decision.kind === 'reject') {
    return jsonError(decision.status, decision.code, decision.message);
  }
  const res = NextResponse.next();
  for (const [k, v] of Object.entries(decision.headers)) res.headers.set(k, v);
  return res;
}

export const config = {
  matcher: '/api/v1/:path*',
};

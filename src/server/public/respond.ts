import { errorResponse, ok } from '@/lib/http';
import { NO_STORE } from './http-cache';
import type { Audience } from './audience';
import type { Result } from './service';

/**
 * Turns a service Result into the HTTP response, with its Cache-Control.
 * When locale/region came from request headers, the URL alone doesn't describe the answer,
 * so shared caches must not keep it (see audience.ts). The resolved values are echoed in
 * X-Resolved-Locale / X-Resolved-Region to help the frontend and debugging.
 */
export function respond<T>(
  result: Result<T>,
  audience: Audience,
  redirectPath: (slug: string) => string,
  req: Request,
): Response {
  const cacheControl = audience.fromHeaders ? NO_STORE : result.cacheControl;
  let res: Response;
  if (result.kind === 'ok') {
    res = ok(result.body);
  } else if (result.kind === 'redirect') {
    const url = new URL(req.url);
    url.pathname = redirectPath(result.slug);
    res = new Response(null, { status: 301, headers: { Location: url.toString() } });
  } else {
    res = errorResponse('NOT_FOUND', 'Not found.', 404);
  }
  res.headers.set('Cache-Control', cacheControl);
  if (audience.locale) res.headers.set('X-Resolved-Locale', audience.locale);
  if (audience.region) res.headers.set('X-Resolved-Region', audience.region);
  return res;
}

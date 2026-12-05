import { currentRequest, log } from './log';

/**
 * Error reporting to Sentry (only when SENTRY_DSN is set; otherwise errors are just logged).
 *
 * - Initialised from src/instrumentation.ts at server start.
 * - Called by withErrorHandling for unexpected errors (500s) and by background work (jobs,
 *   flushes) that would otherwise fail silently. Expected errors (validation, 404, 403…) are
 *   not sent.
 * - Privacy: no request bodies, cookies, query strings or IPs are sent (`dataCollection`, and
 *   beforeSend drops request data as a second guard); the request id links a Sentry issue to the JSON logs.
 * - On Vercel the SDK keeps the function alive until the event is sent (waitUntil).
 */
type SentryModule = typeof import('@sentry/nextjs');

let sentry: SentryModule | null = null;

export async function initMonitoring(env: {
  SENTRY_DSN?: string;
  VERCEL_ENV?: string;
  VERCEL_GIT_COMMIT_SHA?: string;
  NODE_ENV?: string;
}) {
  if (!env.SENTRY_DSN || sentry) return;
  const Sentry = await import('@sentry/nextjs');
  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.VERCEL_ENV ?? env.NODE_ENV ?? 'development',
    release: env.VERCEL_GIT_COMMIT_SHA,
    // Collect as little as possible: no request/response bodies, cookies, query strings or
    // user details; only a few harmless request headers.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: false,
      httpHeaders: {
        request: { allow: ['user-agent', 'content-type', 'x-request-id'] },
        response: false,
      },
    },
    // Errors only; no performance tracing (it costs quota and adds latency).
    tracesSampleRate: 0,
    beforeSend(event) {
      if (event.request) {
        delete event.request.data;
        delete event.request.cookies;
        if (event.request.headers) {
          for (const h of Object.keys(event.request.headers)) {
            if (/cookie|authorization|forwarded|real-ip|token|signature/i.test(h)) {
              delete event.request.headers[h];
            }
          }
        }
      }
      delete event.user;
      return event;
    },
  });
  sentry = Sentry;
}

export const monitoringEnabled = () => sentry !== null;

/** Log the error as JSON and, when configured, send it to Sentry. Never throws. */
export function reportError(
  error: unknown,
  context: { scope: string; extra?: Record<string, unknown> },
) {
  log.error(
    `[${context.scope}] ${error instanceof Error ? error.message : 'error'}`,
    error,
    context.extra,
  );
  if (!sentry) return;
  try {
    const req = currentRequest();
    sentry.captureException(error, {
      tags: { scope: context.scope, ...(req ? { requestId: req.requestId, path: req.path } : {}) },
      extra: context.extra,
    });
  } catch {
    // Monitoring must never break a request.
  }
}

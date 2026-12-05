# Security and operations hardening (Module 12)

What protects the API, where it lives in the code, and how to check it. Roles and permissions:
docs/permissions.md. Sign-in, 2FA, lockout: docs/admin-users.md.

## Layers, in request order

1. **`src/proxy.ts`** (Next 16 proxy, formerly middleware; runs for `/api/v1/*`):
   - refuses a declared `Content-Length` over **1 MB** with 413 before anything reads the body;
   - applies the CORS rules below and refuses admin writes from a foreign `Origin`.
2. **Route handler**, always wrapped in `withErrorHandling` (`src/lib/http.ts`):
   - gives the request an id (incoming `X-Request-Id` if it looks sane, else Vercel's
     `x-vercel-id`, else a new UUID); every response carries `X-Request-Id` and `X-Server-Time`;
   - turns `AppError`s into `{ error: { code, message, details? } }`; anything unexpected
     becomes a 500 `INTERNAL_ERROR` with no details, and is logged and sent to Sentry.
3. **Authentication and roles in the route**: `requireAdmin(req, { permission })` (session +
   2FA + active account + role) or `requireUserManager`. Internal job routes check the QStash
   signature (`readSignedJson`). Nothing relies on the proxy for authentication.
4. **Body limits while reading** (counted on the stream, so a missing or false
   `Content-Length` doesn't help): JSON bodies **256 KB** (`readJson`), events **32 KB**, QStash
   jobs **16 KB**. Over the limit → 413 `PAYLOAD_TOO_LARGE`.
5. **Validation**: every body and query goes through a Zod schema; unknown fields are refused
   where the schema is strict.

## CORS (`src/lib/cors.ts`)

| Path                     | Browser origins allowed      | Cookies | Notes                                                                                                                                    |
| ------------------------ | ---------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/v1/admin/*`        | only `APP_BASE_URL`'s origin | yes     | `POST/PUT/PATCH/DELETE` with any other `Origin` → 403 `FORBIDDEN_ORIGIN`. No `Origin` (curl, servers) passes, but still needs a session. |
| `/api/v1/internal/*`     | none                         | no      | QStash calls server to server; preflight → 403.                                                                                          |
| everything else (public) | `*`                          | no      | One answer for all origins keeps the CDN cache whole.                                                                                    |

This sits on top of SameSite session cookies and Better Auth's own origin check.

## Response headers (`next.config.ts`)

| Where                       | Header                                                                                                                                                                                                                              |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| everywhere                  | `Strict-Transport-Security: max-age=63072000; includeSubDomains`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()` |
| `/api/v1/*` (JSON)          | `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`                                                                                                                                                               |
| `/api/v1/admin/*`           | `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`                                                                                                                                                                             |
| `/api/v1/admin/docs` (HTML) | its own CSP: inline styles only, no scripts, no forms, no framing                                                                                                                                                                   |

HSTS is not sent with `preload`: add it only once every subdomain serves HTTPS, since removal
from browser preload lists takes months.

## Rate limits (Upstash, sliding windows)

| What                                                       | Limit                                                                            | Code                                              |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------- |
| Better Auth sign-in, TOTP and backup-code checks           | 10 per minute per IP (5 for enabling 2FA); 100/min for the rest of `/admin/auth` | `src/lib/auth/auth.ts`                            |
| Account lockout                                            | 5 wrong passwords lock sign-in for 15 minutes (a super admin can unlock early)   | docs/admin-users.md                               |
| Public auth helpers (accept invite, request/perform reset) | per IP per minute, and reset emails per address per hour                         | `src/server/users/rate-limit.ts`                  |
| Events                                                     | per IP (stored as a keyed hash, not the address)                                 | `src/server/events/rate-limit.ts`, docs/events.md |

If Redis is unreachable the limiters **allow** the request and log an error (fail open), so an
Upstash outage never locks admins out or stops sharing. Sign-in still needs the password and
TOTP.

## Logging and error reporting

- **Logs** (`src/lib/log.ts`): one JSON object per line: `time`, `level`, `scope`, `msg`,
  `requestId`, `method`, `path`, `data`, `error`. Vercel → Logs can filter on any of them.
  Logs never contain bodies, cookies, tokens, passwords or email addresses (who did what is in
  the audit log in the database). In development only, the console mailer prints emails.
- **Sentry** (`src/lib/monitoring.ts`, only when `SENTRY_DSN` is set): errors only, no tracing.
  `@sentry/nextjs` is initialised in `src/instrumentation.ts` without `withSentryConfig`
  (no build plugin, no source-map upload, no client SDK: this is an API). Data collection is
  turned down: no user, cookies, bodies or query strings; only `user-agent`, `content-type`
  and `x-request-id` request headers; `beforeSend` strips the rest again. Each event is tagged
  with `requestId` and `path`.
- **What is reported:** unexpected errors in routes (500s) and Next's `onRequestError`, plus
  background failures that would otherwise be silent: lost events in the flush, QStash job
  creation/cancellation, cache purge and R2 mirror failures at go-live, reconcile re-creates.
  Expected errors (4xx `AppError`s) are not reported.

To trace a user report: take `X-Request-Id` from the response (or the error), search it in
Vercel Logs and in Sentry (tag `requestId`).

## Tests that guard this

- `src/app/api/routes.test.ts` walks every route file: each admin handler must call
  `requireAdmin`/`requireUserManager` (except the 4 public auth routes, listed by name), each
  internal route must verify the QStash signature, every handler must be wrapped in
  `withErrorHandling` (or the events handler) and be `force-dynamic`. A new route that forgets
  any of this fails CI.
- `src/server/openapi/openapi.test.ts`: every route is documented once, with the status and
  permission the code really uses.
- `src/lib/cors.test.ts`, `src/lib/http.test.ts` (request id, 413, error shape),
  `src/lib/log.test.ts`.

## Checking a deployment by hand

```bash
B=https://<domain>/api/v1
curl -sI $B/health                                   # HSTS, nosniff, CSP, X-Request-Id
curl -s -X POST -H 'Origin: https://evil.example' -H 'Content-Type: application/json' \
  $B/admin/campaigns -d '{}'                         # 403 FORBIDDEN_ORIGIN
curl -s -X OPTIONS -H 'Origin: https://any.example' \
  -H 'Access-Control-Request-Method: GET' -i $B/current   # 204, Access-Control-Allow-Origin: *
curl -s $B/admin/me                                  # 401
curl -s $B/openapi.json | head -c 200                # the API description
```

The OpenAPI document is public (`/api/v1/openapi.json`); the readable page
(`/api/v1/admin/docs`) needs an admin session. Neither exposes data, only the shape of the API.

## Secrets

- Only in Vercel environment variables, GitHub Actions secrets and `.env.local` (gitignored).
- `src/lib/env.ts` validates them at start-up and prints which are **missing**, never values.
- A key that ever reached git must be rotated (docs/deploy.md step 0).

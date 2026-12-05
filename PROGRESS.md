# PROGRESS — Jesus on the Rooftop backend

Built one module per session from [docs/build-prompts.md](docs/build-prompts.md). Read this file
first in every session. Don't redo finished modules.

## Module checklist

- [x] **0 — Project setup** (2026-12-03)
- [x] **1 — Database schema (Prisma + Neon)** (2026-12-03)
- [x] **2 — Admin sign-in, roles, audit log** (2026-12-04) — first super admin still to be seeded by the owner
- [x] **3 — Campaigns** (2026-12-04)
- [x] **4 — Media upload (Cloudinary, optional R2)** (2026-12-04) — real upload to be checked once Cloudinary keys are set
- [x] **5 — Mobilisations, variants, approval** (2026-12-04)
- [x] **6 — Scheduling, publish, unpublish (QStash)** (2026-12-04) — reconcile schedule to be created after the first deploy
- [x] **7 — Public API** (2026-12-04) — share-page paths `/m/<slug>`, `/c/<slug>` assumed (D61)
- [x] **8 — Platforms and settings** (2026-12-04)
- [x] **9 — Event tracking and rate limiting** (2026-12-04)
- [x] **10 — Statistics and export** (2026-12-05)
- [x] **11 — Admin users and invitations** (2026-12-05) — Resend keys and admin page paths to confirm
- [x] **12 — Hardening, docs, deployment** (2026-12-05) — staging load test and the production
      acceptance run still to do (they need the deployment, docs/deploy.md)

## Module log

### Module 0 — Project setup (2026-12-03)

Built: Next.js App Router project (TypeScript strict, `src/`), ESLint (flat config) + Prettier,
Vitest, tsx; `src/lib/env.ts` (Zod-validated env, checked at server start via
`src/instrumentation.ts`), `src/lib/errors.ts` (AppError + helpers), `src/lib/http.ts`
(`ok/created/accepted/noContent`, `withErrorHandling`, `readJson`, `readQuery`),
`GET /api/v1/health`, `src/server/README.md`, GitHub Actions CI (lint, typecheck, test),
`.env.example`, JSON 404 catch-all for unknown `/api/v1/*` paths.

Verified: typecheck, lint, 26 tests, Prettier all pass; dev server returns health 200 with
`X-Server-Time`; blank `APP_BASE_URL` stops startup with a clear list of problems.

Note: this machine runs Node 25 (works, but Vitest warns). Install Node 22 or 24 LTS to match CI
and Vercel.

### Module 1 — Database schema (2026-12-03)

Built: `prisma/schema.prisma` with all 14 spec entities + 9 enums (adds `VisitState`,
`AdminStatus`), initial migration `prisma/migrations/20261203000000_init` (generated offline with
`prisma migrate diff`), `prisma.config.ts`, `src/lib/db.ts` (lazy Neon-adapter Prisma client
cached on `globalThis`), idempotent `prisma/seed.ts` + `prisma/seed-data.ts`, typed JSON shapes
(`src/server/media/renditions.ts`, `src/server/platforms/share-methods.ts` (now `methods.ts`, Module 8)), one-default-variant
service rules (`src/server/mobilisations/variant-rules.ts`), `docs/data-model.md` (Mermaid ERD).

Tests: unit tests for variant rules, renditions and seed data; `src/server/db.integration.test.ts`
checks the database rules (second default rejected, NULL-region duplicates rejected, slug
uniqueness, cascade) against Neon. It skips itself when `DATABASE_URL` is not set (CI).

Verified against Neon: `pnpm db:deploy` applied the init migration; `pnpm db:seed` run twice
(second run created 0 platforms / 0 settings, sample draft "already there"); all 49 tests pass
including the 8 database tests; health returns 200 with the database configured.
Vitest config renamed to `vitest.config.mts` (silences Vite's ESM-config warning).

Note (2026-12-04): Module 1 verification ran against the Neon **production** branch (the
connection strings in `.env.local` pointed there). `.env.local` now points at the **dev** branch
(production values kept as comments). Production holds the init migration and seed data only.

### Module 2 — Admin sign-in, roles, audit log (2026-12-04)

Built:

- `src/lib/auth/auth.ts`: Better Auth at `/api/v1/admin/auth/*` (Prisma adapter on `admins`,
  two-factor plugin), sign-up and unused endpoints disabled, hooks for lockout, trust-device
  blocking and the 8-hour limit; `databaseHooks` block inactive admins and audit-log sign-ins.
- `src/lib/auth/guard.ts`: `requireAdmin(req, { roles | permission, scope, allowWithoutTwoFactor })`.
- `src/lib/auth/permissions.ts`: role matrix constant (`PERMISSIONS`, `ROLE_INCLUDES`, `can`,
  `hasAnyRole`), mirrored in `docs/permissions.md`.
- `src/lib/auth/lockout.ts` (5 failures → 15 min, Redis), `rate-limit-storage.ts` (Redis-backed
  Better Auth rate limits), `session-policy.ts`; `src/lib/redis.ts`; `src/lib/pagination.ts`
  (cursor helper reused by every list); `src/lib/request.ts` (client IP).
- `src/server/audit/`: `recordAudit()` (optionally inside a transaction), `auditDiff()` (changed
  fields only, secrets redacted), `listAuditLog()`; `GET /api/v1/admin/audit-log`.
- `GET /api/v1/admin/me`; Better Auth tables (`admin_sessions`, `admin_accounts`,
  `verifications`, `admin_two_factors`) + `admins.two_factor_enabled` in migration
  `20261204000000_admin_auth`; seed creates the first super admin from `SEED_ADMIN_*`.

Tests: role matrix (every permission × role), guard vs a sample protected handler (every role,
8-hour expiry, inactive admin, 2FA required), lockout, rate-limit storage, audit diff/redaction,
pagination; `src/lib/auth/auth.integration.test.ts` runs the real flow against Neon + Upstash
(forced 2FA setup, sign-in with code, wrong code rejected, editor 403 on super-admin endpoint,
lockout after 5 failures + audit entry, deactivated admin blocked, sign-up disabled).

Verified: typecheck, lint, 154 unit tests, 6 auth + 8 database integration tests pass (dev
branch). Integration tests are slow from this machine (~3 min; every query crosses to US East).
`pnpm test:unit` skips them.

### Module 3 — Campaigns (2026-12-04)

Built:

- `GET/POST /api/v1/admin/campaigns` (list: `status`, `search`, cursor pagination; create),
  `GET/PATCH /api/v1/admin/campaigns/:id`, `POST .../:id/archive`, `POST .../:id/unarchive`.
  Read = any admin, create/edit = editor+, archive/unarchive = approver+. Every write audit-logged
  (`campaign.create`, `campaign.update`, `campaign.archive`, `campaign.unarchive`).
- `src/server/campaigns/`: `schemas.ts` (Zod bodies + cross-field rules), `slug.ts` (generate,
  `-2` suffixes, previous-slug list), `cta.ts` (`resolveCta`, `resolveHashtags` for Modules 5/7),
  `repo.ts`, `service.ts` (incl. `assertCampaignAcceptsMobilisations()` for Module 5).
- `src/lib/validation.ts`: shared field rules (optional text, https links, ISO date-times,
  hashtags) reused by variants in Module 5.
- `src/lib/testing/guard.ts`: fake session for endpoint tests (real role checks).

Tests: slug, CTA/hashtag resolution and validation unit tests;
`campaigns.integration.test.ts` drives the real route handlers against Neon (create + audit, slug
suffix and 409, error shape, analyst 403, slug change keeps redirect, merged PATCH rules, no-op
PATCH not audited, archive permissions/idempotency/unarchive, list filters + pagination, 404).

Verified: typecheck, lint, all unit tests (38 new), 9 campaign integration tests pass (dev branch).

### Module 4 — Media upload (2026-12-04)

Built (details and setup steps in `docs/media.md`):

- `POST /api/v1/admin/uploads` (editor+): signed parameters for a direct browser → Cloudinary
  upload, `public_id` = `rooftop/<env>/<random uuid>`, JPG/PNG/WebP only.
- `POST /api/v1/admin/uploads/complete` (editor+): checks format, width ≥ 1080 px, ≤ 10 MB;
  invalid → deleted from Cloudinary + `422 IMAGE_REJECTED` with every reason; valid → Asset with
  `display`, `display_small`, `share` (≤ 1.5 MB, quality steps down), `og`. Audit `asset.create`.
- `GET /api/v1/admin/assets/:id` (any admin, incl. `usedBy`), `DELETE` (editor+, `409
ASSET_IN_USE` while a non-draft mobilisation uses it; audit `asset.delete`).
- `src/server/media/`: `cloudinary.ts` and `r2.ts` (small clients behind interfaces),
  `renditions.ts` (sizes, JSON schema, `getDeliveryUrl`), `validate.ts`, `service.ts`
  (incl. `mirrorAssetToR2()` for Module 6), `repo.ts`, `schemas.ts`.
- `scripts/upload-image.ts` (`pnpm media:upload <file> jar.txt`): real end-to-end upload.
- **For Module 7:** public APIs must never reference an asset before its mobilisation is live.

Tests: checks and messages, sizes/URLs/R2 switch, signature (against Cloudinary's SHA-1 rule),
share quality step-down and rejection, warm-up failures tolerated; `media.integration.test.ts`
runs the real endpoints against Neon with fake Cloudinary/R2 (upload → complete → 4 sizes +
audit, idempotent complete, too small / wrong format / too large rejected and removed, 404 and
400 for unknown or foreign ids, analyst 403, delete rules, R2 mirror once + r2 delivery).

Not yet verified: a real upload to Cloudinary (no keys in `.env.local` yet).

### Module 5 — Mobilisations, variants, approval (2026-12-04)

Built (rules and examples in `docs/mobilisations.md`):

- `GET/POST /api/v1/admin/mobilisations` (filters `status` (comma list), `campaignId` (or
  `none`), `from`/`to` on goLiveAt, `search`; `shareCount` 0 until Module 10),
  `GET/PATCH/DELETE /:id`, `GET/POST /:id/variants`, `PATCH/DELETE /:id/variants/:variantId`,
  `PUT /:id/variants/:variantId/media`, `POST /:id/submit | /approve | /return | /duplicate`,
  `GET /:id/comments`, `GET /:id/preview`.
- `src/server/mobilisations/`: `lifecycle.ts` (the state machine, used by every endpoint),
  `overlap.ts`, `readiness.ts`, `core.ts` (shared edit flow, DTOs, checks), `service.ts`,
  `variants.ts`, `repo.ts`, `schemas.ts`.
- `src/server/public/serialize.ts` + `select-variant.ts`: the public JSON shape and variant
  choice, for the preview now and Module 7 later.
- `src/server/settings/service.ts` (read-only settings with safe defaults; the seed now uses its
  defaults), `src/server/scheduling/hooks.ts` (`onScheduled` / `onUnscheduled` no-ops for Module 6).

Tests: every status × action × role (144 cases), overlap (incl. open-ended), readiness, variant
selection, serializer (exact shape, upcoming hides content, no internal ids leak);
`mobilisations.integration.test.ts` runs the real endpoints against Neon.

Verified: typecheck, lint, 396 unit tests, 13 mobilisation integration tests pass (dev branch).
The scheduling lock uses `$executeRaw` (the Neon adapter can't decode Postgres `void`).

### Module 6 — Scheduling, publish, unpublish (2026-12-04)

Built (details, the 60-second guarantee and local testing in `docs/scheduling.md`):

- `src/lib/qstash.ts`: publish/cancel delayed messages, signature verification (real
  `Receiver`, `devMode: false`, URL from `APP_BASE_URL`).
- `src/server/scheduling/isLive.ts`: `visibleState()` / `isLive()` / `targetStatus()` — the one
  decision about live-ness (Module 7 must use it).
- `src/server/scheduling/service.ts`: `scheduleJobs` / `cancelJobs` (behind Module 5's hooks,
  now implemented), idempotent `runGoLiveJob` / `runEndJob`, `reconcile` (fixes statuses,
  re-creates missing go-live jobs), cache purge + image warm-up + R2 mirror on go-live.
- `POST /api/v1/internal/jobs/go-live | end | reconcile` (QStash-signed only, else 401).
- `POST /api/v1/admin/mobilisations/:id/publish-now` and `/unpublish { reason }` (approver+),
  added to the state machine.
- `src/server/scheduling/cache.ts`: tags `current`, `mobilisation:<slug>`, `campaign:<slug>`
  (incl. old slugs), purged with `revalidateTag(tag, { expire: 0 })`.
- `scripts/setup-qstash.ts` (`pnpm qstash:setup`): the 5-minute reconcile schedule.

Tests: live-ness with a fake clock, cache tags, real signature verification (genuine, wrong key,
changed body, other endpoint, expired); `scheduling.integration.test.ts` against Neon with a fake
queue and clock: on time, twice, late, stale after reschedule, never arrives (reconcile),
missing jobs re-created, reschedule cancels old jobs, publish now, unpublish while live, 401
for unsigned calls.

Verified: typecheck, lint, all unit tests, 9 scheduling + 13 mobilisation integration tests pass
(dev branch). One earlier run failed mid-way on a dropped Neon WebSocket connection from this
machine; the re-run passed unchanged.

### Module 7 — Public API (2026-12-04)

Built (details, caching rules and measurements in `docs/public-api.md`):

- `GET /api/v1/current`, `GET /api/v1/mobilisations/{slug}`, `GET /api/v1/campaigns/{slug}`
  (no sign-in). Locale from `?locale=` or `Accept-Language`, region from `?region=` or
  `x-vercel-ip-country`.
- `src/server/public/pick.ts`: which mobilisation `/current` shows (live › upcoming › past ›
  none; best variant match, latest go-live, priority), the open-end rule per target, and the next
  time the answer changes. Uses `visibleState()` from Module 6 and the Module 5 serializer.
- `src/server/public/repo.ts` (whitelist `select`, no ids loaded) + `cached.ts` (Next data cache,
  30 s, tagged) + `http-cache.ts` (`Cache-Control` capped at 30 + 30 s and at the next go-live/end).
- `src/server/public/meta.ts`: `getShareMeta(slug)` for Open Graph / Twitter tags.
- Cache purges added to Module 5 edits (`onPublicChange` hook, approval via `onScheduled`) and
  Module 3 campaign updates (`src/server/public/purge.ts`).
- `PUBLIC_SITE_URL` (optional env), `scripts/measure-public.ts` (`pnpm public:timing`).

Tests: variant scoring and selection order, upcoming has no media/caption/CTA, past fallback,
none, open-ended replacement, hidden statuses, cache headers (60 s ceiling, next transition),
Accept-Language parsing, 404s for draft/review/scheduled/unpublished/unknown, old-slug
redirects, campaign pagination, share meta; a "poisoned rows" test proving ids, admin ids,
comments, job ids and asset keys never reach the JSON. `public.integration.test.ts` against Neon
through the real route handlers (data cache passed through).

Verified: typecheck, lint, 530 unit tests, `pnpm build`; integration on the dev branch: 11 public +
9 campaign + 13 mobilisation + 9 scheduling, all pass. Timing (local production build, from
the data cache): p95 40–46 ms on all three endpoints.

### Module 8 — Platforms and settings (2026-12-04)

Built (details in `docs/platforms-settings.md`):

- `src/server/platforms/methods.ts`: the share method registry (`native-file`, `web-intent`,
  `download-open`) with strict per-method config schemas; replaces Module 1's loose
  `share-methods.ts`.
- `GET/POST /api/v1/admin/platforms`, `PATCH /api/v1/admin/platforms/{key}` (super admin,
  audit-logged, positions kept 1..n), public `GET /api/v1/platforms` (enabled, in order).
- `src/server/settings/schemas.ts`: typed schema for every setting; `GET/PATCH
/api/v1/admin/settings` (super admin, one audit entry per change with only the changed keys);
  public `GET /api/v1/site` (`siteNotice`, `defaultLocale` only).
- Cache: tags `platforms` and `site` purged on every change (`revalidateTag`, `expire: 0`).

Tests: registry (every rule, field paths, seeded platforms valid, stale stored methods skipped),
settings schema and purge rules; `platforms.integration.test.ts` against Neon through the real
routes: roles (403 for non-super-admins), create (off by default, placement, 409 duplicate,
audit), field-level 400s for bad method config, disabling TikTok removes it from `/platforms`,
reorder shifts others, no-op resend writes nothing, settings validation/save/audit/purge, `/site`
whitelist, notice cleared to null. Real platforms and settings are snapshotted and restored.

Verified: typecheck, lint, 556 unit tests, `pnpm build`, 7 integration tests on the dev branch
(the dev branch's platforms and settings were checked afterwards: unchanged).

### Module 9 — Event tracking and rate limiting (2026-12-04)

Built (details, command budget and load test in `docs/events.md`):

- `POST /api/v1/events/visit` and `/events/share` (shares + `download` / `copy_caption` /
  `cta_click` via `type`): single or batch ≤ 20, JSON or `text/plain` (sendBeacon), 202 at once,
  work in `after()`.
- `src/server/events/`: `schemas.ts` (per-event validation), `user-agent.ts` (device, OS,
  in-app), `ingest.ts` (drop rules, server facts, Redis ops), `store.ts` (one Upstash pipeline),
  `flush.ts` (LPOP 1,000 → `createMany skipDuplicates`, exactly once), `targets.ts` (cached
  slug → ids), `rate-limit.ts` (`@upstash/ratelimit`, 60/min per hashed IP, fails open),
  `service.ts`, `handler.ts`.
- Reconcile job (Module 6) now also flushes leftover events.
- New table `action_events` + enum `ActionType` (migration `20261204120000_action_events`).
- `src/lib/uuid.ts` (UUIDv7 ids assigned at ingestion), `LOAD_TEST_TOKEN` env (optional),
  `scripts/load/events.js` (k6, 200 events/s for 2 min).

Tests: validation and batches (partial batches, limits, sendBeacon), drop rules, server facts,
variant resolution, referrer domain, counter grouping and command counts, flush exactly once
(overlapping flushes, failed insert put back, insert that committed but errored, time budget,
malformed entries), Redis-down and DB-down paths (fail open), 429 without logging, limiter
fails open, load-test bypass refused in production, User-Agent cases. `events.integration.test.ts`
on real Upstash: one pipeline + lock, overlapping flushes with real LPOP (2,500 events, no
duplicates), real sliding window (61st refused). Its Neon part checks rows are stored once.

Verified: typecheck, lint, unit tests, `pnpm build`; `events.integration.test.ts` 4/4 (3 on
Upstash, 1 on Neon). On 2026-12-05 the old dev branch (`ep-long-lake…`) rejected its password;
the owner created a new dev branch (`ep-round-shape…`): migrations `admin_auth` and
`action_events` applied there with `pnpm db:deploy`, seed re-run (super admin must set up 2FA
again).

### Module 10 — Statistics and export (2026-12-05)

Built (definitions, method, measurements in `docs/stats.md`):

- `GET /api/v1/admin/mobilisations/{id}/stats` and `/admin/campaigns/{id}/stats`
  (`?interval=1m|5m|15m|1h|1d&from=&to=`, analyst+, campaign scope checked): totals, byPlatform,
  byCountry, timeseries; the campaign adds `perMobilisation`. Cached 15 s.
- `GET …/stats.csv` for both: streamed CSV of the raw events, no device ids, formula-safe,
  audit-logged (`stats.export`).
- `src/server/stats/`: `query.ts` (one SQL statement, queued Redis events merged in),
  `service.ts`, `schemas.ts`, `csv.ts`, `share-counts.ts`, `fake-events.ts` (seeded generator).
- Module 5 list and detail now show the real share count (successful shares).
- `EventStore.peek` (LRANGE, read-only) for the queue; `scripts/seed-events.ts`
  (`pnpm stats:seed`, dry run by default, `--clear`, refuses production).

Tests: `stats.test.ts` (parameters, ratios, queue reader incl. Redis down / not configured,
CSV escaping and formula guard, generator). `stats.integration.test.ts` on Neon: hand-made
fixture with every metric worked out by hand (queued events, a queued event already flushed,
window, campaign, Redis down, share counts); 9,981 generated events + 500 queued compared with an
independent JS calculation; routes (401, 404, 400 too many points, CSV content, audit entry).
Upstash `peek` added to `events.integration.test.ts`.

Verified: typecheck, lint, unit tests, `pnpm build`; `stats.integration.test.ts` 10/10 and the
events `peek` test on the dev branch. Timing on 9,981 events + 500 queued: **37 ms** Postgres
execution (EXPLAIN ANALYZE), 315 ms median wall time from this machine. `pnpm stats:seed`
checked on the dev branch (50 phones added, then cleared).

### Module 11 — Admin users and invitations (2026-12-05)

Built (rules, links, email in `docs/admin-users.md`):

- `/api/v1/admin/users` (list), `users/invite`, `users/invite/{id}` (DELETE),
  `users/invite/{id}/resend`, `users/{id}/roles` (PATCH), `users/{id}/deactivate`,
  `/reactivate`, `/unlock` — super admin only, all audit-logged.
- Public, rate-limited: `/admin/auth/accept-invite` (sets the password, signs in, 2FA then
  required), `/admin/auth/request-password-reset` (always 200, work done after the response),
  `/admin/auth/reset-password` (signs out everywhere). Static routes beside Better Auth's
  catch-all.
- `src/server/users/`: `schemas.ts`, `rules.ts` (self, last super admin), `tokens.ts` (hashed
  single-use links in `verifications`), `emails.ts` (HTML + text), `rate-limit.ts`,
  `service.ts`, `actor.ts`. `src/lib/email.ts`: Resend over `fetch`, console fallback in dev.
- No migration: `AdminStatus.invited` and `verifications` already existed.

Tests: `users.test.ts` (input, rules, tokens, emails and escaping, Resend call and error, limits
and fail-open). `users.integration.test.ts` on Neon + Upstash with real Better Auth: invite →
accept → signed in → 403 until 2FA → allowed; link works once; expired and replaced links
refused; withdraw; duplicate invite; roles (dedupe, not own, unknown scope, 403 for non-super
admins); deactivation deletes sessions at once and blocks sign-in, reactivation; last super admin
(inside a rolled-back transaction); password reset (same 200 for unknown and known addresses,
once only, signed out everywhere, old password refused, 2FA still asked).

Verified: typecheck, lint, unit tests, `pnpm build`; `users.integration.test.ts` 6/6 on the dev
branch (no test admins left, real super admin untouched).

### Module 12 — Hardening, docs, deployment (2026-12-05)

Built (details in `docs/security.md`):

- **Request ids and JSON logs:** `src/lib/log.ts` (AsyncLocalStorage context; one JSON object
  per line with `requestId`, `method`, `path`). `withErrorHandling` adds `X-Request-Id` and
  `X-Server-Time` to every response. All `console.*` in server code replaced by `log.*`.
- **Sentry:** `src/lib/monitoring.ts`, started from `instrumentation.ts` when `SENTRY_DSN` is
  set; errors only, personal data collection off; `onRequestError` and background failures
  (flush, QStash jobs, purge, R2 mirror, reconcile) reported with `reportError`.
- **Proxy** (`src/proxy.ts`, Next 16's middleware): CORS (`src/lib/cors.ts`), admin writes from
  a foreign Origin refused, bodies declared over 1 MB refused. Bodies counted while read:
  256 KB JSON, 32 KB events, 16 KB jobs. **Security headers** in `next.config.ts`.
- **OpenAPI 3.1:** `src/server/openapi/` (operations list + Zod's `z.toJSONSchema`), public
  `GET /api/v1/openapi.json`, readable page `GET /api/v1/admin/docs` (admin, no scripts).
- **Mirror now:** `POST /api/v1/admin/mobilisations/{id}/mirror` (approver) copies a
  mobilisation's images to R2 while delivery is still Cloudinary, so the emergency switch to R2
  works (found while writing the runbook: mirroring only ran with `MEDIA_DELIVERY=r2`).
- **Load tests:** `scripts/load/current.js` (2,000/s, 5 min, CDN hit/miss counters);
  `scripts/load/events.js` now takes `RATE`/`DURATION`. Report: `docs/load-test-report.md`.
- **Backups:** `.github/workflows/backup.yml` (weekly `pg_dump` 18 → gpg AES-256 → private R2
  bucket, checked with `pg_restore --list`). Restore: `docs/backups.md`.
- **CI:** format check and `pnpm build` added. **Smoke test:** `pnpm smoke <url>` runs the
  acceptance path (campaign → upload → approve → live on time → events → stats → unpublish).
- **Docs:** `deploy.md`, `runbook-moment.md`, `security.md`, `backups.md`,
  `load-test-report.md`; mirror notes in `media.md` and `scheduling.md`.
- Unpublish and job body schemas moved from route files to `src/server/scheduling/schemas.ts`
  (route files may only export handlers and config; the OpenAPI list needs them).

Tests: `routes.test.ts` walks every route file (admin auth call, QStash signature on internal
routes, error wrapper, `force-dynamic`); `openapi.test.ts` (every route documented once, status
and permission match the code, no scripts on the page); `cors.test.ts`, `log.test.ts`,
`http.test.ts` (request id, JSON logs, 413); mirror now in `scheduling.integration.test.ts`
(fake R2 and mirror; failures reported, audit, 404, 503).

Verified: format, lint, typecheck, 761 unit tests (45 files), `scheduling.integration.test.ts`
10/10 on the dev branch, `pnpm build` (no warnings); headers, CORS and the docs routes with
`pnpm start` and curl.

Not done: the 2,000/s and 1,000/s load tests (no staging yet; see the report, which also
explains why events are expected to reach Postgres at ~670/s at most) and the production
acceptance run (`pnpm smoke` against production, docs/deploy.md step 11)). `pnpm smoke` has not run
anywhere yet: its go-live step needs QStash to reach the server, which it can't on localhost.

## Decisions

| #    | Date       | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                 | Why                                                                                                                                                                       |
| ---- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1   | 2026-12-03 | Target **Node 22 LTS** (`.nvmrc`, `engines >=22`), not Node 20.                                                                                                                                                                                                                                                                                                                                                                          | Node 20 reached end-of-life in April 2026 (no security fixes). Vercel supports 22. Code is the same either way.                                                           |
| D2   | 2026-12-03 | The build-prompts stack (Cloudinary, QStash, Upstash Redis, Better Auth, Resend, Vercel) replaces the spec's (Sharp, BullMQ, Auth.js, Cloudflare CDN). See the table at the end of `docs/build-prompts.md`.                                                                                                                                                                                                                              | Free tiers + serverless hosting.                                                                                                                                          |
| D3   | 2026-12-03 | Only `APP_BASE_URL` is required in Module 0; other env vars are optional until the module that uses them, and are made required then (comment in `env.ts` / `.env.example` says which module).                                                                                                                                                                                                                                           | Lets the project boot before every account exists.                                                                                                                        |
| D4   | 2026-12-03 | Empty env values (`FOO=`) count as unset.                                                                                                                                                                                                                                                                                                                                                                                                | `.env.example` is copied with blanks; blanks must not pass validation as real values.                                                                                     |
| D5   | 2026-12-03 | Env is validated at startup in `src/instrumentation.ts` (exits with a list of every problem) and lazily via `getEnv()`.                                                                                                                                                                                                                                                                                                                  | Clear failure at boot instead of on the first request.                                                                                                                    |
| D6   | 2026-12-03 | Validation errors return `details` as a flat list `[{ path, code, message }]`. Unknown errors return 500 `INTERNAL_ERROR`; message/stack included in `details` only outside production.                                                                                                                                                                                                                                                  | Easy for the admin UI to map to form fields; no leaks in production.                                                                                                      |
| D7   | 2026-12-03 | `withErrorHandling` adds `X-Server-Time` to **every** response, including errors and redirects.                                                                                                                                                                                                                                                                                                                                          | Clients correct their countdown clocks from any response (spec: clock safety).                                                                                            |
| D8   | 2026-12-03 | Health `version` = `package.json` version, plus `+<7-char SHA>` when `VERCEL_GIT_COMMIT_SHA` is set.                                                                                                                                                                                                                                                                                                                                     | Shows exactly which deploy is running.                                                                                                                                    |
| D9   | 2026-12-03 | Project scaffolded by hand rather than `create-next-app`.                                                                                                                                                                                                                                                                                                                                                                                | The folder wasn't empty; also avoids demo files.                                                                                                                          |
| D10  | 2026-12-03 | Versions: Next 16.4, React 19.3, Zod 4.6, Vitest 5, pnpm 12.26 (`packageManager`). **TypeScript pinned to 6.0** (not 7) and **ESLint pinned to 9** (not 10).                                                                                                                                                                                                                                                                             | `typescript-eslint` supports TS < 6.1; `eslint-config-next`'s React/import plugins don't support ESLint 10 yet. Revisit when they do.                                     |
| D11  | 2026-12-03 | esbuild's install script allowed in `pnpm-workspace.yaml` (`allowBuilds`).                                                                                                                                                                                                                                                                                                                                                               | Vitest and tsx need the esbuild binary; pnpm blocks build scripts by default.                                                                                             |
| D12  | 2026-12-03 | Catch-all `src/app/api/v1/[...path]/route.ts` returns JSON 404 `NOT_FOUND` for unknown API paths.                                                                                                                                                                                                                                                                                                                                        | API clients always get the standard error shape, never Next's HTML 404 page.                                                                                              |
| D13  | 2026-12-03 | **Prisma 7.10.1** (stable), not the `latest` tag (8.0 release candidate). Generator `prisma-client`, output `src/generated/prisma` (git-ignored, rebuilt by `postinstall`).                                                                                                                                                                                                                                                              | Don't build on a release candidate. Prisma 7 moved the DB URL to `prisma.config.ts`.                                                                                      |
| D14  | 2026-12-03 | Added **`@prisma/adapter-neon` + `@neondatabase/serverless`** (beyond the stack list). App connects with the pooled `DATABASE_URL`; migrations use `DIRECT_URL` via `prisma.config.ts`.                                                                                                                                                                                                                                                  | Prisma 7 requires a driver adapter; Neon's is the official one for serverless.                                                                                            |
| D15  | 2026-12-03 | Added **`dotenv`** (dev only) to load `.env.local` in `prisma.config.ts`, the seed and Vitest.                                                                                                                                                                                                                                                                                                                                           | Prisma 7 and Vitest don't load `.env.local` themselves.                                                                                                                   |
| D16  | 2026-12-03 | `DATABASE_URL` is now **required**; `DIRECT_URL` stays optional for the app (only the Prisma CLI needs it).                                                                                                                                                                                                                                                                                                                              | Per D3: required from the module that uses it. `pnpm dev` now needs Neon configured.                                                                                      |
| D17  | 2026-12-03 | IDs are **UUIDv7 text** (`@default(uuid(7))`), generated by Prisma.                                                                                                                                                                                                                                                                                                                                                                      | Time-ordered (cursor pagination by id); text keeps Better Auth compatible in Module 2.                                                                                    |
| D18  | 2026-12-03 | snake_case tables/columns in Postgres, all times `timestamptz(3)`.                                                                                                                                                                                                                                                                                                                                                                       | Readable raw SQL for stats (Module 10); UTC everywhere.                                                                                                                   |
| D19  | 2026-12-03 | One-default-variant and NULL-safe uniqueness (variant region, role scope) use **partial unique indexes** via Prisma's `partialIndexes` preview feature, in the schema, not hand-edited SQL.                                                                                                                                                                                                                                              | Future `migrate dev` runs won't try to drop them. Caveat: Prisma exposes them as `findUnique` keys; use `findFirst` on Variant/RoleAssignment (see `docs/data-model.md`). |
| D20  | 2026-12-03 | Event tables have **no foreign keys** and store no IP/full user agent; added `osFamily`, `variantId`, and `VisitEvent.state` (live/upcoming/past/none, spec "Analytics" table). `VisitEvent.mobilisationId` is nullable (state `none`). Monthly partitioning deferred.                                                                                                                                                                   | Fast bulk inserts during a surge; privacy rule 6.                                                                                                                         |
| D21  | 2026-12-03 | Schema additions beyond the spec table, all needed by later prompts: `previousSlugs[]` (Campaign, Mobilisation), `goLiveJobId`/`endJobId`, `shareWindowMinutes` (null = setting), `Campaign.archivedAt`, `Platform.hintKey`, `Admin.status` enum (`invited/active/deactivated`).                                                                                                                                                         | Avoids extra migrations in Modules 3, 6, 8, 11.                                                                                                                           |
| D22  | 2026-12-03 | `Mobilisation.goLiveAt` and `createdById` are nullable (draft without a time; null creator = system/seed). Campaigns and in-use assets can't be deleted (`RESTRICT`); deleting a mobilisation cascades to variants, media items, comments.                                                                                                                                                                                               | Drafts are saved before scheduling; campaigns are archived, not deleted.                                                                                                  |
| D23  | 2026-12-03 | Seed only **creates missing rows** (never overwrites admin edits); regions are upserted. Platform methods: native file share first, then web intent (WhatsApp/Facebook) or app deep link (Instagram/TikTok), ending with download + caption fallback. Sample campaign CTA URL is a placeholder.                                                                                                                                          | Safe to re-run in production; matches spec share-method table.                                                                                                            |
| D24  | 2026-12-04 | Password hashing: Better Auth's built-in **scrypt**, not Argon2 as the spec says.                                                                                                                                                                                                                                                                                                                                                        | Both are memory-hard and OWASP-approved; Argon2 would add a native library (fragile on Vercel). Revisit if required by policy.                                            |
| D25  | 2026-12-04 | **Idle timeout = Better Auth sliding expiry** (`expiresIn` 30 min, refreshed at most once a minute). **8-hour hard limit** checked in `requireAdmin` and in a before-hook on Better Auth's own session endpoints (`401 SESSION_EXPIRED`, session deleted).                                                                                                                                                                               | Better Auth has no idle timeout; sliding expiry applies to every endpoint with no extra state.                                                                            |
| D26  | 2026-12-04 | 2FA required: `requireAdmin` returns `403 TWO_FACTOR_SETUP_REQUIRED` until `twoFactorEnabled`; only `/admin/me` (`allowWithoutTwoFactor`) and Better Auth's `/two-factor/*` setup endpoints work before that. "Trust this device" is stripped from requests, so every sign-in needs a code.                                                                                                                                              | Spec: two-factor required for all admins.                                                                                                                                 |
| D27  | 2026-12-04 | Lockout: our Redis counter for wrong **passwords** (5 → 15 min, keyed by a hash of the email, audit `auth.locked`); Better Auth's built-in `accountLockout` for wrong **codes** (5 → 15 min); Redis-backed rate limits on sign-in/2FA endpoints (10/min per IP). All fail open if Redis is down.                                                                                                                                         | Shared across serverless instances; sign-in keeps working during a Redis outage.                                                                                          |
| D28  | 2026-12-04 | Roles are cumulative (`analyst < editor < approver < super_admin`); handlers check a named **permission** (`requireAdmin(req, { permission: 'campaign.write' })`) or `roles`. Scoped grants only satisfy checks for their own scope; global grants satisfy all.                                                                                                                                                                          | One constant drives every check; ready for regional roles.                                                                                                                |
| D29  | 2026-12-04 | Better Auth endpoints keep Better Auth's error shape (`{ code, message }`); all our endpoints use the standard `{ error: { code, message } }`.                                                                                                                                                                                                                                                                                           | Wrapping Better Auth's responses would break its client and cookies.                                                                                                      |
| D30  | 2026-12-04 | Audit entries store **changed fields only**, with keys matching password/secret/token/hash/backup codes redacted; `updatedAt` ignored. System actions use `adminId = null`. Sign-ins logged as `auth.sign_in`.                                                                                                                                                                                                                           | Small, readable log; no secrets in it.                                                                                                                                    |
| D31  | 2026-12-04 | Better Auth tables use Prisma models `AdminSession`, `AdminAccount`, `Verification`, `AdminTwoFactor` (mapped via `modelName`; the 2FA plugin needs `schema.twoFactor.modelName` because its `twoFactorTable` option is ignored in 1.7). IDs left to Prisma (`generateId: false`) → UUIDv7.                                                                                                                                              | Consistent naming and IDs.                                                                                                                                                |
| D32  | 2026-12-04 | `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `UPSTASH_REDIS_REST_URL/TOKEN` now required. Added optional `QSTASH_URL` (account is in the EU region). Added `pnpm test:unit` (skips integration tests).                                                                                                                                                                                                                                       | Per D3.                                                                                                                                                                   |
| D33  | 2026-12-04 | Slugs: generated from the name (accents stripped, `&` → `and`, max 80, `-2`, `-3`… if taken); an explicit slug that is taken → `409 SLUG_TAKEN`. A changed slug is kept in `previousSlugs` and stays reserved, so old links can redirect (Module 7).                                                                                                                                                                                     | Shared links must never break or point at another campaign.                                                                                                               |
| D34  | 2026-12-04 | CTA resolves as a **pair**: the variant's link (with its label, or none), else the campaign's default link + label, else no CTA. A label without a link is rejected (400 on `defaultCtaUrl`); a link without a label is allowed (client shows default wording). Links must be `https://`.                                                                                                                                                | Never pairs one level's label with another level's link.                                                                                                                  |
| D35  | 2026-12-04 | Hashtags are stored **without `#`**, letters/digits/underscore only, max 10, de-duplicated case-insensitively. Variant tags come first, then campaign tags.                                                                                                                                                                                                                                                                              | Clients add `#` when building captions; no doubled tags.                                                                                                                  |
| D36  | 2026-12-04 | Archive/unarchive are separate endpoints (approver+), **idempotent** (repeat = 200, no new audit entry). `status` can't be changed through PATCH. Archived campaigns stay editable but can't get new mobilisations (`422 CAMPAIGN_ARCHIVED`); their past mobilisations stay public.                                                                                                                                                      | Archiving hides a campaign from new work without breaking history.                                                                                                        |
| D37  | 2026-12-04 | PATCH validates cross-field rules on the **merged** record; a PATCH that changes nothing returns 200 without writing or audit-logging. Campaigns cannot be deleted (no endpoint).                                                                                                                                                                                                                                                        | Partial updates can't create invalid records; audit log stays meaningful.                                                                                                 |
| D38  | 2026-12-04 | Interactive transactions get `maxWait` 10 s / `timeout` 20 s (Prisma defaults 2 s / 5 s), set once on the client in `src/lib/db.ts`.                                                                                                                                                                                                                                                                                                     | Each statement is a network round trip over Neon's serverless driver; cold computes and local dev → US East exceeded the defaults.                                        |
| D39  | 2026-12-04 | Added **`cloudinary`** (official SDK) and **`@aws-sdk/client-s3`** (R2, as the prompt says).                                                                                                                                                                                                                                                                                                                                             | The SDK does request signing and the Upload/Admin API calls; both sit behind small interfaces so tests use fakes.                                                         |
| D40  | 2026-12-04 | The Cloudinary folder is part of the `public_id` (`rooftop/<env>/<uuid>`), not the `folder` upload parameter. `<env>` = `VERCEL_ENV`, else `production`/`development` from `NODE_ENV`. `complete` only accepts ids from the current environment.                                                                                                                                                                                         | Cloudinary accounts in “dynamic folder” mode ignore `folder` for the id; this works in both modes and keeps test uploads apart.                                           |
| D41  | 2026-12-04 | Cloudinary keys stay **optional**: without them the upload endpoints answer `503 MEDIA_NOT_CONFIGURED`; the rest of the API works.                                                                                                                                                                                                                                                                                                       | Exception to D3: the app (and other modules) must run before the Cloudinary account exists.                                                                               |
| D42  | 2026-12-04 | `display`/`display_small` use `f_auto`, which Cloudinary can't generate as eager transformations; instead each is requested once as AVIF, WebP and JPEG after upload (best effort). `share`/`og` are eager. When mirrored to R2, display sizes are stored as WebP.                                                                                                                                                                       | The prompt asks for f_auto and for sizes to exist before go-live; this is the closest Cloudinary allows. R2 can't pick a format per browser.                              |
| D43  | 2026-12-04 | A validation failure returns one `422 IMAGE_REJECTED` with all reasons in `details.problems` (`IMAGE_FORMAT_NOT_ALLOWED`, `IMAGE_TOO_SMALL`, `IMAGE_TOO_LARGE`, `SHARE_IMAGE_TOO_LARGE`). `complete` is idempotent per `publicId`.                                                                                                                                                                                                       | The admin sees every problem at once; retries after a timeout are safe.                                                                                                   |
| D44  | 2026-12-04 | Deleting an asset used only by **drafts** removes it from those drafts; Cloudinary/R2 files are removed after the database change, and failures there are logged, not returned. `Asset.renditions` schema gained optional `transformation` and `mirror { url, key }`.                                                                                                                                                                    | Follows the rule “DELETE only if not attached to a non-draft mobilisation”; the database is the source of truth.                                                          |
| D45  | 2026-12-04 | Uploaded originals are limited to **10 MB** (prompt said 15 MB). Owner decision.                                                                                                                                                                                                                                                                                                                                                         | Cloudinary's free plan refuses image uploads over 10 MB.                                                                                                                  |
| D46  | 2026-12-04 | **Overlap rule:** clash only for a shared `(locale, region)` pair (region null = its own “all regions” pair). An `endsAt` is a promise (nothing else may start inside it); no `endsAt` = live until the next one for that pair starts, so it never blocks a later start. Same `goLiveAt` always clashes. Checked against scheduled + live under a Postgres advisory lock. Module 7 picks the latest `goLiveAt`, then highest `priority`. | Prompt asked to define null `endsAt` precisely; this keeps “one live per locale/region” without forcing end times.                                                        |
| D47  | 2026-12-04 | **Every** variant must have caption, alt text and ≥ 1 image before submit/approve (prompt: the default variant). All problems are returned at once (`422 NOT_READY`).                                                                                                                                                                                                                                                                    | An incomplete language version must never go live.                                                                                                                        |
| D48  | 2026-12-04 | Editors may edit `draft`, `in_review` (stays in review) and `scheduled` (back to review; approval cleared); `live` needs approver+; `ended`/`unpublished` read-only. Delete is super admin + drafts only (permissions table). Duplicate allowed from any status (editor+). `docs/permissions.md` wording updated.                                                                                                                        | Prompt didn't cover editing in review; approvers always approve the current content.                                                                                      |
| D49  | 2026-12-04 | Variant/media endpoints return the **whole mobilisation** (its status may change). Media `PUT` body is `{ items: [...] }`, image only in Phase 1, max 10. Locales `xx`/`xx-YY`, regions must exist in `regions`. A live mobilisation's `goLiveAt` can't change (`422 LIVE_GO_LIVE_LOCKED`).                                                                                                                                              | One response shape for the admin UI; extensible body.                                                                                                                     |
| D50  | 2026-12-04 | Public shape: `{ state, serverTime, mobilisation?, campaign?, next? }`; `campaign { name, slug }` is top-level (not repeated inside `mobilisation`). `captionFooter` setting is appended after a blank line. `shareWindow.endsAt` = goLiveAt + window minutes, capped at `endsAt`. Variant choice: locale+region → locale → same language → default.                                                                                     | Module 7 reuses this serializer unchanged.                                                                                                                                |
| D51  | 2026-12-04 | Duplicating keeps the campaign link only if the campaign is still active; otherwise the copy is standalone.                                                                                                                                                                                                                                                                                                                              | Lets old content from an archived meeting be reused.                                                                                                                      |
| D52  | 2026-12-04 | Added **`@upstash/qstash`** (in the fixed stack).                                                                                                                                                                                                                                                                                                                                                                                        | Delayed messages + signature verification.                                                                                                                                |
| D53  | 2026-12-04 | Jobs are idempotent and checked against the row: a go-live job only acts if `goLiveAt` still equals `expectedGoLiveAt` (else `stale`), and only moves status forward (`scheduled → live → ended`, or straight to `ended` if late). Status updates are guarded by the current status. System actions are audited with `adminId = null`.                                                                                                   | Safe to run twice, late, or after a reschedule; no message de-duplication ids needed (they could swallow a re-created job).                                               |
| D54  | 2026-12-04 | Scheduling hooks never throw after a commit: a failed QStash call is logged; reconcile re-creates missing go-live jobs every 5 minutes. Without `QSTASH_TOKEN` no jobs are created (dev); `isLive()` keeps the public view right.                                                                                                                                                                                                        | An approval must never fail because QStash is briefly down.                                                                                                               |
| D55  | 2026-12-04 | Unpublish is allowed from `scheduled` and `live` (prompt: live) and is final; publish now only from `scheduled` (approved), re-checks the overlap rule, and 422 `ENDS_IN_PAST` if the end has passed.                                                                                                                                                                                                                                    | Pulling a scheduled post before it goes live is a real need.                                                                                                              |
| D56  | 2026-12-04 | Cache purge uses `revalidateTag(tag, { expire: 0 })` (Next 16: never serve stale after a purge). Open-ended mobilisations replaced by a newer one keep status `live`; Module 7's selection shows the newer one.                                                                                                                                                                                                                          | Unpublish must disappear at once; ending an open-ended one would need per-locale tracking.                                                                                |
| D57  | 2026-12-04 | Public `Cache-Control`: `public, max-age=0, s-maxage=30, stale-while-revalidate=30`, both shrunk to the seconds left before the next go-live/end of a relevant row; `private, no-store` in the last second. Not the prompt's `stale-while-revalidate=300` / 300 s on slug endpoints.                                                                                                                                                     | Keeps unpublish within 60 s even if a purge is lost (closes the open question); an upcoming/404 answer is never served after the real go-live.                            |
| D58  | 2026-12-04 | When locale or region come from `Accept-Language` / `x-vercel-ip-country` (not the query), the response is `private, no-store`; resolved values echoed in `X-Resolved-Locale/Region`. The share page should always pass `?locale=&region=`.                                                                                                                                                                                              | A CDN keys on the URL only; varying on `Accept-Language` would fragment the cache. No redirects (extra round trip).                                                       |
| D59  | 2026-12-04 | Data cache = `unstable_cache` (30 s, tags `current` / `mobilisation:<slug>` / `campaign:<slug>`; settings 300 s, tag `site`) holding rows, not decisions; live-ness computed per request. Not `'use cache'` (needs `cacheComponents`, which removes the `dynamic` route option used everywhere).                                                                                                                                         | Go-live exact to the second even from cache. Module 8 must revalidate `site` and the public tags when settings that change content (footer, share window) are edited.     |
| D60  | 2026-12-04 | Campaign page: 404 until one of its mobilisations is upcoming, live or past; archived campaigns keep their page; items live first, then past, newest first; cursor = slug of the last item (no ids are public); `next` = soonest upcoming (title/slug/time).                                                                                                                                                                             | A campaign prepared in advance stays private; ids never leave the API.                                                                                                    |
| D61  | 2026-12-04 | Share meta assumes page paths `/m/<slug>` and `/c/<slug>` on `PUBLIC_SITE_URL` (new optional env, default `APP_BASE_URL`). Upcoming: title only, no image/description, `noindex`. Description = caption without hashtags, ≤ 200 chars, no caption footer.                                                                                                                                                                                | Frontend doesn't exist yet; one place to change. Early link previews reveal nothing.                                                                                      |
| D62  | 2026-12-04 | Open-end rule applied per (locale, region) target: an open-ended live mobilisation stops being live for a target once a later one for that target has started, and does not come back when the later one ends. All targets replaced ⇒ `past`, also on its own slug page. Refines D56.                                                                                                                                                    | Exactly D46; a fr-CI-specific post isn't hidden by a newer global English one.                                                                                            |
| D63  | 2026-12-04 | `/current`: live (best match › latest goLiveAt › priority), else upcoming (soonest), else past (most recent › best match), else none. `next` = soonest upcoming other than the one shown. Upcoming beats past.                                                                                                                                                                                                                           | Before a moment the page shows the countdown, not the previous post.                                                                                                      |
| D64  | 2026-12-04 | Purges on: approval (`onScheduled`), any edit of a scheduled or live mobilisation (row before and after, so old slug/campaign too: new `onPublicChange` hook), campaign update (campaign, `current`, its public mobilisations). Not on archive/unarchive (public output unchanged). Purges never throw.                                                                                                                                  | Edits show up at once in the data cache; CDN copies expire within 60 s (D57).                                                                                             |
| D65  | 2026-12-04 | Share methods: a Zod discriminated union on `id` with strict config per method. `urlTemplate`: https only, placeholders `{caption}`/`{url}` only, at least one. `appUrl`: app scheme or https; `javascript:`, `data:`, `file:`, `http:` etc. refused. `hintKey`: dotted translation key. 1–10 methods. The public endpoint reads stored lists leniently (invalid entries skipped; a platform with none hidden).                          | Field-level errors for admins; a registry change can never break the live buttons.                                                                                        |
| D66  | 2026-12-04 | New platforms start **switched off** unless `enabled: true` is sent. Keys are permanent (no rename, no DELETE: switch off instead).                                                                                                                                                                                                                                                                                                      | Nothing reaches the share page by accident; Module 9/10 statistics are recorded per platform key.                                                                         |
| D67  | 2026-12-04 | Positions are always 1..n: setting a position moves that platform there and shifts the others (past the end = last).                                                                                                                                                                                                                                                                                                                     | Unambiguous order without the admin renumbering every row.                                                                                                                |
| D68  | 2026-12-04 | `GET /admin/platforms` and `/admin/settings` are super admin only (prompt), not all admins.                                                                                                                                                                                                                                                                                                                                              | Matches the prompt and docs/permissions.md; can be widened to `admin.read` later if analysts need it.                                                                     |
| D69  | 2026-12-04 | `/platforms`: data cache 300 s (tag `platforms`), CDN `s-maxage=240, stale-while-revalidate=60`. `/site`: data cache 60 s (tag `site`), CDN 30 + 30 s. Settings changes purge only `site`, because every public response reads settings through that one cached entry; an `approvalRequired`-only change purges nothing.                                                                                                                 | Prompt's 300 s for platforms holds even if a purge is lost; a site notice can be urgent, so it follows the 60 s rule.                                                     |
| D70  | 2026-12-04 | Settings rules: `siteNotice` `{ text 1–280, level: info                                                                                                                                                                                                                                                                                                                                                                                  | warning                                                                                                                                                                   | urgent }`or null;`captionFooter`≤ 300;`shareWindowMinutes`1–10080;`defaultLocale` in the locale format (`pt-BR`). A stored value that fails validation falls back to its default with a log warning. Audit: action `settings.update`, entity `settings`, only changed keys. | Typed and safe; footer kept short because it adds to the 2,200-character caption. |
| D71  | 2026-12-04 | Events name the mobilisation by **slug** (+ the variant's `locale` / `regionCode` as returned by the public API) instead of the prompt's `mobilisationId` / `variantId`. The server resolves ids through a cached lookup (60 s, tag `mobilisation:<slug>`).                                                                                                                                                                              | Module 7 never exposes database ids (D57-D64 whitelist); the slug is what the page has.                                                                                   |
| D72  | 2026-12-04 | Other taps go to `/events/share` with `type` (`download`, `copy_caption`, `cta_click`; default `share`) and are stored in a new `action_events` table.                                                                                                                                                                                                                                                                                   | They have no method or outcome, so they don't fit `share_events`; one endpoint keeps the page simple.                                                                     |
| D73  | 2026-12-04 | Drop rules: visits kept for live, upcoming and past (state computed by the server); shares and taps only for live or past; unknown, hidden or disabled-platform events dropped after the 202. Counters are one Redis hash per mobilisation per 5-minute bucket (`stats:<id>:<bucket>`: visits, shares, shares:<platform>, fallback, failed, country:<cc> for shares, action:<type>), TTL 8 days; HyperLogLogs `uv:`/`us:` TTL 30 days.   | A hash per bucket = one EXPIRE and far fewer keys than one key per counter; countdown visits are worth counting (`VisitState` has `upcoming`).                            |
| D74  | 2026-12-04 | Exactly-once flush: ids (UUIDv7) assigned at ingestion + atomic LPOP + `createMany({ skipDuplicates })`; a failed insert is pushed back. The flush lock is taken inside the same pipeline (no extra round trip); the winner drains up to 20 batches / 20 s. Reconcile flushes leftovers.                                                                                                                                                 | No duplicates even when flushes overlap or an insert is retried; no QStash messages spent on flushing.                                                                    |
| D75  | 2026-12-04 | Rate limit 60/min per IP, keyed by HMAC(IP) (IP never stored, not even in Redis), in-memory cache of blocked keys, 1 s timeout, fails open. No IP (not on Vercel) = not limited. `LOAD_TEST_TOKEN` header bypass, ignored when `VERCEL_ENV=production`. Added **`@upstash/ratelimit`** (named in the prompt).                                                                                                                            | Counting must never block sharing; a single k6 machine could otherwise not reach 200 events/s.                                                                            |
| D76  | 2026-12-04 | Small hand-written User-Agent parser (device type, OS family, in-app browser) instead of a library.                                                                                                                                                                                                                                                                                                                                      | Three derived values only; a full parser is large for no benefit.                                                                                                         |
| D77  | 2026-12-05 | Live numbers merge the **queued events** (`LRANGE events:queue`, up to 10,000) into the SQL as JSON, skipping ids already stored, instead of adding the Redis counters to Postgres totals (prompt item 3).                                                                                                                                                                                                                               | Exact and never double-counted while a flush runs; unique counts, the median and any `from`/`to` window work the same way. Counters can't do any of that.                 |
| D78  | 2026-12-05 | All stats in **one `$queryRaw` statement** returning JSON; no views or new indexes (existing `(mobilisation_id, created_at)` suffice: 37 ms on 10k events).                                                                                                                                                                                                                                                                              | One round trip; nothing to migrate.                                                                                                                                       |
| D79  | 2026-12-05 | Definitions: successful share = outcome `started` or `fallback`; `uniqueSharers` counts successful sharers only; `sharesPerSharer` = successful / uniqueSharers; `fallbackRate` = fallback / successful; median per (device, mobilisation), share not before visit; `countries` from visits and shares; campaign uniques are distinct across the campaign. Ratios 4 decimals, null on zero.                                              | The prompt names the metrics without defining them; a failed tap is not a share.                                                                                          |
| D80  | 2026-12-05 | Extra `totals.actions` (download, copy caption, CTA taps) and `pendingIncluded` / `generatedAt` / `interval` / `from` / `to` in the response. `?from=&to=` (to exclusive) added; series capped at 2,000 points (400 above).                                                                                                                                                                                                              | The Module 9 action events would otherwise be invisible; the window and cap keep 1-minute series usable and bounded.                                                      |
| D81  | 2026-12-05 | CSV: raw events from Postgres only, no anonymous device ids or event ids, `'` prefix on `= + - @`, UTF-8 BOM, CRLF, keyset pages of 2,000; every export audit-logged.                                                                                                                                                                                                                                                                    | No personal data: a device id would let a file follow one phone across moments. Formula guard against CSV injection; BOM for Excel.                                       |
| D82  | 2026-12-05 | Stats cached 15 s with `unstable_cache` (tag `stats`) per (target, interval, from, to) and `Cache-Control: private, max-age=15`. Redis missing or down → Postgres only (`pendingIncluded: null`), never an error.                                                                                                                                                                                                                        | Prompt item 3; polling dashboards cost one query per 15 s.                                                                                                                |
| D83  | 2026-12-05 | Module 5 `shareCount` = successful shares stored in Postgres (no queue merge, not cached).                                                                                                                                                                                                                                                                                                                                               | Cheap `groupBy` on the page's ids; a list doesn't need near-real-time numbers.                                                                                            |
| D84  | 2026-12-05 | Invitation and reset links are our own (not Better Auth's reset): 32 random bytes, only the SHA-256 stored in `verifications` (`admin-invite:` / `admin-reset:` + hash, value = admin id), deleted in the same transaction that uses them; one live link per admin and purpose. Invite 72 h (prompt), reset 1 h.                                                                                                                         | Prompt asks for hashed tokens; Better Auth stores reset tokens in plain text. Reusing `verifications` avoids a migration.                                                 |
| D85  | 2026-12-05 | Links carry the token in the URL fragment: `<APP_BASE_URL>/admin/accept-invite#token=…`, `/admin/reset-password#token=…`.                                                                                                                                                                                                                                                                                                                | Fragments never reach server logs or Referer headers. Page paths are an assumption for the admin frontend (open question).                                                |
| D86  | 2026-12-05 | Accept-invite signs the admin in (Better Auth `signInEmail`, same hooks and audit) and 2FA setup is then forced by `requireAdmin`; reset does not sign in and deletes every session.                                                                                                                                                                                                                                                     | Meets the prompt's forced 2FA with one step fewer; a reset must not bypass the authenticator.                                                                             |
| D87  | 2026-12-05 | Email through Resend's REST API with `fetch` instead of the `resend` package; console fallback outside production, 503 `EMAIL_NOT_CONFIGURED` in production. Failed invitation email → 201 with `emailSent: false`; failed resend → 502.                                                                                                                                                                                                 | One POST doesn't need an SDK. Local testing without keys. An invite isn't lost when email hiccups.                                                                        |
| D88  | 2026-12-05 | Rules: no self role change and no self-deactivation (403); last active global super admin protected (409) under a Postgres advisory lock; super_admin only global; scoped roles accepted (`{ role, scopeType, scopeId }`) with existing region/campaign ids; deactivate only active, reactivate only deactivated, withdraw/resend only invited.                                                                                          | Prompt item 5; the lock stops two super admins removing each other at the same moment.                                                                                    |
| D89  | 2026-12-05 | Public endpoints: 10/min per HMAC(IP) and 3 reset emails/hour per HMAC(email), fail open. Reset request always 200 with one body and the work in `after()`.                                                                                                                                                                                                                                                                              | No enumeration by answer or timing; no inbox flooding; tokens are 256-bit so a Redis outage isn't a guessing risk.                                                        |
| D90  | 2026-12-05 | Extra: `POST /admin/users/{id}/unlock` lifts a sign-in lockout (Module 2 left `lockout.unlock` for this).                                                                                                                                                                                                                                                                                                                                | Otherwise a locked colleague waits 15 minutes during a live moment.                                                                                                       |
| D91  | 2026-12-05 | Sentry through `@sentry/nextjs` initialised in `instrumentation.ts`, without `withSentryConfig`; errors only (`tracesSampleRate: 0`); v11 `dataCollection` keeps user, cookies, bodies and query strings out, `beforeSend` strips them again.                                                                                                                                                                                            | An API needs no client SDK or build plugin (faster builds, no source-map upload token). Nothing personal leaves for a third party.                                        |
| D92  | 2026-12-05 | Logs are one JSON object per line with a request id taken from `X-Request-Id` (if it looks sane), else `x-vercel-id`, else a new UUID; the id is returned on every response and tagged on Sentry events. No extra logging library.                                                                                                                                                                                                       | One id ties a user's report, Vercel logs and Sentry together. A dozen lines of code, no pino/winston needed.                                                              |
| D93  | 2026-12-05 | OpenAPI 3.1 built from a hand-kept operations list plus Zod 4's `z.toJSONSchema` (no generator library); tests force the list to match the route files, statuses and permissions.                                                                                                                                                                                                                                                        | Request schemas come from the real validators; the tests stop the document drifting from the code.                                                                        |
| D94  | 2026-12-05 | `/api/v1/openapi.json` is public; the readable page `/api/v1/admin/docs` needs an admin session and is server-rendered HTML without scripts (no Swagger UI).                                                                                                                                                                                                                                                                             | The shape of the API is not secret, but the page is for the team; no third-party script under the admin origin.                                                           |
| D95  | 2026-12-05 | CORS in `src/proxy.ts`: admin = only `APP_BASE_URL`'s origin with credentials, and state-changing admin requests with any other Origin get 403 `FORBIDDEN_ORIGIN`; public = `*` without credentials; internal = none.                                                                                                                                                                                                                    | Defence in depth against cross-site requests on top of SameSite cookies; `*` keeps one CDN cache entry per URL.                                                           |
| D96  | 2026-12-05 | Body limits: 1 MB on the declared length in the proxy; while reading, 256 KB for JSON, 32 KB events, 16 KB QStash jobs, counted on the stream.                                                                                                                                                                                                                                                                                           | A missing or false Content-Length can't get round them; nothing legitimate comes close.                                                                                   |
| D97  | 2026-12-05 | Security headers from `next.config.ts`: HSTS 2 years with subdomains (no `preload`), nosniff, strict referrer, Permissions-Policy, CSP `default-src 'none'` on the API, DENY framing on admin.                                                                                                                                                                                                                                           | `preload` is hard to undo, so it waits until every subdomain is HTTPS.                                                                                                    |
| D98  | 2026-12-05 | A test walks every route file and fails if an admin handler skips `requireAdmin`/`requireUserManager` (4 named public auth routes excepted), an internal route skips the QStash signature, or a handler skips the error wrapper or `force-dynamic`.                                                                                                                                                                                      | Authorization stays in each route (not the proxy), so a forgotten check must fail CI instead of shipping.                                                                 |
| D99  | 2026-12-05 | Extra endpoint `POST /admin/mobilisations/{id}/mirror` (approver): mirrors every image to R2 regardless of `MEDIA_DELIVERY`, reports per-image failures, audit-logged.                                                                                                                                                                                                                                                                   | Otherwise switching to R2 during a moment would serve nothing from R2: mirroring only happened when R2 was already on.                                                    |
| D100 | 2026-12-05 | Backups: weekly GitHub Actions `pg_dump` (custom format, client 18) encrypted with gpg (passphrase secret, copy kept offline) to a private R2 bucket; Neon's point-in-time restore for recent mistakes.                                                                                                                                                                                                                                  | Independent of Neon's own history and plan; free; a stolen bucket key alone reveals nothing.                                                                              |
| D101 | 2026-12-05 | Load tests written but not run, and reported as such; the report gives expected bottlenecks from the code (Upstash commands/s, event flush ≈ 670/s, go-live cache-miss burst). Flush logic left unchanged until measured.                                                                                                                                                                                                                | No staging yet, and this machine can't generate 2,000 req/s. Numbers we didn't measure aren't presented as results.                                                       |

## Open questions for the owner

- **Before the first push:** rotate the credentials committed in "Module 1: database schema"
  (or rewrite history), delete `.env.local.bak`, and set up 2FA for the seeded super admin on
  the dev branch.
- **Staging load test** (`docs/load-test-report.md`) and the **production acceptance run**
  (`pnpm smoke`, docs/deploy.md step 11): yours to run once deployed; please send the numbers
  so the report can be filled in.
- **Neon plan:** check its point-in-time restore window (docs/backups.md) and do the restore
  drill once.
- **Event flush rate:** ~670 events/s reach Postgres at most (queue drains afterwards; counts
  stay right). Change it only if the load test or a real moment shows it matters.

- **Resend:** set `RESEND_API_KEY` and `EMAIL_FROM` (address on a domain verified in Resend) in
  Vercel before inviting anyone in production; without them invites answer `emailSent: false`.
- **Admin app pages:** emails link to `<APP_BASE_URL>/admin/accept-invite#token=…` and
  `/admin/reset-password#token=…`. Confirm the paths when the admin frontend is built.
- **Lost authenticator:** an admin who loses their phone can use a backup code; there is no
  endpoint for a super admin to reset someone's 2FA. Add one (audit-logged)? Not built in Module 12: it lets a super admin bypass a colleague's second factor, so it needs your decision.

- **Redis counters now unused:** stats read the queue (D77), so the Module 9 per-bucket hashes
  and HyperLogLogs (`stats:*`, `uv:*`, `us:*`) are no longer read by anything. Removing them
  would save several billed Redis commands (HINCRBY, EXPIRE, PFADD) on every event request. Keep them (e.g. for a future live
  ticker) or remove them? Still open after Module 12; removing them also helps the Upstash
  per-second limit (docs/load-test-report.md).

- **Shared mobile IPs (CGNAT):** many phones in Nigeria and Ghana share one public IP. The
  prompt's 60 requests/min per IP can then drop real visitors' events (only counting is
  affected, never sharing). Consider raising it for the first big moment, or keying on IP +
  anonDeviceId.
- **Upstash plan:** switch to pay-as-you-go before the first moment expected above ~20,000
  visitors (budget in `docs/events.md`).

- **Share page URLs:** the API assumes `/m/<slug>` for a mobilisation and `/c/<slug>` for a
  campaign, on the domain in `PUBLIC_SITE_URL`. Confirm the paths and the public domain.

- Cloudflare in front of Vercel, or Vercel's CDN only? (Default: Vercel only; `/current` cache of
  30 s keeps unpublish within 60 s without an active purge.)
- Ask Vercel whether the Hobby plan applies before public launch (see build-prompts note 2).
- MLR 2026 real dates and registration link (the seed uses a placeholder URL).
- Accept scrypt instead of Argon2 for admin passwords (D24)?
- `other prompts for external platforms connection` (credentials) was committed in
  "Module 1: database schema" and is now untracked. Before the first push to GitHub, either
  remove it from history or rotate the Neon, Upstash and QStash credentials.

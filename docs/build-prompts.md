# Jesus on the Rooftop — Backend Build Prompts

Dec 3, 2026

## How to use these prompts

Build the backend in 13 modules, one per Claude session: paste the master context prompt first, then that module's prompt, and don't start the next module until the current one passes its checks.

1. **Use Claude Code if you can.** It works directly in your project folder, writes the files and runs the tests. In a normal Claude chat, create a Project, upload the PRD and Technical Specification (export them as PDF or Word), and copy the files Claude gives you into your project yourself.
2. **Create the free accounts first** (next section) and keep the keys in a password manager, never in the chat.
3. **Start each module in a fresh session.** Paste the master context prompt, then the module prompt. If the project already has code, Claude reads it first.
4. **Check the module before moving on.** Each prompt ends with acceptance checks. Run the tests and try the endpoints (Claude gives you the commands). If something fails, paste the error back in the same session.
5. **Commit after each module** (`git commit -m "Module 3: campaigns"`), so you can always go back.
6. **Keep the `PROGRESS.md` file Claude maintains.** It records what was built and any decisions, so the next session picks up where the last one stopped.

The admin screens and the public share page are frontend work and come after this pack; the backend exposes everything they need.

## The free stack

Everything below is free to build on and to run the pilot. A large global moment (tens of thousands of people in an hour) will go past some free limits. The table says which ones, and what that costs.

| Need | Service | Free allowance (checked 3 Dec 2026) | Enough for |
| --- | --- | --- | --- |
| Image upload and processing | [Cloudinary](https://cloudinary.com/documentation/billing_and_plans) | 25 credits a month; 1 credit = 1,000 transformations, 1 GB storage or 1 GB bandwidth | Building and the pilot. Image delivery to 50,000 people is roughly 40–60 GB, past the free plan: see note 1. |
| Database (PostgreSQL) | [Neon](https://neon.com/faqs/free-plan-limits-and-quotas) | 100 compute-hours and 1 GB storage per project a month; 5 GB network transfer; sleeps after 5 min idle | Phase 1 comfortably (content and event tables are small). |
| Redis (rate limits, live counters) | [Upstash Redis](https://upstash.com/docs/redis/overall/billing) | 500,000 commands and 256 MB a month | Building and the pilot. A 50,000-person moment uses about 1 million commands: switch to pay-as-you-go ($0.20 per 100,000, so about $2). |
| Scheduled go-live tasks | [Upstash QStash](https://upstash.com/qstash/pricing) | 1,000 messages a day | Everything in Phase 1 (2 messages per mobilisation). |
| Hosting (web app + API) | [Vercel](https://vercel.com/docs/plans/hobby) Hobby | Free, but limited to non-commercial personal use | Building and testing. See note 2. |
| Admin emails (invites, password reset) | [Resend](https://resend.com/docs/knowledge-base/resend-email-quota) | 3,000 emails a month, 100 a day | Everything in Phase 1. |
| Image delivery at scale (optional) | [Cloudflare R2](https://developers.cloudflare.com/r2/pricing/) | 10 GB storage a month, no egress (download) fees | Serving images to unlimited viewers without bandwidth bills. |
| Code, tests, deploys | GitHub | Free private repositories and Actions minutes | Everything. |
| Error tracking | Sentry | Free developer plan | Phase 1. |

**Note 1 — Cloudinary bandwidth.** Cloudinary stays the place you upload to and where images are resized. For big moments, the backend copies the finished image sizes to Cloudflare R2 and serves them from there, which has no download fees. Module 4 builds this as a switch (`MEDIA_DELIVERY=cloudinary|r2`), so you can start on Cloudinary only. Cloudinary also offers [non-profit discounts](https://cloudinary.com/pricing/compare-plans) on request.

**Note 2 — Vercel's Hobby plan.** Vercel restricts Hobby to non-commercial personal use. A volunteer-run ministry project may qualify, but ask Vercel support before the public launch, or budget for Pro ($20/month). The code is standard Next.js, so it can move to another host later.

**Why Upstash and not BullMQ:** BullMQ needs a Redis server that stays connected all the time, which burns through Upstash's free commands. Upstash's HTTP-based Redis and QStash work well with serverless hosting and cost nothing when idle.

## Master context prompt

Paste this at the start of every session, before the module prompt. In a Claude Project, you can save it as the project's instructions instead.

```text
You are a senior backend engineer helping me build the backend of "Jesus on the Rooftop", a global mobilisation platform. Admins upload and schedule content (an image + caption, optionally grouped under a campaign such as "MLR 2026 – Ministers Leadership Retreat" or another meeting). At the go-live time, disciples worldwide open one link and share that content to WhatsApp, Facebook, Instagram and TikTok in one tap per platform. The PRD and Technical Specification are attached or summarised below; follow them unless I say otherwise.

We build the backend module by module. I will give you ONE module per session.

## Stack (fixed – do not swap without asking)
- TypeScript (strict), Node 20 LTS, pnpm
- Next.js (App Router) – backend lives in Route Handlers under src/app/api/v1/**
- PostgreSQL on Neon + Prisma ORM (use Neon's pooled connection string for the app, direct one for migrations)
- Upstash Redis via @upstash/redis (HTTP) + @upstash/ratelimit – NO BullMQ, NO long-running workers, NO persistent TCP connections
- Upstash QStash for scheduled/delayed tasks (signed callbacks to our API)
- Cloudinary for image upload + transformations; optional mirror to Cloudflare R2 (S3 API) for delivery
- Better Auth for admin sign-in (email + password, two-factor TOTP plugin)
- Resend for admin emails
- Zod for all input validation; Vitest for tests
- Hosting: Vercel (serverless functions). Everything must work on free tiers.

## Code structure
- src/app/api/v1/**/route.ts – thin handlers: parse + validate input, check auth/role, call a service, return JSON
- src/server/<module>/ – service.ts (business logic), repo.ts (Prisma queries), schemas.ts (Zod), *.test.ts
- src/lib/ – env.ts (Zod-validated env vars), errors.ts, http.ts (response helpers), auth helpers, redis.ts, qstash.ts, cloudinary.ts
- prisma/schema.prisma, prisma/migrations, prisma/seed.ts
- .env.example lists every variable with a comment; real secrets never go in code or commits

## API conventions
- Base path /api/v1; JSON in and out; camelCase fields; all times ISO 8601 UTC
- Errors: { "error": { "code": "STRING_CODE", "message": "Human message", "details"?: any } } with correct HTTP status (400 validation, 401, 403, 404, 409 conflict, 422 business rule, 429, 500)
- Lists: cursor pagination (?cursor=&limit=, default 20, max 100) returning { items, nextCursor }
- Every admin endpoint: requires a signed-in admin and checks role on the server
- Every admin write is recorded in AuditLog (who, what, before, after)

## Product rules that must always hold
1. Nothing may assume exactly one image, one language or four platforms – those are data.
2. A mobilisation may belong to a campaign or be standalone; call-to-action label/link come from the variant, else the campaign, else none.
3. "Live" is computed from goLiveAt/endsAt + status on each request; scheduled jobs are only a backup.
4. Before go-live, public endpoints never expose image URLs, captions or variants – only title + goLiveAt.
5. Only one mobilisation is live at a time per locale/region.
6. No personal data is collected from disciples; events are anonymous.
7. Tracking must never block or slow a share; event endpoints return 202 fast.

## How to work
1. First read PROGRESS.md and the existing code (if any). Do not redo finished modules.
2. Give me a short plan (files to create/change, decisions) and then implement it – don't wait for approval unless something contradicts the spec or needs a paid service.
3. Write tests for business rules and permissions. Run them (or tell me the exact command if you can't).
4. Don't add libraries beyond the stack without saying why.
5. Finish with: (a) summary of what was built, (b) files changed, (c) commands to run, (d) curl examples to test manually, (e) anything I must set up in a dashboard, and (f) an updated PROGRESS.md entry with decisions made.
6. If something in my prompt is unclear or wrong, say so before building on it.
```

## Module prompts 0–6: foundations and content

Modules 0 to 6 take you from an empty folder to content that can be uploaded, approved and goes live on schedule. Paste each one after the master context prompt.

### Module 0 — Project setup

You get a running project, environment checks, a health endpoint and the shared helpers every module uses.

```text
MODULE 0 – Project setup

Create the project foundation. No business features yet.

1. New Next.js app (App Router, TypeScript strict, src/ dir, ESLint) with pnpm. Add Prettier, Vitest, tsx.
2. src/lib/env.ts: validate all env vars with Zod at startup and fail with a clear message if one is missing. Create .env.example with every variable we will need across modules, grouped and commented: DATABASE_URL, DIRECT_URL, BETTER_AUTH_SECRET, BETTER_AUTH_URL, UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, QSTASH_TOKEN, QSTASH_CURRENT_SIGNING_KEY, QSTASH_NEXT_SIGNING_KEY, CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET, MEDIA_DELIVERY (cloudinary|r2), R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_BASE_URL, RESEND_API_KEY, EMAIL_FROM, APP_BASE_URL, SENTRY_DSN. Variables for later modules may be optional for now.
3. src/lib/errors.ts: AppError class (code, message, status, details) + helpers (notFound, forbidden, conflict, validation, businessRule).
4. src/lib/http.ts: ok(), created(), accepted(), and a withErrorHandling(handler) wrapper that turns AppError, ZodError and unknown errors into the standard error shape (no stack traces in production) and adds an X-Server-Time header (ISO UTC) to every response.
5. GET /api/v1/health returns { status: "ok", time, version } (version from package.json or commit SHA env).
6. Folder skeleton src/server/ with a README listing the planned modules.
7. Scripts: dev, build, lint, typecheck, test, test:watch, db:migrate, db:seed.
8. GitHub Actions workflow: install, lint, typecheck, test on every push/PR.
9. Create PROGRESS.md with a module checklist (0–12) and a "Decisions" section.

Acceptance checks
- pnpm dev starts; GET /api/v1/health returns 200 with X-Server-Time header
- Removing a required env var gives a clear startup error
- pnpm lint, typecheck and test pass (include tests for withErrorHandling)
```

### Module 1 — Database schema

You get every table from the spec, created in Neon, with sample data.

```text
MODULE 1 – Database schema (Prisma + Neon)

Implement the full data model from the Technical Specification in prisma/schema.prisma:
Campaign, Mobilisation, Variant, MediaItem, Asset, Platform, Admin (this will also be Better Auth's user table – leave room for the Better Auth fields added in Module 2), RoleAssignment, Region, ShareEvent, VisitEvent, ApprovalComment, AuditLog, Setting.

Requirements
- IDs: cuid2 or UUID strings. createdAt/updatedAt on every table that changes.
- Enums: MobilisationStatus (draft, in_review, scheduled, live, ended, unpublished), CampaignStatus (active, archived), MediaType (image, video, text), AdminRole (super_admin, editor, approver, analyst), ScopeType (global, region, campaign), ShareOutcome (started, fallback, failed), DeviceType (phone, tablet, desktop, unknown).
- Mobilisation.campaignId optional. Slugs unique (Campaign, Mobilisation). Variant unique on (mobilisationId, locale, regionCode). Exactly one isDefault variant per mobilisation (enforce in service + partial unique index via raw SQL migration).
- Asset.renditions JSON typed in TypeScript (key → { url, format, width, height, bytes, provider }).
- Store Mobilisation.goLiveJobId and endJobId (QStash message IDs, nullable).
- Indexes for: Mobilisation(status, goLiveAt), ShareEvent(mobilisationId, createdAt), ShareEvent(campaignId, createdAt), VisitEvent(mobilisationId, createdAt), AuditLog(entityType, entityId).
- Event tables append-only; note in PROGRESS.md that monthly partitioning is a later optimisation.
- src/lib/db.ts: single Prisma client instance safe for serverless (reuse across hot reloads).
- prisma/seed.ts (idempotent): 4 platforms (whatsapp, facebook, instagram, tiktok) with label, position, enabled, methods list from the spec; default settings (approvalRequired: true, shareWindowMinutes: 60, captionFooter: "", siteNotice: null); a sample campaign "MLR 2026" (slug mlr-2026); a few regions (NG, GH, GB, US, KE, ZA); a draft sample mobilisation.

Acceptance checks
- pnpm db:migrate creates the schema on Neon; pnpm db:seed can run twice without duplicates
- A test confirms the one-default-variant rule and slug uniqueness
- Short ERD (Mermaid) added to docs/data-model.md
```

### Module 2 — Admin sign-in, roles and audit log

You get secure admin login with two-factor, role checks for every later module, and the audit trail.

```text
MODULE 2 – Admin authentication, roles, audit log

1. Better Auth with the Prisma adapter, using our Admin table as its user table. Email + password only; public sign-up DISABLED (admins are created by seed or by invitation in Module 11). Enable the two-factor (TOTP) plugin; two-factor is REQUIRED – an admin without 2FA set up can only reach the 2FA setup endpoints.
2. Sessions: secure HTTP-only cookies, 8-hour max age, 30-minute idle timeout. Lock the account for 15 minutes after 5 failed sign-ins (use Upstash Redis counters).
3. Mount Better Auth under /api/v1/admin/auth/*. Provide GET /api/v1/admin/me returning the admin, their roles and scopes.
4. src/lib/auth/guard.ts: requireAdmin(req, { roles?: AdminRole[] }) returns the admin or throws 401/403. super_admin passes every role check. Role model = RoleAssignment rows with scopeType (only "global" used now, but the check function must accept a scope argument for later).
5. Role matrix (put it in docs/permissions.md and in code as one constant):
   - analyst: read everything in admin, stats
   - editor: analyst + create/edit campaigns, mobilisations, uploads, submit for review
   - approver: editor + approve/return, publish now, unpublish, archive campaigns
   - super_admin: everything + admins, platforms, settings, audit log
6. src/server/audit/service.ts: recordAudit({ adminId, action, entityType, entityId, before, after, ip }). Provide a helper to diff before/after. GET /api/v1/admin/audit-log (super_admin, cursor-paginated, filters: entityType, entityId, adminId, date range).
7. Seed script option: create the first super_admin from env vars SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD (forced to set up 2FA on first login).

Acceptance checks
- Sign in → forced 2FA setup → sign in with code works; wrong code fails
- Tests: every role vs a sample protected handler (allowed/denied), lockout after 5 failures, audit entry written
- curl examples for sign-in using a cookie jar
```

### Module 3 — Campaigns

You get campaigns (for example MLR 2026 or another meeting) that group mobilisations and supply default call-to-action and hashtags.

```text
MODULE 3 – Campaigns

Admin endpoints (editor+ to create/edit, approver+ to archive, all admins to read):
- GET  /api/v1/admin/campaigns  (filters: status, search; cursor pagination; include mobilisation count)
- POST /api/v1/admin/campaigns
- GET  /api/v1/admin/campaigns/{id}
- PATCH /api/v1/admin/campaigns/{id}
- POST /api/v1/admin/campaigns/{id}/archive  and /unarchive

Fields: name (3–120 chars), slug (auto from name, editable, unique, lowercase-hyphen), description (≤ 500), eventStartsAt, eventEndsAt (optional, end ≥ start), defaultCtaLabel (≤ 40), defaultCtaUrl (https only), defaultHashtags (array, each without spaces, ≤ 10 items).

Rules
- Archived campaigns can't receive new mobilisations but their past ones stay visible publicly.
- Changing a slug keeps the old slug as a redirect (store previousSlugs[]).
- Every write is audit-logged.
- Provide resolveCta(variant, campaign) in src/server/campaigns/cta.ts: variant values win, else campaign defaults, else null. Same for hashtags (merge, de-duplicate). Unit-test it.

Acceptance checks
- CRUD works with validation errors in the standard shape
- Tests for slug generation/uniqueness, archive rule, resolveCta
```

### Module 4 — Media upload (Cloudinary, optional R2 delivery)

You get direct browser-to-Cloudinary uploads, validated images in all the sizes the share page needs, and a switch to serve them from Cloudflare R2 for big moments.

```text
MODULE 4 – Media: Cloudinary uploads + renditions + optional R2 delivery

1. POST /api/v1/admin/uploads (editor+): returns signed upload parameters for a direct browser upload to Cloudinary: cloudName, apiKey, timestamp, signature, folder "rooftop/<env>", public_id = random UUID (unguessable), allowed_formats jpg,png,webp. The file never passes through our server.
2. POST /api/v1/admin/uploads/complete (editor+) with { publicId }: fetch the resource from Cloudinary's Admin API and verify: format in jpg/png/webp, width ≥ 1080 px, bytes ≤ 15 MB. If invalid, delete it from Cloudinary and return 422 with a clear reason. If valid, create an Asset with width, height, bytes, mimeType and the renditions below. Request the renditions as eager transformations so they exist before go-live.
3. Renditions (metadata stripped, aspect ratio kept, never cropped):
   - display: c_limit,w_1080, f_auto, q_auto
   - display_small: c_limit,w_640, f_auto, q_auto
   - share: c_limit,w_1080,h_1920, f_jpg, q_auto:good – must be ≤ 1.5 MB (lower quality step-wise if not)
   - og: c_pad,w_1200,h_630, background auto/white, f_jpg, q_auto
4. Delivery switch (env MEDIA_DELIVERY):
   - cloudinary: rendition URLs are Cloudinary delivery URLs
   - r2: mirrorAssetToR2(assetId) downloads each rendition once and uploads it to the R2 bucket (S3 API via @aws-sdk/client-s3) under rooftop/<assetId>/<rendition>.<ext> with Cache-Control: public, max-age=31536000, immutable; store the R2 URL in renditions. getDeliveryUrl(asset, rendition) picks the right URL. Mirroring is called later by Module 6 before go-live.
5. GET /api/v1/admin/assets/{id} returns the asset and its rendition URLs (admins only). DELETE only if not attached to a non-draft mobilisation.
6. Nothing in public APIs may reference an asset before its mobilisation is live (enforced in Module 7; note it in PROGRESS.md).

Acceptance checks
- A small script or test page uploads a real image end to end (document the steps)
- Too-small, wrong-format and too-large images are rejected and removed from Cloudinary
- Tests mock Cloudinary/R2 clients; the share rendition stays ≤ 1.5 MB
```

### Module 5 — Mobilisations, variants and approval

You get the core content: mobilisations with their caption, image and call to action, and the draft → review → scheduled workflow.

```text
MODULE 5 – Mobilisations, variants, media items, lifecycle and approval

Endpoints (roles per docs/permissions.md):
- GET/POST /api/v1/admin/mobilisations  (filters: status, campaignId, date range; include share count placeholder 0 until Module 10)
- GET/PATCH/DELETE /api/v1/admin/mobilisations/{id}
- GET/POST /api/v1/admin/mobilisations/{id}/variants ; PATCH/DELETE /variants/{variantId}
- PUT /api/v1/admin/mobilisations/{id}/variants/{variantId}/media  (ordered list of { type, assetId })
- POST /api/v1/admin/mobilisations/{id}/submit | /approve | /return  (return requires a comment → ApprovalComment)
- GET /api/v1/admin/mobilisations/{id}/comments
- GET /api/v1/admin/mobilisations/{id}/preview – returns exactly the JSON the public API will return once live (reuse Module 7's serializer later; build the serializer here in src/server/public/serialize.ts)

Creating a mobilisation also creates its default variant (locale "en", regionCode null). Fields: title (≤ 120), slug, campaignId?, goLiveAt, endsAt?, priority; variant: caption (≤ 2,200 chars), hashtags, ctaLabel?, ctaUrl?, altText (required before submit).

State machine (one function, fully unit-tested, used by every endpoint):
- draft → in_review (submit; requires: default variant with caption, altText, ≥ 1 image media item, goLiveAt in the future)
- in_review → scheduled (approve) | draft (return)
- If settings.approvalRequired = false, submit goes straight to scheduled
- Editing a scheduled mobilisation moves it back to in_review (unless approval is off)
- Live mobilisations: only approvers may edit, and every edit is audit-logged
- ended/unpublished are read-only (can be duplicated: POST /{id}/duplicate creates a new draft copy)
- DELETE only for drafts

Overlap rule: when scheduling, reject with 409 if another scheduled/live mobilisation has an overlapping window for the same locale/region (null endsAt = open until the next mobilisation; define and document this precisely). Return the conflicting mobilisation in error.details.

On approve, call a hook onScheduled(mobilisation) that Module 6 implements (leave a no-op now).

Acceptance checks
- Tests for every allowed and forbidden transition, per role
- Overlap detection tests (including null endsAt)
- Preview JSON matches the public shape
```

### Module 6 — Scheduling, publish and unpublish

You get reliable go-live at the exact time, instant unpublish, and cache refresh, using QStash instead of a background server.

```text
MODULE 6 – Scheduling, go-live, publish now, unpublish

1. src/lib/qstash.ts: publish delayed messages (notBefore = goLiveAt / endsAt) to our internal endpoints; verify QStash signatures on receipt (reject unsigned with 401).
2. Implement onScheduled(m): cancel any existing goLiveJobId/endJobId, then create new messages to POST /api/v1/internal/jobs/go-live and /end with { mobilisationId, expectedGoLiveAt }. Store message IDs. Call it on approve, reschedule and publish-now.
3. go-live job (idempotent – safe to run twice or late): if the mobilisation is still scheduled and expectedGoLiveAt matches, set status live + publishedAt; if MEDIA_DELIVERY=r2 ensure mirroring is done (also mirror on approve so it's ready early); revalidate caches (revalidateTag for "current", "mobilisation:<slug>", "campaign:<slug>"); warm image URLs with a HEAD request. Audit-log as system.
4. end job: set status ended if still live and endsAt passed; revalidate.
5. Reconcile job: a QStash schedule every 5 minutes calling POST /api/v1/internal/jobs/reconcile, which fixes any mobilisation whose status disagrees with its times (safety net). Create/update this schedule from a script scripts/setup-qstash.ts.
6. POST /api/v1/admin/mobilisations/{id}/publish-now (approver): sets goLiveAt = now, status live, cancels pending go-live job, revalidates.
7. POST /api/v1/admin/mobilisations/{id}/unpublish (approver, requires { reason }): status unpublished, cancels jobs, revalidates; must disappear from public endpoints within 60 seconds (document how cache TTLs guarantee this).
8. src/server/scheduling/isLive.ts: the single function that decides live-ness from status + times + server clock. Public API (Module 7) must use it.

Acceptance checks
- Tests with a fake clock: on time, job late, job twice, job never arrives (reconcile fixes it), reschedule cancels old jobs, unpublish while live
- Local testing guide: how to use the QStash local dev server or a tunnel (ngrok/cloudflared) to receive callbacks
```

## Module prompts 7–12: public API, tracking and launch

Modules 7 to 12 open the content to the public, count every share, and prepare the backend for a real surge.

### Module 7 — Public API

You get the endpoints the share page calls. They are fast, cacheable, and never leak content before go-live.

```text
MODULE 7 – Public API (no sign-in)

1. GET /api/v1/current?locale=&region=
   - locale from query, else Accept-Language; region from query, else the hosting geo header (x-vercel-ip-country)
   - Picks the best live mobilisation: variant for locale+region > locale only > default variant
   - Response: { state: "live" | "upcoming" | "past" | "none", serverTime, mobilisation?, campaign?, next? }
     - live/past: title, slug, caption, hashtags, cta {label,url} (via resolveCta), altText, media [{ type, renditions: { display, display_small, share, og } }], shareWindow { endsAt }, campaign { name, slug }
     - upcoming: ONLY { title, slug, goLiveAt } – no media, caption or variant data
   - Uses isLive() from Module 6 and the serializer from Module 5
2. GET /api/v1/mobilisations/{slug} – live or past only (404 for draft/in_review/scheduled/unpublished; follow previous-slug redirects with 301)
3. GET /api/v1/campaigns/{slug} – campaign details + its live and past mobilisations (paginated), so each meeting can have a page like /c/mlr-2026
4. Caching: Cache-Control "public, s-maxage=30, stale-while-revalidate=300" on /current; 300 s on slug endpoints; tag responses ("current", "mobilisation:<slug>", "campaign:<slug>") so Module 6 revalidation clears them. Vary on locale/region inputs correctly (put them in the cache key, not in cookies).
5. src/server/public/meta.ts: getShareMeta(slug) returning Open Graph/Twitter fields (title, description, og image URL, canonical URL) for the frontend's page metadata.
6. Strict output: only whitelisted fields leave the serializer (test that no internal IDs of admins, comments or unpublished data appear).

Acceptance checks
- Tests: upcoming response has no media/caption; unpublished returns 404; variant selection order; past fallback; none state
- Response time under 100 ms from cache (document how you measured)
```

### Module 8 — Platforms and settings

You get share buttons and site settings that the team controls from the admin, so a platform can be added or switched off without code changes.

```text
MODULE 8 – Platforms and settings

1. Share method registry src/server/platforms/methods.ts: allowed method IDs and their config schema, e.g.
   - native-file {}
   - web-intent { urlTemplate } with placeholders {caption} {url} (whatsapp: https://wa.me/?text={caption}%20{url}, facebook: https://www.facebook.com/sharer/sharer.php?u={url})
   - download-open { appUrl?, hintKey }
2. Admin (super_admin): GET /api/v1/admin/platforms, PATCH /api/v1/admin/platforms/{key} (label, enabled, position, methods ordered list validated against the registry, hintKey), POST to add a new platform key. Audit-logged.
3. Public: GET /api/v1/platforms – enabled platforms in order with methods and hint text keys. Cache 300 s, tag "platforms".
4. Settings: typed Zod schema for all keys (approvalRequired, shareWindowMinutes, captionFooter, siteNotice {text, level} | null, defaultLocale). GET/PATCH /api/v1/admin/settings (super_admin). Public GET /api/v1/site returns only public settings (siteNotice, defaultLocale). Cache + tag "site".
5. Revalidate the right tags on every change.

Acceptance checks
- Disabling TikTok removes it from /api/v1/platforms within the cache time
- Invalid method config is rejected with field-level errors
```

### Module 9 — Event tracking and rate limiting

You get anonymous counting of visits and share taps that holds up under a surge and never slows a share.

```text
MODULE 9 – Events ingestion and rate limiting

1. POST /api/v1/events/visit and POST /api/v1/events/share. Accept a single event or a batch (≤ 20). Body fields per the spec: mobilisationId, variantId, platformKey/method/outcome (share), inAppBrowser/referrer (visit), anonDeviceId (UUID format). Also accept event types download, copy_caption, cta_click on /events/share with type field (or add /events/action – your choice, document it).
2. Server adds: countryCode from x-vercel-ip-country, deviceType + OS family from User-Agent (small parser), timestamp. Never store IP or full User-Agent.
3. Respond 202 immediately; do the work with next/server after() so the response is not delayed. Works with navigator.sendBeacon (text/plain JSON body accepted).
4. Rate limit with @upstash/ratelimit: 60 requests/min per IP (sliding window); over the limit → 429 but no error noise. Unknown mobilisationId or non-live mobilisation → accept but drop.
5. Redis (one pipeline per request to save commands):
   - INCR counters: stats:<mobId>:<bucket5m>:visits | shares:<platform> | fallback | country:<cc>
   - PFADD unique visitors / unique sharers per mobilisation (HyperLogLog)
   - RPUSH raw events to events:queue
6. Flushing without a scheduler: after each request, try SET flush:lock NX EX 30; if acquired, (in after()) pop up to 1,000 events (LPOP with count) and bulk insert into ShareEvent/VisitEvent with createMany. Module 6's reconcile job also flushes leftovers. This keeps us inside QStash's free 1,000 messages/day.
7. Fail open: if Redis is down, still return 202 (log to Sentry, drop the event).
8. Document the Redis command budget: commands per request × expected requests per moment, and when to switch Upstash to pay-as-you-go.

Acceptance checks
- Tests: validation, batch handling, rate limit 429, flush moves events to Postgres exactly once (no duplicates if two flushes overlap), Redis-down path
- A k6 script (scripts/load/events.js) that sends 200 events/sec for 2 minutes against staging
```

### Module 10 — Statistics and export

You get the dashboard numbers per mobilisation and per campaign, live during a moment, and CSV export.

```text
MODULE 10 – Stats and CSV export

1. GET /api/v1/admin/mobilisations/{id}/stats?interval=5m (analyst+) returns:
   totals { visits, uniqueVisitors, uniqueSharers, shareRate, shareTaps, sharesPerSharer, fallbackRate, medianSecondsToFirstShare, countries }
   byPlatform [{ platformKey, taps, fallback, failed }], byCountry [{ countryCode, visits, taps }], timeseries [{ bucketStart, visits, taps }]
2. GET /api/v1/admin/campaigns/{id}/stats – same shape aggregated over the campaign's mobilisations, plus a per-mobilisation table.
3. While a mobilisation is live, combine Postgres totals with not-yet-flushed Redis counters so numbers are near real time (document the method). Cache the response 15 s.
4. Use SQL (Prisma $queryRaw with parameters, or views created in a migration) for aggregation; medianSecondsToFirstShare uses the first visit and first share per anonDeviceId.
5. GET .../stats.csv streams raw share and visit events (no personal data) for a mobilisation or campaign.
6. Replace the share count placeholder in the Module 5 list endpoint.

Acceptance checks
- Seed script generates ~10,000 fake events; tests check each metric against hand-calculated values
- Stats endpoint responds < 500 ms on that data
```

### Module 11 — Admin users and invitations

You get invitations by email, role changes and deactivation, with protection against locking everyone out.

```text
MODULE 11 – Admin user management (super_admin only unless noted)

1. POST /api/v1/admin/users/invite { email, name, roles[] } → creates a pending admin and sends an invitation email via Resend with a single-use link (token hashed in DB, expires in 72 h). POST /invite/{id}/resend; DELETE pending invites.
2. POST /api/v1/admin/auth/accept-invite { token, password } (public, rate-limited) → sets password, then the admin must set up 2FA before anything else.
3. GET /api/v1/admin/users (list with roles, status, lastLoginAt), PATCH /users/{id}/roles, POST /users/{id}/deactivate (revokes all sessions immediately) and /reactivate.
4. Password reset by email for any admin (public request endpoint that always returns 200 to avoid revealing which emails exist).
5. Rules: can't deactivate or remove super_admin from the last active super_admin; admins can't change their own roles. Everything audit-logged.
6. Plain, clear email templates (React Email or simple HTML) with the platform name.

Acceptance checks
- Tests: invite → accept → forced 2FA; expired/used token rejected; last super_admin protection; deactivation kills sessions
```

### Module 12 — Hardening, documentation and deployment

You get a secured, documented, monitored backend deployed to production, plus a checklist for every mobilisation moment.

```text
MODULE 12 – Hardening, API docs, monitoring, deployment

1. OpenAPI: generate the spec from our Zod schemas (zod-to-openapi or similar); serve /api/v1/openapi.json; an admin-only docs page.
2. Security: security headers (HSTS, X-Content-Type-Options, Referrer-Policy, frame-ancestors none for admin); CORS only for APP_BASE_URL on admin routes; body size limits; check every admin route has requireAdmin (write a test that walks the route files and fails if one is missing).
3. Sentry for errors in API routes and jobs; structured JSON logs with a request ID.
4. Load tests (k6): /api/v1/current at 2,000 req/s for 5 min and events at 1,000/s, against staging. Report results and bottlenecks.
5. Deployment guide docs/deploy.md: Vercel project + env vars (staging and production), Neon production branch and pooled URL, function region next to the Neon region, QStash schedules (scripts/setup-qstash.ts), Cloudinary settings, R2 bucket + public custom domain, Resend domain verification, Sentry DSN, custom domain.
6. docs/runbook-moment.md – checklist for every mobilisation: 48 h before (content approved, preview checked on real phones, R2 mirrored, load test, code freeze), at go-live (watch dashboard and Sentry), emergency steps (unpublish, enable siteNotice, switch MEDIA_DELIVERY, upgrade Upstash), after (export stats, review).
7. Backups: document Neon restore options on our plan and add a weekly pg_dump GitHub Action to private storage (R2).

Acceptance checks
- Production deploy works end to end: create campaign → upload → approve → goes live on time → events counted → stats visible → unpublish
- All tests green in CI; load test report committed to docs/
```

## Changes to the Technical Specification

Using Cloudinary and the free tiers changes six parts of the spec. The prompts above already use the new choices; the spec document still shows the original ones.

| Spec area | Was | Now |
| --- | --- | --- |
| Image storage and processing | S3/R2 storage + Sharp in a background job | Cloudinary uploads and transformations; optional mirror to Cloudflare R2 for delivery at scale |
| Background jobs | BullMQ on Redis | Upstash QStash delayed messages and a 5-minute reconcile schedule; event flushing piggybacks on traffic |
| Redis | Managed Redis (TCP) | Upstash Redis over HTTP (rate limits, live counters, event buffer) |
| CDN | Cloudflare in front of the app | Vercel's built-in edge cache for pages and API; Cloudinary or R2 CDN for images; Cloudflare optional for DNS |
| Admin sign-in | Auth.js or Clerk | Better Auth with the two-factor plugin |
| Email | Not specified | Resend (invites and password resets) |

Cost outlook: building and the pilot cost nothing. For a large global moment, expect to pay a few dollars for Upstash pay-as-you-go, plus either R2 delivery (free) or a paid Cloudinary month, and possibly Vercel Pro ($20/month) if Vercel says the Hobby plan doesn't apply.

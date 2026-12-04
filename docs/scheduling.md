# Scheduling, go-live, publish now, unpublish (Module 6)

## The rule that makes it safe

**What the public sees is computed on every request** by `visibleState()` / `isLive()` in
`src/server/scheduling/isLive.ts` (status + `goLiveAt` + `endsAt` + server clock). A scheduled
mobilisation is live at its `goLiveAt` even if no job has run. Jobs only keep the stored
`status` tidy (for the admin screens and stats) and purge caches.

| Status                     | Before `goLiveAt` | `goLiveAt` ≤ now < `endsAt` | After `endsAt` |
| -------------------------- | ----------------- | --------------------------- | -------------- |
| `scheduled` / `live`       | upcoming          | **live**                    | past           |
| `ended`                    | past              | past                        | past           |
| draft, review, unpublished | hidden            | hidden                      | hidden         |

## Jobs (Upstash QStash)

When a mobilisation enters `scheduled` (approve, or submit/edit with approval off), and on
publish now, `scheduleJobs()` cancels its old QStash messages and publishes new ones:

- `POST /api/v1/internal/jobs/go-live` at `goLiveAt`, body `{ mobilisationId, expectedGoLiveAt }`
- `POST /api/v1/internal/jobs/end` at `endsAt` (if set), body `{ mobilisationId, expectedEndsAt }`

Message ids are stored in `goLiveJobId` / `endJobId`. Editing a scheduled mobilisation back to
review, and unpublishing, cancel them. With `MEDIA_DELIVERY=r2`, images are mirrored to R2 at
approval (early) and again at go-live (no-op if done).

Each job re-reads the row and is **idempotent**:

- **On time:** `scheduled → live`, `publishedAt` set, caches purged, image URLs warmed (HEAD),
  audit `mobilisation.go_live` with `adminId = null` (system).
- **Twice** (QStash retries): the status is already `live` → `unchanged`.
- **Late, after `endsAt`:** goes straight to `ended`.
- **Stale** (rescheduled since): the expected time no longer matches → ignored; the new job
  does the work.
- **Never arrives:** the **reconcile** job (every 5 minutes) moves any `scheduled`/`live` row
  whose times say otherwise, and re-creates missing go-live jobs. Until then `isLive()` already
  shows the right thing publicly.

Internal endpoints accept only requests signed by QStash (`Upstash-Signature`, checked against
`APP_BASE_URL` + path and the body hash); anything else is `401`. A signature can be replayed
for 5 minutes, which is harmless because every job is idempotent.

If QStash isn't configured (no `QSTASH_TOKEN`), no jobs are created; reconcile can't run either,
but the public view stays correct because of `isLive()`.

## Publish now and unpublish (approver+)

- `POST /admin/mobilisations/{id}/publish-now`: `scheduled → live` now (`goLiveAt` = now),
  re-checks the overlap rule, cancels the go-live job, keeps an end job, purges caches.
  422 `ENDS_IN_PAST` if its end time has passed.
- `POST /admin/mobilisations/{id}/unpublish` `{ "reason": "..." }`: `scheduled` or `live →
unpublished`, `unpublishedAt` set, reason in the audit log, jobs cancelled, caches purged.
  Unpublished is final (duplicate it to reuse the content).

### Gone from public endpoints within 60 seconds

1. **Immediately:** the status changes in the database, and every public response is computed
   from it (`unpublished` is always hidden).
2. **Caches:** `revalidateTag(tag, { expire: 0 })` for `current`, `mobilisation:<slug>` (and old
   slugs), `campaign:<slug>`. `expire: 0` means no stale copy is served afterwards.
3. **If the purge fails** (it never throws, only logs), the cache lifetime is the limit.
   **For Module 7:** to keep 60 s without relying on the purge, public responses need
   `s-maxage + stale-while-revalidate ≤ 60`. The Module 7 prompt suggests
   `s-maxage=30, stale-while-revalidate=300` on `/current` and 300 s on slug endpoints, which
   only meets 60 s while purging works. Recommended: `s-maxage=30, stale-while-revalidate=30`.

## Setup

1. Upstash console → **QStash**: copy `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY`,
   `QSTASH_NEXT_SIGNING_KEY` (and `QSTASH_URL` for the EU region) into Vercel's environment
   variables. They're already in `.env.local`.
2. After the first deploy, with `APP_BASE_URL` set to the deployed URL:
   `pnpm qstash:setup` creates the 5-minute reconcile schedule (safe to re-run).

## Testing locally

QStash cloud can't call `http://localhost`. Two options:

**A. QStash local dev server (no internet needed):**

```bash
npx @upstash/qstash-cli dev          # prints a token and signing keys, listens on :8080
```

Put the printed values in `.env.local` (keep the real ones commented out):
`QSTASH_URL=http://127.0.0.1:8080`, `QSTASH_TOKEN=...`, `QSTASH_CURRENT_SIGNING_KEY=...`,
`QSTASH_NEXT_SIGNING_KEY=...`, with `APP_BASE_URL=http://localhost:3000`. Then `pnpm dev`, approve
a mobilisation with a go-live time 1–2 minutes ahead, and watch the dev server deliver the job.

**B. Real QStash through a tunnel:**

```bash
cloudflared tunnel --url http://localhost:3000     # or: ngrok http 3000
```

Set `APP_BASE_URL` to the tunnel's https URL, restart `pnpm dev`, and approve as above. The
QStash console's **Logs** tab shows each delivery.

Calling the reconcile job by hand needs a valid signature, so use the QStash console's
"Publish" form (destination `.../api/v1/internal/jobs/reconcile`, body `{}`) or the schedule.

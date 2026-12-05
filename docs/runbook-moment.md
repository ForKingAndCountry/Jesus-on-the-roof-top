# Runbook: every mobilisation moment

Print it or keep it open. Tick each line. "Admin" = the admin app; API paths are under
`/api/v1`. Roles: approver can publish/unpublish; super admin can change settings.

## 48 hours before

- [ ] **Content approved:** status `scheduled`; go-live (and end) time checked in UTC **and** in
      the main audiences' local times.
- [ ] Every variant (locale/region) has caption, alt text and image; the readiness list is empty.
- [ ] **Preview on real phones:** open the preview for each main locale on an Android phone (in
      WhatsApp's and Facebook's in-app browsers too) and an iPhone; tap every share button.
- [ ] Captions fit (≤ 2,200 characters, ≤ 30 hashtags); links in the CTA open.
- [ ] **Expected size:** estimate visitors. Above ~20,000: Upstash Redis on pay-as-you-go
      (docs/events.md). Above Cloudinary's free bandwidth, or > ~50,000 visitors:
      set `MEDIA_DELIVERY=r2` before the moment, or at least mirror (next line) so it can be
      switched during the moment.
- [ ] **R2 mirrored** (always, it costs nothing): approver calls
      `POST /admin/mobilisations/{id}/mirror` → `{ assets, mirrored, failed: [] }`. Images are
      only mirrored automatically when `MEDIA_DELIVERY` is already `r2`; without this step an
      emergency switch to R2 would still serve every image from Cloudinary. Open one mirrored
      image via `R2_PUBLIC_BASE_URL` to check.
- [ ] **Load test on staging** with the same content (docs/load-test-report.md):
      `k6 run -e BASE_URL=<staging> scripts/load/current.js` and
      `k6 run -e BASE_URL=<staging> -e SLUG=<slug> -e LOAD_TEST_TOKEN=… -e RATE=1000 -e DURATION=5m scripts/load/events.js`.
- [ ] **Code freeze:** nothing merged to `main` until the moment is over (except emergency fixes).
- [ ] Reconcile schedule exists (QStash → Schedules → `rooftop-reconcile`, every 5 minutes).
- [ ] Sentry alerts reach someone who will be awake; at least **two** active approvers know
      their passwords and have their authenticator phones.
- [ ] Latest backup present (Actions → "Weekly database backup" green); run it by hand if older
      than a few days.

## 1 hour before

- [ ] `GET /api/v1/current?locale=en&region=NG` shows the mobilisation as `upcoming` with the
      right countdown.
- [ ] Dashboard open: mobilisation stats (`/admin/mobilisations/{id}/stats?interval=1m`).
- [ ] Sentry and Vercel → Observability open. Upstash console open.
- [ ] Decide who may unpublish and who switches settings if needed; share a chat channel.

## At go-live

- [ ] Within a minute: `/current` shows `live`; the admin shows status `live` (the QStash job;
      if not, reconcile fixes it within 5 minutes and the public site is already correct).
- [ ] Open the share page on a phone; share once to each main platform.
- [ ] Stats start moving (visits within seconds; numbers include events not yet saved).
- [ ] Watch for 15 minutes: Sentry (new issues), Vercel (5xx rate, function duration), Upstash
      (commands/s, no throttling), Neon (CPU, connections).

## Emergency steps

| Problem                                      | Do this                                                                                                                                                                                                                                                                            |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wrong or harmful content is live             | **Unpublish** (Admin → mobilisation → Unpublish, or `POST /admin/mobilisations/{id}/unpublish { "reason" }`). Gone from the API within seconds, from CDN caches within 60 s.                                                                                                       |
| Need to tell everyone something (delay, fix) | **Site notice:** `PATCH /admin/settings { "siteNotice": { "text": "…", "level": "warning" } }` (super admin). Shown by the share page; `null` removes it.                                                                                                                          |
| Images slow or Cloudinary over quota         | **Switch delivery to R2:** Vercel → Environment Variables → `MEDIA_DELIVERY=r2` (Production) → Redeploy (≈ 1–2 min). Switch back the same way. Works only for mirrored images (48-hour step); if that was missed, call `POST /admin/mobilisations/{id}/mirror` first, then switch. |
| Upstash throttling / "max requests" errors   | Upstash console → database → upgrade to pay-as-you-go (no restart needed). Events fail open: sharing keeps working, only counting is lost while throttled.                                                                                                                         |
| Many 429s on events from one country         | Shared mobile IPs (CGNAT). Counting only; sharing unaffected. Note it for review (open question in PROGRESS.md).                                                                                                                                                                   |
| Wrong go-live time                           | Before go-live: edit the time. With approval on, the edit sends it back to review (its jobs are cancelled) and an approver must approve again, which re-creates the jobs. To start early: **publish now** (approver). After go-live: **unpublish** if it must stop.                |
| Admin locked out (5 wrong passwords)         | Super admin: `POST /admin/users/{id}/unlock`. Lost authenticator: backup code.                                                                                                                                                                                                     |
| Database down (Neon status page)             | Public pages keep serving from the CDN cache for up to 30–60 s, then fail. Nothing to do but wait or restore (docs/backups.md). Events queue in Redis and are saved when it returns.                                                                                               |
| Errors after a deploy                        | Vercel → Deployments → previous deployment → **Promote to Production** (instant rollback).                                                                                                                                                                                         |

Every action is in the audit log (`/admin/audit-log`), with who and when.

## After

- [ ] When it ends: `/current` shows the next upcoming or the `past` state.
- [ ] **Export stats:** `/admin/mobilisations/{id}/stats.csv` (and the campaign CSV); save
      with the moment's notes. Screenshot the dashboard totals.
- [ ] Review within a week: numbers vs expectation, Sentry issues, slow endpoints, 429 counts,
      Upstash/Cloudinary/Vercel usage and cost, what to change in the content process.
- [ ] Lift the code freeze. Switch `MEDIA_DELIVERY` back if it was changed. Downgrade plans if
      they were raised for the day.

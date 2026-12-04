# Mobilisations: lifecycle, overlap and preview (Module 5)

A mobilisation is one moment to share (title, go-live time, optional end). Its content lives in
**variants**, one per language/region; one variant is the **default**. Each variant has a caption,
hashtags, an optional call to action, alt text and an ordered list of **media items** (images).

## Lifecycle

The rules live in one function, `plan()` in `src/server/mobilisations/lifecycle.ts`; every
endpoint uses it, and `lifecycle.test.ts` checks every status × action × role.

```text
draft ──submit──▶ in_review ──approve──▶ scheduled ──(Module 6 go-live)──▶ live ──▶ ended
  ▲                  │                       │                              │
  └─────return───────┘                       └─edit─▶ in_review             └─(Module 6)─▶ unpublished
```

| Status        | edit                                | submit               | approve / return | delete      | duplicate |
| ------------- | ----------------------------------- | -------------------- | ---------------- | ----------- | --------- |
| `draft`       | editor+                             | editor+ → in_review¹ | –                | super admin | editor+   |
| `in_review`   | editor+ (stays in review)           | –                    | approver+        | –           | editor+   |
| `scheduled`   | editor+ → back to **in_review**¹    | –                    | –                | –           | editor+   |
| `live`        | **approver+** (stays live, audited) | –                    | –                | –           | editor+   |
| `ended`       | read-only                           | –                    | –                | –           | editor+   |
| `unpublished` | read-only                           | –                    | –                | –           | editor+   |

¹ With the setting `approvalRequired = false`, submit goes straight to **scheduled**, and editing
a scheduled mobilisation keeps it scheduled (re-checked and rescheduled).

"Edit" covers the mobilisation's fields, its variants and their media. Not allowed: 409
`INVALID_TRANSITION`; role too low: 403 `FORBIDDEN`. A PATCH that changes nothing is ignored (no
status change, no audit entry). Status changes are guarded, so two admins acting at once get
409 `STATUS_CHANGED` instead of overwriting each other.

### Before submit and approve

All must hold (otherwise 422 `NOT_READY` with every problem in `details.problems`):

- a go-live time in the future, and an end time (if any) after it;
- a default variant;
- **every** variant has a caption, alt text and at least one image.

Approve checks these again (content may have changed in review), then the overlap rule.

## Overlap rule (one live mobilisation per locale/region)

Each mobilisation targets the `(locale, region)` pairs of its variants. Region empty means
"all regions" for that language and is its own pair (`en` ≠ `en/NG`). Two mobilisations can
only clash if they share a pair.

- **With an end time:** live from `goLiveAt` up to (not including) `endsAt`. An end time is a
  promise: nothing else for the same pair may start inside it.
- **Without an end time:** live until the **next** mobilisation for the same pair starts.
  An open end never blocks a later start; the later one replaces it.

For two mobilisations A and B sharing a pair, A starting first:

| Situation                           | Result                                    |
| ----------------------------------- | ----------------------------------------- |
| Same `goLiveAt`                     | **clash** (neither can replace the other) |
| A has `endsAt` after B's `goLiveAt` | **clash** (B starts inside A's window)    |
| A ended before B starts             | fine                                      |
| A has no `endsAt`                   | fine (B replaces A when B starts)         |

Checked against **scheduled and live** mobilisations whenever one enters or stays in
`scheduled` (approve; submit/edit with approval off) and when a live one is edited. A clash is
409 `MOBILISATION_OVERLAP` with `details.conflictingMobilisation` (id, slug, title, status,
goLiveAt, endsAt) and the shared `locale`/`regionCode`. The check holds a database lock, so
two approvals at the same moment can't both pass.

**For Module 7:** among live mobilisations matching a visitor, pick the latest `goLiveAt`
(then the highest `priority`), which is how "the next one replaces the open-ended one" plays out.

## Variants

- Locales: `en`, `fr`, `pt-BR` (normalised to lower-UPPER). Regions: codes from the regions
  table (422 `UNKNOWN_REGION` otherwise). One variant per locale/region (409 `VARIANT_EXISTS`).
- `isDefault: true` on create or PATCH moves the default; the default can't be deleted.
- Media: `PUT .../variants/{variantId}/media` with `{ "items": [{ "type": "image", "assetId": "..." }] }`
  replaces the ordered list (max 10, no repeats). Phase 1 accepts `image` only
  (422 `MEDIA_TYPE_NOT_SUPPORTED`); assets must exist (422 `ASSET_NOT_FOUND`).

## Preview

`GET /admin/mobilisations/{id}/preview?variantId=` or `?locale=fr&region=CI` returns exactly
what `/api/v1/current` will return once live (`src/server/public/serialize.ts`). Variant choice:
locale + region → locale → same language → default (`src/server/public/select-variant.ts`).
A draft without a go-live time previews as if it went live now.

## Hooks for Module 6

`onScheduled(m)` after a mobilisation enters or stays in `scheduled`; `onUnscheduled(m)` when an
edit sends it back to review. Both are no-ops until Module 6 (`src/server/scheduling/hooks.ts`).

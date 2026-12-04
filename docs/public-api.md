# Public API (Module 7)

No sign-in. Called by the share page. Fast (cached), and never shows content before go-live.

| Endpoint                                                      | Returns                                                                     |
| ------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `GET /api/v1/current?locale=&region=`                         | What to show now: `live`, `upcoming`, `past` or `none`                      |
| `GET /api/v1/mobilisations/{slug}?locale=&region=`            | One mobilisation, **live or past only**; else 404; old slug → 301           |
| `GET /api/v1/campaigns/{slug}?locale=&region=&cursor=&limit=` | A campaign page: its live and past mobilisations, paginated; old slug → 301 |

Code: `src/server/public/` (`service.ts`, `pick.ts`, `serialize.ts`, `repo.ts`, `cached.ts`,
`http-cache.ts`, `audience.ts`, `meta.ts`).

## Who is asking: locale and region

- `locale`: `?locale=` (e.g. `fr`, `pt-BR`), else the best `Accept-Language` entry, else none.
- `region`: `?region=` (e.g. `NG`), else Vercel's `x-vercel-ip-country`, else none.
- A malformed `?locale=` / `?region=` is a 400; malformed headers are ignored.
- The values used are echoed in `X-Resolved-Locale` / `X-Resolved-Region`.

**The share page should always pass both in the query.** A shared cache keys on the URL only, so
when a value came from a header the response is sent `Cache-Control: private, no-store` (still
fast thanks to the data cache, but every request reaches the function).

## Responses

### `/current`

```jsonc
// live (or past: same shape, state "past")
{
  "state": "live",
  "serverTime": "2026-12-24T18:00:05.000Z",
  "mobilisation": {
    "title": "...", "slug": "...", "goLiveAt": "...", "endsAt": "... | null",
    "locale": "fr", "regionCode": null,
    "caption": "... (+ blank line + captionFooter setting, if set)",
    "hashtags": ["..."],
    "cta": { "label": "... | null", "url": "https://..." } /* or null */,
    "altText": "...",
    "media": [{ "type": "image", "renditions": {
      "display": { "url": "...", "width": 1080, "height": 1350 },
      "display_small": {...}, "share": {...}, "og": {...} } }],
    "shareWindow": { "endsAt": "..." }
  },
  "campaign": { "name": "MLR 2026", "slug": "mlr-2026" } /* or null */,
  "next": { "title": "...", "slug": "...", "goLiveAt": "..." } /* or null */
}

// upcoming: ONLY title, slug and time. No caption, image, CTA, campaign or variant data.
{ "state": "upcoming", "serverTime": "...",
  "mobilisation": { "title": "...", "slug": "...", "goLiveAt": "..." }, "next": null }

// none
{ "state": "none", "serverTime": "...", "next": null }
```

How the answer is chosen (per request, with the server clock, via `visibleState()` from
`src/server/scheduling/isLive.ts`):

1. **Live**, if any: the best match for the visitor (variant for locale + region › locale ›
   same language › default only), then the latest `goLiveAt`, then the highest `priority`.
2. Else **upcoming**: the soonest go-live.
3. Else **past**: the most recent one, then the best match.
4. Else **none**.

`next` is the soonest upcoming mobilisation other than the one shown (for a countdown).

**Open-ended mobilisations** (no `endsAt`) stay live for a (locale, region) target until a later
one for the same target starts; from then on they are not shown for that target again, even
after the later one ends. When all their targets are replaced, they count as **past** (also on
their own `/mobilisations/{slug}` page).

### `/mobilisations/{slug}`

Same shape as `/current` (without `next`). `state` is `live` or `past`. Draft, in review,
scheduled-but-not-yet-live, unpublished and unknown slugs all return the same 404
(`{"error":{"code":"NOT_FOUND","message":"Not found."}}`), so the answer reveals nothing. An
old slug answers **301** to the current URL (query kept), but only once the mobilisation is
public, so a renamed upcoming post can't be discovered through its old slug.

### `/campaigns/{slug}`

```jsonc
{
  "serverTime": "...",
  "campaign": { "name": "...", "slug": "...", "description": "... | null",
                "eventStartsAt": "... | null", "eventEndsAt": "... | null" },
  "items": [{ "state": "live" | "past", "mobilisation": { /* as above */ } }],
  "nextCursor": "slug-of-last-item | null",
  "next": { "title": "...", "slug": "...", "goLiveAt": "..." } /* or null */
}
```

Live items first, then past, newest first. `?limit=` (default 20, max 100) and
`?cursor=<nextCursor>`. A campaign is a 404 until at least one of its mobilisations is
upcoming, live or past, so a campaign prepared in advance stays private. Archived campaigns keep
their page.

### Strict output

Rows are read with a whitelist `select` that never loads ids, admins, comments, job ids or asset
keys (`repo.ts`), and the serializer copies fields by name (`serialize.ts`). Tests feed rows
that _do_ carry such fields and check none of them reach the JSON (`service.test.ts`), and the
Neon integration test checks the real responses contain no database id at all.

## Caching

Two layers:

1. **Next's data cache** (`unstable_cache`, `cached.ts`) holds the database rows for 30 s, tagged
   `current`, `mobilisation:<slug>`, `campaign:<slug>` (settings: 300 s, tag `site`). It holds
   **data, not decisions**: live/upcoming/past is computed on every request from the rows and the
   clock, so a go-live is exact to the second even when the rows come from the cache.
2. **The CDN**, via `Cache-Control: public, max-age=0, s-maxage=30, stale-while-revalidate=30`.
   Browsers don't cache (`max-age=0`).

Rules (`http-cache.ts`):

- **60-second ceiling.** `s-maxage + stale-while-revalidate ≤ 60`, so an unpublished post is gone
  from every cache within 60 s even if a purge is lost. (The prompt suggested
  `stale-while-revalidate=300` and 300 s on slug endpoints; that breaks the 60-second rule
  whenever a purge fails, so it was capped. Decision D57.)
- **Never past the next go-live or end.** Both numbers shrink to the seconds left before the
  next scheduled change of the answer; in the last second the response is `private, no-store`.
  So an "upcoming" or 404 answer is never served after the real go-live.
- **Purges.** `revalidateTag(tag, { expire: 0 })` runs on go-live, end, publish now, unpublish
  (Module 6), approval, every edit of a scheduled or live mobilisation (old and new slug/campaign),
  and every campaign update (the campaign, `current` and all its public mobilisations).
  These clear the data cache at once. A CDN copy already made can still be served until its
  `s-maxage` + stale time (≤ 60 s) runs out.
- 404s are cached like other answers (bounded by the same rules), which shields the database from
  bursts of requests for bad slugs.

## Response time (acceptance: under 100 ms from cache)

Measured with `scripts/measure-public.ts` against a local production build
(`pnpm build && pnpm next start -p 3100`, Neon dev branch, Windows laptop, 2026-12-04):

| Endpoint                               | First (cold) | p50     | p95     | max     |
| -------------------------------------- | ------------ | ------- | ------- | ------- |
| `/api/v1/current?locale=en` (50 req)   | 13.4 s ¹     | 26.5 ms | 46.3 ms | 95.6 ms |
| `/api/v1/mobilisations/<unknown>` (30) | 5.0 s ¹      | 28.7 ms | 42.1 ms | 52.5 ms |
| `/api/v1/campaigns/<unknown>` (30)     | 1.0 s ¹      | 24.7 ms | 39.7 ms | 60.5 ms |

¹ The first request opens the database connection over this machine's slow link and fills the
cache; it is not "from cache". The timed requests all ran inside the 30 s data-cache window,
so they were served from Next's data cache (no CDN locally). On Vercel, CDN hits (`x-vercel-cache: HIT`) skip the function entirely and are
faster still. To measure a deployment:

```bash
pnpm public:timing https://<deployment> "/api/v1/current?locale=en&region=NG" 50
```

(In Git Bash, prefix with `MSYS_NO_PATHCONV=1` when the path has no `?`, or Bash rewrites it.)

## Share meta for the page `<head>`

`getShareMeta(slug, { locale, region })` in `src/server/public/meta.ts` returns `title`,
`description`, `canonicalUrl`, `robots`, `image` (the `og` rendition, 1200×630, with alt text),
and ready-made `openGraph` / `twitter` objects for the frontend's `generateMetadata`.

- Live or past: description = caption without hashtags (≤ 200 characters, no caption footer).
- Upcoming: title only; no image, no description; `noindex`. Link previews made early reveal
  nothing.
- Hidden or unknown: `null` (render the 404 page).
- Canonical URLs are `PUBLIC_SITE_URL` (default `APP_BASE_URL`) + `/m/<slug>`; campaign pages
  `/c/<slug>`. These page paths are an assumption until the frontend exists (D61).

## Trying it locally

```bash
pnpm dev
curl -i "http://localhost:3000/api/v1/current?locale=en&region=NG"
curl -i "http://localhost:3000/api/v1/mobilisations/<slug>?locale=fr"
curl -i "http://localhost:3000/api/v1/campaigns/mlr-2026"
```

To see a live post: create and approve one (Module 5) with a go-live time a minute ahead, or
approve then **publish now** (Module 6). `pnpm dev` doesn't need QStash for this: live-ness is
computed from the times.

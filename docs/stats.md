# Statistics and CSV export (Module 10)

## Endpoints

All need a signed-in admin with `stats.read` (analyst or above). Campaign endpoints check the
role against the campaign scope.

| Endpoint                                         | Returns                                                                |
| ------------------------------------------------ | ---------------------------------------------------------------------- |
| `GET /api/v1/admin/mobilisations/{id}/stats`     | totals, byPlatform, byCountry, timeseries                              |
| `GET /api/v1/admin/campaigns/{id}/stats`         | the same over all the campaign's mobilisations, plus `perMobilisation` |
| `GET /api/v1/admin/mobilisations/{id}/stats.csv` | raw events, streamed (audit-logged)                                    |
| `GET /api/v1/admin/campaigns/{id}/stats.csv`     | raw events of every mobilisation in the campaign                       |

Query parameters (stats only):

- `interval` — time series bucket: `1m`, `5m` (default), `15m`, `1h`, `1d`.
- `from`, `to` — optional ISO date-times; `to` is exclusive. Without them, all events count and
  the series runs from the first event to the last.
- A series may have at most **2,000 points**. More → `400 VALIDATION_ERROR` asking for a larger
  interval or a shorter window.

Example:

```bash
curl -b jar.txt "http://localhost:3000/api/v1/admin/mobilisations/<id>/stats?interval=5m"
```

```jsonc
{
  "generatedAt": "2026-12-05T10:15:02.000Z",
  "interval": "5m",
  "from": null,
  "to": null,
  "pendingIncluded": 412, // events still in the Redis queue, counted in; null = Redis unavailable
  "mobilisation": {
    "id": "…",
    "slug": "mlr-2026",
    "title": "…",
    "status": "live",
    "goLiveAt": "…",
    "endsAt": null,
  },
  "totals": {
    "visits": 5381,
    "uniqueVisitors": 4116,
    "uniqueSharers": 1801,
    "shareRate": 0.4376,
    "shareTaps": 3728,
    "sharesPerSharer": 1.9789,
    "fallbackRate": 0.1622,
    "medianSecondsToFirstShare": 287.5,
    "countries": 5,
    "actions": { "download": 340, "copyCaption": 290, "ctaClick": 212 },
  },
  "byPlatform": [{ "platformKey": "whatsapp", "taps": 1880, "fallback": 280, "failed": 90 }],
  "byCountry": [
    { "countryCode": "NG", "visits": 2420, "taps": 1690 },
    { "countryCode": null, "visits": 270, "taps": 190 },
  ],
  "timeseries": [{ "bucketStart": "2026-12-05T08:00:00.000Z", "visits": 210, "taps": 140 }],
}
```

## Definitions

"Successful" share = a share tap with outcome `started` or `fallback` (the share sheet or the
app opened). `failed` taps count as taps but not as shares.

| Metric                      | Definition                                                                                                                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `visits`                    | Page views (visit events), all states (upcoming, live, past).                                                                                                                                     |
| `uniqueVisitors`            | Distinct anonymous device ids among the visits.                                                                                                                                                   |
| `uniqueSharers`             | Distinct device ids with at least one successful share.                                                                                                                                           |
| `shareRate`                 | `uniqueSharers / uniqueVisitors` (null when no visitors).                                                                                                                                         |
| `shareTaps`                 | All share-button taps, whatever the outcome.                                                                                                                                                      |
| `sharesPerSharer`           | successful shares / `uniqueSharers`.                                                                                                                                                              |
| `fallbackRate`              | `fallback` / successful shares.                                                                                                                                                                   |
| `medianSecondsToFirstShare` | Per (device, mobilisation): first successful share − first visit, when the share is not earlier; median over those devices, 1 decimal. Devices that shared without a recorded visit are left out. |
| `countries`                 | Distinct countries among visits and share taps (unknown country not counted).                                                                                                                     |
| `actions` (extra)           | Download, copy-caption and call-to-action taps (Module 9 `action_events`).                                                                                                                        |
| `byPlatform`                | Per platform: all taps, fallbacks, failures. Sorted by taps.                                                                                                                                      |
| `byCountry`                 | Per country (null = unknown): visits and share taps.                                                                                                                                              |
| `timeseries`                | Visits and share taps per bucket; empty buckets are included as zeros. Bucket starts are aligned to UTC multiples of the interval.                                                                |

Ratios are rounded to 4 decimals. In a campaign, unique counts are distinct across the whole
campaign (one phone visiting two mobilisations is one unique visitor); `perMobilisation` has each
mobilisation's own counts, newest go-live first.

## Near real time: how live numbers are computed

Events reach Postgres in batches (Module 9: Redis queue → flush). Between flushes, the newest
events are only in the Redis list `events:queue`. The prompt suggested adding the Redis
**counters** to the Postgres totals; we merge the queued **events** instead:

1. Read the queue without removing anything (`LRANGE events:queue 0 9999`, one command).
2. Keep the events for the requested mobilisations.
3. Pass them to the single SQL statement as JSON (`jsonb_to_recordset`); each table's rows are
   unioned with the queued rows **whose id is not already in that table**.

Why: it is exact. Counters can't be de-duplicated against Postgres (a batch being flushed would
be counted twice or not at all), unique visitors and the median can't be built from counters, and
counter buckets don't line up with arbitrary `from`/`to` windows. Event ids are UUIDv7 assigned
at ingestion, so "already stored" is a simple primary-key lookup.

If Redis can't be reached, the stats come from Postgres only and `pendingIncluded` is `null`.
The queue is normally drained within seconds; it holds at most a few thousand events at peak.

All numbers come from **one SQL statement** (one round trip) — `src/server/stats/query.ts`.
Existing indexes `(mobilisation_id, created_at)` on the three event tables are used.

## Caching

The result is cached **15 s** per (mobilisation or campaign, interval, from, to) in Next's data
cache (tag `stats`), and the response has `Cache-Control: private, max-age=15`. A dashboard
polling every 15 s therefore costs at most one query and one Redis command per 15 s per view.

## CSV export

- Streamed in pages of 2,000 rows (keyset on the time-ordered id), so a large moment never has to
  fit in memory; `maxDuration` 60 s.
- UTF-8 with a BOM (Excel), CRLF line ends, header row first. Visits, then share taps, then other
  taps, each oldest first. Only events already in Postgres (the queue is flushed within seconds).
- Columns: `event, created_at, mobilisation_slug, variant_locale, variant_region, page_state,
platform_key, method, outcome, action, country_code, device_type, os_family, referrer_domain,
in_app_browser`.
- **No personal data:** IPs and User-Agents are never stored; the anonymous device id and event
  ids are left out too, so a file can't be used to follow one phone across mobilisations.
- Values a spreadsheet could run as a formula (starting with `= + - @`) get a leading `'`.
- Each export is audit-logged (`stats.export`, with the filename).
- File name: `rooftop-<slug>-events-YYYYMMDD.csv` or `rooftop-campaign-<slug>-events-YYYYMMDD.csv`.

```bash
curl -b jar.txt -OJ "http://localhost:3000/api/v1/admin/campaigns/<id>/stats.csv"
```

## Fake data for demos

```bash
pnpm stats:seed mlr-2026                    # dry run: prints what it would add
pnpm stats:seed mlr-2026 --yes              # ~10,000 events (4,200 phones) over ~2.5 h from go-live
pnpm stats:seed a-slug,b-slug --devices 1000 --seed 7 --start 2026-12-01T10:00:00Z --yes
pnpm stats:seed mlr-2026 --clear --yes      # removes only the fake events
```

Fake device ids all start `fa4e0000-0000-4000-8000-`, so `--clear` can't touch real events. The
script refuses to run when `NODE_ENV` or `VERCEL_ENV` is `production`.

## Tests and measurements

- `src/server/stats/stats.test.ts` — parameters, ratios, the queue reader (filtering, malformed
  lines, Redis down or not configured), CSV escaping and formula guard, the generator.
- `src/server/stats/stats.integration.test.ts` (Neon):
  - a hand-made fixture with every metric worked out by hand, including queued events and one
    queued event that was already flushed (counted once), a `from`/`to` window, campaign totals
    and the per-mobilisation table, Redis down;
  - 9,981 generated events (+500 queued, 100 of them duplicates of stored ones) compared with an
    independent JavaScript calculation (`src/lib/testing/stats-reference.ts`);
  - the routes: sign-in, 404, 400 for too many points, CSV content and audit entry; share counts.

Measured on 2026-12-05 (Neon dev branch; test machine on a slow, far-away link),
9,981 events + 500 queued, campaign of two mobilisations, 5-minute buckets:

| What                                 | Time                                              |
| ------------------------------------ | ------------------------------------------------- |
| Postgres execution (EXPLAIN ANALYZE) | **37 ms** (planning 0.9 ms)                       |
| Wall time from the test machine      | median 315 ms (min 304, max 543) — mostly network |

On Vercel (same region as Neon) the wall time is close to the execution time plus one round trip.

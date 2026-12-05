# Event tracking and rate limiting (Module 9)

Anonymous counting of page views and share taps. Built so that counting can never slow down
or break a share: the endpoints answer `202` straight away and do the work afterwards.

## Endpoints

| Endpoint                    | Events                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------- |
| `POST /api/v1/events/visit` | Page views                                                                                |
| `POST /api/v1/events/share` | Share taps (`type: "share"`, the default) **and** `download`, `copy_caption`, `cta_click` |

Both take one event, an array of up to **20**, or `{ "events": [...] }`. The body can be
`application/json` or `text/plain` (what `navigator.sendBeacon` sends). Max 32 KB.

```jsonc
// visit (no slug = the page showed nothing: state "none")
{ "slug": "mlr-day-1", "locale": "fr", "regionCode": null,
  "inAppBrowser": true, "referrer": "https://l.facebook.com/l.php?u=…",
  "anonDeviceId": "7f1c2a4e-9b1d-4c3e-8f00-123456789abc" }

// share tap
{ "slug": "mlr-day-1", "locale": "fr", "platformKey": "whatsapp",
  "method": "native-file", "outcome": "started" /* | "fallback" | "failed" */,
  "anonDeviceId": "…" }

// other taps (same endpoint)
{ "type": "download" /* | "copy_caption" | "cta_click" */, "slug": "mlr-day-1",
  "platformKey": "instagram" /* optional */, "anonDeviceId": "…" }
```

- **The mobilisation is named by its slug** plus the `locale` / `regionCode` of the variant
  shown, exactly as the public API returned them. The public API never shows database ids
  (Module 7), so the server looks up the ids (cached, 60 s, purged on changes). This differs
  from the prompt's `mobilisationId` / `variantId` fields (D71).
- `anonDeviceId`: a random UUID the page keeps in `localStorage`, only to count unique people.
- `method`: one of the share method ids (`native-file`, `web-intent`, `download-open`).

Responses:

| Case                                         | Status | Body                                              |
| -------------------------------------------- | ------ | ------------------------------------------------- |
| Accepted (some events may be invalid)        | 202    | `{ "accepted": 2, "rejected": [{ path, … }]? }`   |
| Nothing valid, empty or > 20 events          | 400    | `VALIDATION_ERROR` with paths like `1.outcome`    |
| Not JSON                                     | 400    | `INVALID_JSON`                                    |
| Over 32 KB                                   | 413    | `PAYLOAD_TOO_LARGE`                               |
| More than 60 requests in a minute from an IP | 429    | `RATE_LIMITED`, `Retry-After: 60`; nothing logged |

### Accepted, then kept or dropped

After the `202`, each event is checked against the mobilisation at that moment:

- unknown slug, or not public (draft, in review, unpublished) → dropped;
- **visits** are kept when the page showed it live, upcoming (countdown) or past; the state is
  worked out by the server (`visibleState()`), not taken from the client;
- **shares and other taps** are kept only for live or past content (what can be shared);
- shares for a platform that isn't switched on → dropped.

### What the server adds, and what it never stores

Added: `countryCode` (from `x-vercel-ip-country`), `deviceType` and `osFamily` (from the
User-Agent, `src/server/events/user-agent.ts`), in-app browser detection, the timestamp, an id.
Only the referrer's **domain** is kept. **Never stored:** the IP address (the rate limiter uses
an HMAC of it), the User-Agent string, the full referrer URL.

## How it works

```
request ─► rate limit (1 Redis call) ─► validate ─► 202
                                           │
                                           └─ after(): look up slug → ids (cached)
                                                       ONE Redis pipeline:
                                                         HINCRBY stats:<mob>:<5-min bucket> …
                                                         EXPIRE  (8 days)
                                                         PFADD   uv:<mob> / us:<mob>  (unique people)
                                                         EXPIRE  (30 days)
                                                         RPUSH   events:queue  <events as JSON>
                                                         SET     events:flush-lock NX EX 30
                                                       if the lock was won → flush
```

**Counters** (`stats:<mobilisationId>:<bucket start, epoch seconds>`, one hash per 5 minutes):
`visits`, `shares`, `shares:<platform>`, `fallback`, `failed`, `country:<cc>` (shares by
country), `action:<type>`. A hash per bucket instead of one key per counter means one EXPIRE
per bucket and far fewer keys (D73). HyperLogLogs `uv:<id>` (unique visitors) and `us:<id>`
(unique sharers) give approximate unique counts (±0.8%) in 12 KB each.

**Flush to Postgres, without a scheduler:** the request that wins the 30-second lock drains the
queue in batches of 1,000 (`LPOP` with count, then `createMany`) for up to 20 s. Module 6's
5-minute **reconcile** job also flushes, so events left when traffic stops reach Postgres within
5 minutes. No QStash messages are used for this.

**Exactly once:** `LPOP` is atomic, so two flushes never get the same events; every event
carries its id from ingestion and the insert skips existing ids (`skipDuplicates`). If an
insert fails the batch is pushed back and the next flush stores it, still once. Tested with
overlapping flushes (in memory and on real Upstash) and with an insert that commits but
reports an error.

**Fails open:** if Redis is down, the request still gets its `202`; the events are dropped and
logged (Sentry from Module 12). If the rate limiter can't answer within 1 s, the request is
allowed. If the database is down during a flush, events wait in Redis.

New table **`action_events`** (migration `20261204120000_action_events`) for download,
copy-caption and CTA taps: they have no method or outcome, so they don't fit `share_events` (D72).

## Redis command budget

Commands per request (`commandCount()` in `store.ts`, checked by tests):

| Request                                    | Pipeline | Rate limit | Total |
| ------------------------------------------ | -------- | ---------- | ----- |
| One visit                                  | 6        | 1          | **7** |
| One share (started, with country)          | 8        | 1          | **9** |
| One other tap                              | 4–6      | 1          | ~6    |
| A batch of 20 shares, 1 device, 1 platform | 8        | 1          | **9** |
| Flushing 1,000 events                      | 1 (LPOP) | –          | 1     |

Batches cost about as much as single events, so the share page should batch where it can
(e.g. send the visit with the first tap, or flush with `sendBeacon` on `pagehide`).

**Per visitor** (one visit, one share, half an extra tap; unbatched): about
7 + 9 + 3 ≈ **19 commands**.

| Moment size     | Commands | Upstash free plan (500K / month)*   | Pay-as-you-go (≈ $0.20 per 100K)* |
| --------------- | -------- | ----------------------------------- | --------------------------------- |
| 5,000 visitors  | ~95K     | fits (about 5 such moments a month) | ~$0.19                            |
| 25,000 visitors | ~475K    | the whole month's allowance         | ~$1                               |
| 100,000         | ~1.9M    | no                                  | ~$4                               |
| 1,000,000       | ~19M     | no                                  | ~$38                              |

\* Upstash's numbers at the time of writing; check upstash.com/pricing (also the per-second
request limit of each plan) before a launch.

**Switch Upstash to pay-as-you-go before the first moment expected to exceed ~20,000
visitors**, or as soon as the dashboard shows more than ~60% of the monthly free allowance used.
On the free plan, going over makes Redis refuse commands: events are then dropped (fail open),
shares keep working, the sign-in lockout (Module 2) would also stop working.

## Load test (staging only)

`scripts/load/events.js` (k6): 200 events/second for 2 minutes, one event per request.

```bash
# 1. On the staging/preview deployment set LOAD_TEST_TOKEN (≥ 16 random characters).
# 2. Have one mobilisation live there and use its slug.
k6 run -e BASE_URL=https://<preview>.vercel.app -e SLUG=<slug> \
       -e LOAD_TEST_TOKEN=<token> scripts/load/events.js
```

24,000 requests ≈ 190K Redis commands (about 40% of a free month): run it on a separate Upstash
database for staging, or on pay-as-you-go. Pass criteria: < 1% failed, p95 < 300 ms, all
`202`. Then check the Upstash console and that the rows arrived in Postgres (≤ 5 minutes after
the test, via the reconcile job).

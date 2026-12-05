# Load test report

**Status: not run yet.** Module 12 asks for `/api/v1/current` at 2,000 req/s for 5 minutes and
events at 1,000/s against staging. Neither has been run, because there is no staging deployment
yet (docs/deploy.md) and the development machine's connection can't produce that much traffic.
Below: how to run them, what we expect from reading the code and from the numbers we did
measure, and what to write down. **Fill in the "Results" tables after the first staging run and
before the first big moment.**

## How to run

From a cloud VM near the expected users (4+ vCPU), or with k6 Cloud (`k6 cloud run …`). The
scripts refuse URLs that look like production.

```bash
# 0. Staging deployed, one mobilisation live there (note its slug), a separate Upstash database
#    for staging on pay-as-you-go (the events test uses ~2.4M commands), LOAD_TEST_TOKEN set on
#    the staging deployment (≥ 16 random characters; it lifts the per-IP event limit).

# 1. Small runs first (both scripts take RATE and DURATION).
k6 run -e BASE_URL=https://<staging> -e RATE=200 -e DURATION=1m scripts/load/current.js
k6 run -e BASE_URL=https://<staging> -e SLUG=<slug> -e LOAD_TEST_TOKEN=… \
       -e RATE=100 -e DURATION=1m scripts/load/events.js

# 2. The Module 12 targets.
k6 run -e BASE_URL=https://<staging> scripts/load/current.js                 # 2,000/s, 5 min
k6 run -e BASE_URL=https://<staging> -e SLUG=<slug> -e LOAD_TEST_TOKEN=… \
       -e RATE=1000 -e DURATION=5m scripts/load/events.js                     # 1,000/s, 5 min
```

Keep open while it runs: Vercel → Observability (invocations, errors, duration), Neon →
Monitoring (CPU, connections), Upstash → database → usage (commands/s, errors).

Pass criteria (also the k6 thresholds):

| Test         | Failed requests | Latency                                         | Other                                                 |
| ------------ | --------------- | ----------------------------------------------- | ----------------------------------------------------- |
| `current.js` | < 1%            | p95 < 500 ms overall; p95 < 150 ms for CDN hits | `cache_hits` ≫ `cache_misses`                         |
| `events.js`  | < 1%            | p95 < 300 ms                                    | all `202`; every event in Postgres within ~10 minutes |

## What we expect

### `/current` at 2,000 req/s

- **95% of requests** carry `?locale=&region=` and are answered by Vercel's CDN
  (`s-maxage=30, stale-while-revalidate=30`, docs/public-api.md). Each CDN location asks the
  function about once every 30 s, so function calls stay in the tens per minute.
- **5% (`PRIVATE_SHARE`, ≈ 100 req/s)** have no query, so they are `private, no-store` and reach
  a function every time. Those read Next's data cache (30 s) rather than Postgres, so Neon
  should see almost nothing; the cost is function invocations. **The share page must always
  send `locale` and `region`** to keep this share near zero.
- **Weak spot: the go-live second.** The go-live job purges the cache tags with `expire: 0`,
  so every CDN location and every warm function misses at the same moment. Expect a short
  burst of database queries (one per function instance, not one per request) and higher p95
  for a few seconds. The test runs on a steady state, so it won't show this: watch Neon
  connections at the first real go-live, and run the test across a go-live on staging
  (schedule one 2 minutes into the run) to see it.

### Events at 1,000/s

- **Requests:** each answers `202` after validation and does its work in `after()`: one Redis
  pipeline of 7–9 commands per event (docs/events.md), so about **8,000 Redis commands/s** and
  **≈ 2.4M commands** for the run (≈ $5 on pay-as-you-go at the documented price; far over
  the free plan, which also has a per-second limit). **Check the Upstash plan's commands/second
  limit before the run**; if it's lower than ~8,000/s that is the first thing to break, and
  events then fail open (dropped, logged, sharing unaffected).
- **Flush capacity (read from the code, not measured):** the request that takes the 30-second
  flush lock drains up to 20 batches × 1,000 events (or 20 s), and the lock is not released
  afterwards. So Postgres receives **at most ~20,000 events per 30 s ≈ 670/s**. At a steady
  1,000/s the Redis queue grows by ~330/s: about **100,000 events** waiting after 5 minutes
  (≈ 30 MB of Redis), drained within a few minutes after the load stops (the request path and
  the 5-minute reconcile both flush). Stats stay correct meanwhile, because they add the queued
  events (docs/stats.md). Nothing is lost unless Redis runs out of memory.
  - If the run confirms this and real moments come close, the fix is small: release the lock
    early when a drain stops with events left (so the next request keeps draining), or raise
    the batch count. Not changed now, to keep Module 9's tested behaviour until a measurement
    says it matters.
- **Postgres:** `createMany` of 1,000 rows per batch; a few such inserts per second is light
  work for Neon. Connections: one per busy function instance via the pooler.
- **Function time:** the flushing request holds its function up to ~20 s (`maxDuration` 30 s).
  That is one function every 30 s, not per request.

## Numbers measured so far (development, not load)

| What                                                       | Result                         | Where          |
| ---------------------------------------------------------- | ------------------------------ | -------------- |
| Stats query, 9,981 events + 500 queued, Postgres execution | 37 ms (EXPLAIN ANALYZE)        | docs/stats.md  |
| Same, wall time from the dev machine                       | median 315 ms (mostly network) | docs/stats.md  |
| Redis commands per visit / share / batch of 20             | 7 / 9 / 9 (checked by tests)   | docs/events.md |

## Results (to fill in)

| Date | Test       | Rate × duration | Requests | Failed | p50 | p95 | p99 | CDN hit % | Notes                           |
| ---- | ---------- | --------------- | -------- | ------ | --- | --- | --- | --------- | ------------------------------- |
|      | current.js | 2,000/s × 5 m   |          |        |     |     |     |           |                                 |
|      | events.js  | 1,000/s × 5 m   |          |        |     |     |     | –         | queue peak: …, drained after: … |

Also record: peak function concurrency (Vercel), peak Neon connections and CPU, peak Upstash
commands/s and any throttling, Sentry issues during the run, and the cost of the run.

## Bottlenecks to watch, in the order we expect to meet them

1. Upstash per-second command limit and monthly allowance (events). Upgrade before the moment.
   Several of the 7–9 commands per event update counters nothing reads any more (open question
   in PROGRESS.md); removing them would cut the Redis load per event substantially.
2. Event flush rate (~670/s into Postgres, see above). Delays saving, not counting.
3. Cloudinary bandwidth (images, not tested here): switch to R2 for big moments (runbook).
4. The go-live burst of cache misses (Neon connections).
5. Shared mobile IPs hitting the per-IP event limit (counting only; open question in PROGRESS.md).

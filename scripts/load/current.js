/**
 * k6 load test: GET /api/v1/current at 2,000 requests/s for 5 minutes against STAGING.
 *
 *   k6 run -e BASE_URL=https://<preview>.vercel.app scripts/load/current.js
 *   k6 run -e BASE_URL=… -e RATE=500 -e DURATION=1m scripts/load/current.js   # a smaller run first
 *
 * What it shows: whether the CDN answers (x-vercel-cache HIT), how many requests reach a
 * function (MISS/STALE), and latency. With ?locale=&region= on every URL the responses are
 * public and cacheable (D58); a share of requests without them (PRIVATE_SHARE, default 5%)
 * exercises the uncached path the way some real visitors will.
 *
 * One machine rarely sustains 2,000 req/s with HTTPS: run it from a cloud VM near the users,
 * or with k6 Cloud (`k6 cloud run …`). Watch: Vercel → Observability (function invocations,
 * errors), Neon → Monitoring (connections, CPU), Upstash → usage.
 */
import http from 'k6/http';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL;
const RATE = Number(__ENV.RATE || 2000);
const DURATION = __ENV.DURATION || '5m';
const PRIVATE_SHARE = Number(__ENV.PRIVATE_SHARE || 0.05);
if (!BASE_URL) throw new Error('Set BASE_URL (a staging/preview deployment).');
if (/rooftop|jesusontherooftop/i.test(BASE_URL) && !/preview|staging|vercel\.app/i.test(BASE_URL)) {
  throw new Error('This looks like production. Point BASE_URL at a staging/preview deployment.');
}

export const options = {
  scenarios: {
    current: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.max(200, RATE / 4),
      maxVUs: Math.max(1000, RATE),
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    cache_hit_duration: ['p(95)<150'],
    http_req_duration: ['p(95)<500'],
    checks: ['rate>0.99'],
  },
};

const cacheHits = new Counter('cache_hits');
const cacheMisses = new Counter('cache_misses');
const cacheHitDuration = new Trend('cache_hit_duration', true);

// A realistic spread of audiences: a few locale/region pairs dominate.
const AUDIENCES = [
  ['en', 'NG'],
  ['en', 'NG'],
  ['en', 'NG'],
  ['en', 'GH'],
  ['en', 'KE'],
  ['en', 'GB'],
  ['en', 'US'],
  ['fr', 'CI'],
  ['pt-BR', 'BR'],
  ['en', 'ZA'],
];

export default function getCurrent() {
  const [locale, region] = AUDIENCES[Math.floor(Math.random() * AUDIENCES.length)];
  const url =
    Math.random() < PRIVATE_SHARE
      ? `${BASE_URL}/api/v1/current`
      : `${BASE_URL}/api/v1/current?locale=${locale}&region=${region}`;
  const res = http.get(url, {
    headers: { 'accept-language': `${locale},en;q=0.8` },
    tags: { name: 'current' },
  });
  const cache = (res.headers['X-Vercel-Cache'] || '').toLowerCase();
  if (cache === 'hit' || cache === 'stale') {
    cacheHits.add(1);
    cacheHitDuration.add(res.timings.duration);
  } else cacheMisses.add(1);
  check(res, {
    'status is 200': (x) => x.status === 200,
    'has a body': (x) => (x.body || '').length > 2,
  });
}

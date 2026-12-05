/**
 * k6 load test: 200 events per second for 2 minutes against STAGING (never production).
 *
 *   k6 run -e BASE_URL=https://<preview>.vercel.app -e SLUG=<a live mobilisation slug> \
 *          -e LOAD_TEST_TOKEN=<same value as the deployment's LOAD_TEST_TOKEN> scripts/load/events.js
 *
 * - One event per request (the worst case for Redis commands; the real page batches).
 * - Mix: 50% visits, 40% shares, 10% other taps; a pool of 5,000 fake devices.
 * - LOAD_TEST_TOKEN lets one machine past the 60/min per-IP limit; it is ignored when
 *   VERCEL_ENV=production. Without it, expect mostly 429s (which proves the limit works).
 * - Afterwards: Upstash console (commands used), and check the rows arrived:
 *     select count(*) from visit_events where created_at > now() - interval '10 minutes';
 */
import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL;
const SLUG = __ENV.SLUG;
const TOKEN = __ENV.LOAD_TEST_TOKEN || '';
const RATE = Number(__ENV.RATE || 200);
const DURATION = __ENV.DURATION || '2m';
if (!BASE_URL || !SLUG) throw new Error('Set BASE_URL and SLUG (see the header of this file).');
if (/rooftop|jesusontherooftop/i.test(BASE_URL) && !/preview|staging|vercel\.app/i.test(BASE_URL)) {
  throw new Error('This looks like production. Point BASE_URL at a staging/preview deployment.');
}

export const options = {
  scenarios: {
    events: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.max(100, RATE / 2),
      maxVUs: Math.max(400, RATE * 2),
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<300'],
    checks: ['rate>0.99'],
  },
};

const PLATFORMS = ['whatsapp', 'facebook', 'instagram', 'tiktok'];
const hex = (n) =>
  Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
const device = () => {
  const n = Math.floor(Math.random() * 5000)
    .toString(16)
    .padStart(12, '0');
  return `00000000-0000-4000-8000-${n}`;
};
const pick = (list) => list[Math.floor(Math.random() * list.length)];

export default function sendEvent() {
  const r = Math.random();
  let path;
  let body;
  if (r < 0.5) {
    path = '/api/v1/events/visit';
    body = {
      slug: SLUG,
      locale: 'en',
      anonDeviceId: device(),
      referrer: 'https://l.facebook.com/' + hex(8),
    };
  } else if (r < 0.9) {
    path = '/api/v1/events/share';
    body = {
      slug: SLUG,
      locale: 'en',
      platformKey: pick(PLATFORMS),
      method: pick(['native-file', 'native-file', 'web-intent', 'download-open']),
      outcome: pick(['started', 'started', 'started', 'fallback', 'failed']),
      anonDeviceId: device(),
    };
  } else {
    path = '/api/v1/events/share';
    body = {
      type: pick(['download', 'copy_caption', 'cta_click']),
      slug: SLUG,
      anonDeviceId: device(),
    };
  }
  const res = http.post(`${BASE_URL}${path}`, JSON.stringify(body), {
    headers: { 'content-type': 'text/plain;charset=UTF-8', 'x-load-test-token': TOKEN },
  });
  check(res, { 'status is 202': (x) => x.status === 202 });
}

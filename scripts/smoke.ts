/**
 * End-to-end smoke test of a deployment (Module 12 acceptance):
 *   create campaign → upload image → create mobilisation → submit → approve → goes live on
 *   time → events counted → stats visible → unpublish → gone from the public API.
 * Plus: health, OpenAPI, security headers, X-Request-Id.
 *
 *   SMOKE_COOKIE='<Cookie header of a signed-in super admin>' \
 *     pnpm smoke https://<deployment> [--go-live-in 3] [--yes-production]
 *
 * SMOKE_COOKIE: sign in to the admin (with 2FA) in a browser, then copy the request's Cookie
 * header from the developer tools (Network tab). It is only sent to the given deployment and
 * never printed. Everything created is named "smoke-<time>"; the mobilisation ends unpublished
 * and the campaign archived (unpublished mobilisations can't be deleted, by design). Its events
 * use device ids starting "50ce0000-" so they can be told apart.
 *
 * Without --yes-production it refuses a URL that isn't a preview/staging/localhost address.
 * It also works against `pnpm dev` (QStash can't call localhost, but going live is computed
 * from the time, so the public API still shows it on time).
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { deflateSync } from 'node:zlib';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'go-live-in': { type: 'string', default: '3' },
    'yes-production': { type: 'boolean', default: false },
  },
});

const base = (positionals[0] ?? '').replace(/\/+$/, '');
const cookie = process.env.SMOKE_COOKIE?.trim();
const goLiveInMinutes = Number(values['go-live-in']);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let step = 0;
const started = Date.now();
const say = (msg: string) =>
  console.log(
    `${String(++step).padStart(2)}. ${msg} (${((Date.now() - started) / 1000).toFixed(0)} s)`,
  );
const fail = (msg: string): never => {
  throw new Error(msg);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(
  method: string,
  path: string,
  opts: { body?: unknown; admin?: boolean; expect?: number } = {},
): Promise<{ status: number; body: Json; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.admin !== false && path.startsWith('/api/v1/admin')) headers.cookie = cookie!;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    redirect: 'manual',
  });
  const text = await res.text();
  let body: Json = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { text: text.slice(0, 200) };
  }
  if (opts.expect !== undefined && res.status !== opts.expect) {
    fail(
      `${method} ${path} → ${res.status} (expected ${opts.expect}), request ${res.headers.get('x-request-id')}: ${JSON.stringify(body).slice(0, 400)}`,
    );
  }
  return { status: res.status, body, headers: res.headers };
}

/** A plain 1200×1200 PNG (above the 1080 px minimum), made without any image library. */
function testPng(): Buffer {
  const size = 1200;
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) row.set([31, (78 + (x / size) * 100) | 0, 140], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function main() {
  if (!/^https?:\/\//.test(base)) fail('Usage: SMOKE_COOKIE=… pnpm smoke https://<deployment>');
  if (!cookie) fail('Set SMOKE_COOKIE to the Cookie header of a signed-in super admin.');
  const safe = /localhost|127\.0\.0\.1|preview|staging|vercel\.app/i.test(base);
  if (!safe && !values['yes-production']) {
    fail('This looks like production. Add --yes-production to run the smoke test there.');
  }
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);

  // 1. Basics
  const health = await call('GET', '/api/v1/health', { expect: 200 });
  for (const h of ['x-request-id', 'x-content-type-options', 'referrer-policy']) {
    if (!health.headers.get(h)) fail(`Missing header ${h} on /health`);
  }
  if (base.startsWith('https://') && !health.headers.get('strict-transport-security')) {
    fail('Missing Strict-Transport-Security');
  }
  const spec = await call('GET', '/api/v1/openapi.json', { expect: 200 });
  say(
    `health ${health.body.version}, OpenAPI ${Object.keys(spec.body.paths ?? {}).length} paths, security headers present`,
  );

  const me = await call('GET', '/api/v1/admin/me', { expect: 200 });
  const roles: string[] = (me.body.roles ?? []).map((r: Json) => r.role);
  if (!roles.includes('super_admin')) fail('SMOKE_COOKIE must belong to a super admin.');
  say('signed in as a super admin with 2FA');

  // 2. Campaign
  const campaign = await call('POST', '/api/v1/admin/campaigns', {
    body: { name: `Smoke test ${stamp}`, slug: `smoke-${stamp}` },
    expect: 201,
  });
  say(`campaign ${campaign.body.slug}`);

  // 3. Upload straight to Cloudinary, then register it
  const params = await call('POST', '/api/v1/admin/uploads', { body: {}, expect: 200 });
  const form = new FormData();
  for (const [k, v] of Object.entries(params.body.fields as Record<string, string>))
    form.append(k, v);
  form.append('file', new Blob([new Uint8Array(testPng())], { type: 'image/png' }), 'smoke.png');
  const up = await fetch(params.body.uploadUrl, { method: 'POST', body: form });
  if (!up.ok) fail(`Cloudinary upload failed: ${up.status} ${(await up.text()).slice(0, 300)}`);
  const asset = await call('POST', '/api/v1/admin/uploads/complete', {
    body: { publicId: params.body.publicId },
    expect: 201,
  });
  say(`image uploaded and registered (asset ${asset.body.id})`);

  // 4. Mobilisation with its default variant, image, caption and alt text
  const goLiveAt = new Date(Math.ceil((Date.now() + goLiveInMinutes * 60_000) / 1000) * 1000);
  const slug = `smoke-${stamp}`;
  const created = await call('POST', '/api/v1/admin/mobilisations', {
    body: {
      title: `Smoke test ${stamp}`,
      slug,
      campaignId: campaign.body.id,
      goLiveAt: goLiveAt.toISOString(),
      endsAt: new Date(goLiveAt.getTime() + 30 * 60_000).toISOString(),
      variant: {
        locale: 'en',
        caption: 'Smoke test: please ignore.',
        altText: 'A blue test square.',
      },
    },
    expect: 201,
  });
  const mobId: string = created.body.id;
  const variantId: string =
    created.body.variants?.find((v: Json) => v.isDefault)?.id ?? created.body.variants?.[0]?.id;
  if (!variantId) fail('No default variant in the create response.');
  await call('PUT', `/api/v1/admin/mobilisations/${mobId}/variants/${variantId}/media`, {
    body: { items: [{ type: 'image', assetId: asset.body.id }] },
    expect: 200,
  });
  say(`mobilisation ${slug}, going live at ${goLiveAt.toISOString()}`);

  // 5. Approval
  await call('POST', `/api/v1/admin/mobilisations/${mobId}/submit`, { body: {}, expect: 200 });
  const approved = await call('POST', `/api/v1/admin/mobilisations/${mobId}/approve`, {
    body: {},
    expect: 200,
  });
  say(`submitted and approved (status ${approved.body.status})`);

  // 6. Goes live on time
  for (;;) {
    const res = await call('GET', `/api/v1/mobilisations/${slug}?locale=en`);
    if (res.status === 200 && res.body.state === 'live') {
      const late = (Date.now() - goLiveAt.getTime()) / 1000;
      if (late > 90) fail(`Went live ${late.toFixed(0)} s late.`);
      say(`live on the public API ${Math.max(0, late).toFixed(0)} s after go-live`);
      break;
    }
    if (Date.now() > goLiveAt.getTime() + 120_000) {
      fail(
        `Not live 2 minutes after go-live (last answer ${res.status} ${JSON.stringify(res.body).slice(0, 200)}).`,
      );
    }
    await sleep(5_000);
  }
  const admin = await call('GET', `/api/v1/admin/mobilisations/${mobId}`, { expect: 200 });
  say(
    `admin status: ${admin.body.status} (QStash go-live job ${admin.body.status === 'live' ? 'ran' : 'not run yet; reconcile will fix it'})`,
  );

  // 7. Events
  const device = () => `50ce0000-0000-4000-8000-${randomUUID().slice(-12)}`;
  const devices = [device(), device(), device()];
  const visits = await call('POST', '/api/v1/events/visit', {
    body: devices.map((anonDeviceId) => ({ slug, locale: 'en', anonDeviceId })),
    expect: 202,
  });
  const shares = await call('POST', '/api/v1/events/share', {
    body: [
      {
        slug,
        locale: 'en',
        anonDeviceId: devices[0],
        platformKey: 'whatsapp',
        method: 'native-file',
        outcome: 'started',
      },
      {
        slug,
        locale: 'en',
        anonDeviceId: devices[1],
        platformKey: 'facebook',
        method: 'web-intent',
        outcome: 'fallback',
      },
    ],
    expect: 202,
  });
  say(`events accepted: ${visits.body.accepted} visits, ${shares.body.accepted} shares`);

  // 8. Stats (near real time: the Redis queue is counted before it is flushed)
  for (let i = 0; ; i++) {
    const stats = await call('GET', `/api/v1/admin/mobilisations/${mobId}/stats?interval=1m`, {
      expect: 200,
    });
    const t = stats.body.totals;
    if (t.visits >= 3 && t.shareTaps >= 2) {
      say(
        `stats: ${t.visits} visits, ${t.uniqueVisitors} unique, ${t.shareTaps} share taps, share rate ${t.shareRate}`,
      );
      break;
    }
    if (i >= 12) fail(`Stats did not show the events after a minute: ${JSON.stringify(t)}`);
    await sleep(5_000); // the response is cached for 15 s
  }

  // 9. Unpublish
  await call('POST', `/api/v1/admin/mobilisations/${mobId}/unpublish`, {
    body: { reason: 'Smoke test finished.' },
    expect: 200,
  });
  for (let i = 0; ; i++) {
    const res = await call('GET', `/api/v1/mobilisations/${slug}?locale=en`);
    if (res.status === 404) {
      say('unpublished: gone from the public API');
      break;
    }
    if (i >= 18) fail('Still public 90 s after unpublishing.');
    await sleep(5_000);
  }

  await call('POST', `/api/v1/admin/campaigns/${campaign.body.id}/archive`, {
    body: {},
    expect: 200,
  });
  say(`done; campaign archived. Total ${((Date.now() - started) / 1000).toFixed(0)} s.`);
}

main().catch((error: unknown) => {
  console.error(
    `\nSMOKE TEST FAILED at step ${step + 1}: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});

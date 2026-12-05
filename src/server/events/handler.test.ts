import { describe, expect, it, vi } from 'vitest';
import { eventsHandler, requestFacts, type EventHandlerDeps } from './handler';
import { createLimiter, ipKey } from './rate-limit';

vi.mock('next/server', () => ({ after: () => undefined }));

const anon = '7f1c2a4e-9b1d-4c3e-8f00-123456789abc';
const share = {
  slug: 'mlr-day-1',
  platformKey: 'whatsapp',
  method: 'native-file',
  outcome: 'started',
  anonDeviceId: anon,
};

function setup(allowed = true) {
  const tasks: (() => Promise<unknown>)[] = [];
  const ingest = vi.fn(async () => ({ recorded: 1, dropped: 0 }));
  const deps: EventHandlerDeps = {
    limiter: () => ({ allow: async () => allowed }),
    ingest: ingest as unknown as EventHandlerDeps['ingest'],
    after: (t) => void tasks.push(t),
  };
  return { deps, tasks, ingest };
}

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request('http://localhost/api/v1/events/share', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });

describe('event endpoints', () => {
  it('202 at once; the work is deferred to after()', async () => {
    const { deps, tasks, ingest } = setup();
    const res = await eventsHandler('share', deps)(post(JSON.stringify(share)));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: 1 });
    expect(ingest).not.toHaveBeenCalled();
    await tasks[0]!();
    expect(ingest).toHaveBeenCalledWith(
      'share',
      [expect.objectContaining({ type: 'share' })],
      expect.any(Object),
    );
  });

  it('accepts navigator.sendBeacon bodies (text/plain)', async () => {
    const { deps } = setup();
    const res = await eventsHandler(
      'visit',
      deps,
    )(
      post(JSON.stringify([{ anonDeviceId: anon }, { slug: 'x-1', anonDeviceId: anon }]), {
        'content-type': 'text/plain;charset=UTF-8',
      }),
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: 2 });
  });

  it('partly invalid batch: 202 for the valid ones, the rest listed', async () => {
    const { deps } = setup();
    const res = await eventsHandler(
      'share',
      deps,
    )(post(JSON.stringify([share, { ...share, outcome: '?' }])));
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ accepted: 1, rejected: [{ path: '1.outcome' }] });
  });

  it.each([
    ['not JSON', 'nope', 400, 'INVALID_JSON'],
    ['nothing valid', JSON.stringify({ ...share, method: 'x' }), 400, 'VALIDATION_ERROR'],
    ['too many', JSON.stringify(Array(21).fill(share)), 400, 'VALIDATION_ERROR'],
    ['too large', JSON.stringify({ ...share, junk: 'x'.repeat(40_000) }), 413, 'PAYLOAD_TOO_LARGE'],
  ])('%s → %i', async (_, body, status, code) => {
    const { deps, tasks } = setup();
    const res = await eventsHandler('share', deps)(post(body));
    expect(res.status).toBe(status);
    expect((await res.json()).error.code).toBe(code);
    expect(tasks).toHaveLength(0);
  });

  it('over the rate limit: 429 with Retry-After, nothing logged, nothing processed', async () => {
    const { deps, tasks } = setup(false);
    const spy = vi.spyOn(console, 'error');
    const res = await eventsHandler('share', deps)(post(JSON.stringify(share)));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
    expect(tasks).toHaveLength(0);
    expect(spy).not.toHaveBeenCalled();
  });

  it('request facts: country from the geo header, device from the User-Agent; nothing else', () => {
    const facts = requestFacts(
      new Request('http://x', {
        headers: {
          'x-vercel-ip-country': 'ng',
          'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Instagram 335.0',
          'x-forwarded-for': '102.89.1.1',
        },
      }),
      new Date(0),
    );
    expect(facts).toEqual({
      now: new Date(0),
      countryCode: 'NG',
      deviceType: 'phone',
      osFamily: 'iOS',
      inApp: true,
    });
  });
});

describe('rate limiter wrapper', () => {
  const req = (h: Record<string, string>) => new Request('http://x', { headers: h });
  const opts = { secret: 's'.repeat(32), production: false, bypassToken: 'load-test-token-123' };

  it('keys on a hash of the IP, never the IP itself', async () => {
    const seen: string[] = [];
    const l = createLimiter(async (k) => (seen.push(k), true), opts);
    await l.allow(req({ 'x-forwarded-for': '102.89.1.1, 10.0.0.1' }));
    expect(seen).toEqual([ipKey('102.89.1.1', opts.secret)]);
    expect(seen[0]).not.toContain('102');
  });

  it('fails open when Redis errors', async () => {
    const l = createLimiter(async () => {
      throw new Error('down');
    }, opts);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await l.allow(req({ 'x-forwarded-for': '1.2.3.4' }))).toBe(true);
  });

  it('load-test token bypasses, but never in production', async () => {
    const deny = async () => false;
    const h = { 'x-forwarded-for': '1.2.3.4', 'x-load-test-token': opts.bypassToken };
    expect(await createLimiter(deny, opts).allow(req(h))).toBe(true);
    expect(await createLimiter(deny, { ...opts, production: true }).allow(req(h))).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { commandCount } from './store';
import {
  buildTaps,
  buildVisits,
  referrerDomain,
  toOps,
  type EventTarget,
  type IngestDeps,
  type RequestFacts,
} from './ingest';
import { createMemoryEventStore } from '@/lib/testing/event-store';
import type { ShareEventInput } from './schemas';

const now = new Date('2026-12-24T18:07:30.000Z');
const anon = '7f1c2a4e-9b1d-4c3e-8f00-123456789abc';
const facts: RequestFacts = {
  now,
  countryCode: 'NG',
  deviceType: 'phone',
  osFamily: 'Android',
  inApp: false,
};

const target = (
  slug: string,
  status: EventTarget['status'],
  startMin: number,
  endMin: number | null = null,
): EventTarget => ({
  id: `id-${slug}`,
  slug,
  campaignId: 'camp-1',
  status,
  goLiveAt: new Date(now.getTime() + startMin * 60_000),
  endsAt: endMin === null ? null : new Date(now.getTime() + endMin * 60_000),
  variants: [
    { id: `v-${slug}-en`, locale: 'en', regionCode: null },
    { id: `v-${slug}-fr-ci`, locale: 'fr', regionCode: 'CI' },
  ],
});
const targets = [
  target('live', 'live', -10),
  target('soon', 'scheduled', 30),
  target('ended', 'ended', -120, -60),
  target('pulled', 'unpublished', -10),
  target('draft', 'draft', -10),
];
const deps: IngestDeps = {
  target: async (slug) => targets.find((t) => t.slug === slug) ?? null,
  enabledPlatforms: async () => new Set(['whatsapp', 'facebook']),
  store: createMemoryEventStore(),
  prefix: '',
};
const tap = (slug: string, extra: Partial<ShareEventInput> = {}) =>
  ({
    type: 'share',
    slug,
    platformKey: 'whatsapp',
    method: 'native-file',
    outcome: 'started',
    anonDeviceId: anon,
    ...extra,
  }) as ShareEventInput;

describe('drop rules', () => {
  it('visits: live, upcoming and past kept with the state; hidden and unknown dropped; no slug = none', async () => {
    const rows = await buildVisits(
      ['live', 'soon', 'ended', 'pulled', 'draft', 'nope', undefined].map((slug) => ({
        slug,
        anonDeviceId: anon,
      })),
      facts,
      deps,
    );
    expect(rows.map((r) => r.k === 'visit' && [r.d.mobilisationId, r.d.state])).toEqual([
      ['id-live', 'live'],
      ['id-soon', 'upcoming'],
      ['id-ended', 'past'],
      [null, 'none'],
    ]);
  });

  it('shares and taps: only live or past content, only enabled platforms', async () => {
    const rows = await buildTaps(
      [
        tap('live'),
        tap('ended'),
        tap('soon'),
        tap('pulled'),
        tap('nope'),
        tap('live', { platformKey: 'myspace' }),
        { type: 'cta_click', slug: 'live', anonDeviceId: anon },
      ],
      facts,
      deps,
    );
    expect(rows.map((r) => [r.k, r.d.mobilisationId])).toEqual([
      ['share', 'id-live'],
      ['share', 'id-ended'],
      ['action', 'id-live'],
    ]);
  });

  it('server facts are added; the variant is resolved from locale + region; ids are v7 UUIDs', async () => {
    const [row] = await buildTaps([tap('live', { locale: 'fr', regionCode: 'CI' })], facts, deps);
    expect(row!.d).toMatchObject({
      campaignId: 'camp-1',
      variantId: 'v-live-fr-ci',
      countryCode: 'NG',
      deviceType: 'phone',
      osFamily: 'Android',
      createdAt: now.toISOString(),
    });
    expect(row!.d.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]/);
    const [unknownVariant] = await buildTaps([tap('live', { locale: 'de' })], facts, deps);
    expect(unknownVariant!.d.variantId).toBeNull();
  });

  it('referrer: domain only', () => {
    expect(referrerDomain('https://l.facebook.com/l.php?u=https%3A%2F%2Fx&h=secret')).toBe(
      'l.facebook.com',
    );
    expect(referrerDomain('android-app://com.whatsapp/')).toBeNull();
    expect(referrerDomain('not a url')).toBeNull();
  });
});

describe('Redis operations', () => {
  it('a batch is grouped: one hash per 5-minute bucket, counters, unique sketches, queue, lock', async () => {
    const rows = await buildTaps(
      [
        tap('live'),
        tap('live', { platformKey: 'facebook', outcome: 'fallback' }),
        tap('live', { outcome: 'failed' }),
        { type: 'download', slug: 'live', platformKey: 'whatsapp', anonDeviceId: anon },
      ],
      facts,
      deps,
    );
    const ops = toOps(rows, now, '', 'tok');
    const bucket = 'stats:id-live:1798135500'; // 18:05:00Z
    expect(Object.fromEntries(ops.hincr.map(([k, f, n]) => [`${k}|${f}`, n]))).toEqual({
      [`${bucket}|shares`]: 2,
      [`${bucket}|shares:whatsapp`]: 1,
      [`${bucket}|shares:facebook`]: 1,
      [`${bucket}|fallback`]: 1,
      [`${bucket}|failed`]: 1,
      [`${bucket}|country:NG`]: 2,
      [`${bucket}|action:download`]: 1,
    });
    expect(ops.pfadd).toEqual([['us:id-live', [anon]]]);
    expect(ops.expire.map(([k]) => k)).toEqual([bucket, 'us:id-live']);
    expect(ops.push?.values).toHaveLength(4);
    expect(ops.lock).toMatchObject({ key: 'events:flush-lock', seconds: 30 });
  });

  it('budget: one visit = 6 commands; a share = 8; 20 shares from one device still 8 + 5 fields', async () => {
    const visit = toOps(
      await buildVisits([{ slug: 'live', anonDeviceId: anon }], facts, deps),
      now,
      '',
      't',
    );
    expect(commandCount(visit)).toBe(6); // HINCRBY, EXPIRE, PFADD, EXPIRE, RPUSH, SET
    const one = toOps(await buildTaps([tap('live')], facts, deps), now, '', 't');
    expect(commandCount(one)).toBe(8); // HINCRBY×3, EXPIRE, PFADD, EXPIRE, RPUSH, SET
    const many = toOps(await buildTaps(Array(20).fill(tap('live')), facts, deps), now, '', 't');
    expect(commandCount(many)).toBe(8);
  });

  it('"none" visits go to Postgres only', async () => {
    const ops = toOps(await buildVisits([{ anonDeviceId: anon }], facts, deps), now, '', 't');
    expect(ops.hincr).toEqual([]);
    expect(ops.push?.values).toHaveLength(1);
  });
});

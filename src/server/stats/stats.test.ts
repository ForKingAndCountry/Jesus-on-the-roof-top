import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '@/lib/testing/event-store';
import { referenceStats } from '@/lib/testing/stats-reference';
import { keys, type QueuedEvent } from '@/server/events/ingest';
import { CSV_COLUMNS, csvCell, csvLine } from './csv';
import { FAKE_DEVICE_PREFIX, generateFakeEvents, mulberry32 } from './fake-events';
import type { RawStats } from './query';
import { statsQuery } from './schemas';
import { PENDING_MAX, ratio, readPending, toBody } from './service';

describe('stats query parameters', () => {
  it('defaults to 5-minute buckets and no window', () => {
    expect(statsQuery.parse({})).toEqual({ interval: '5m' });
  });

  it('accepts the listed intervals only', () => {
    for (const interval of ['1m', '5m', '15m', '1h', '1d']) {
      expect(statsQuery.safeParse({ interval }).success).toBe(true);
    }
    expect(statsQuery.safeParse({ interval: '30s' }).success).toBe(false);
  });

  it('needs ISO times with "from" before "to"', () => {
    const ok = statsQuery.parse({ from: '2026-12-01T10:00:00Z', to: '2026-12-01T12:00:00Z' });
    expect(ok.from).toBeInstanceOf(Date);
    expect(statsQuery.safeParse({ from: 'yesterday' }).success).toBe(false);
    const bad = statsQuery.safeParse({ from: '2026-12-01T12:00:00Z', to: '2026-12-01T10:00:00Z' });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.path).toEqual(['to']);
  });
});

describe('ratios and the response body', () => {
  it('rounds to 4 decimals and gives null when there is nothing to divide by', () => {
    expect(ratio(1, 3)).toBe(0.3333);
    expect(ratio(2, 3)).toBe(0.6667);
    expect(ratio(5, 0)).toBeNull();
    expect(ratio(0, 4)).toBe(0);
  });

  it('builds the totals from the raw counts', () => {
    const raw: RawStats = {
      totals: {
        visits: 10,
        unique_visitors: 8,
        taps: 7,
        successful: 6,
        fallback: 2,
        failed: 1,
        unique_sharers: 4,
        countries: 3,
        median_seconds: 42.345,
        downloads: 2,
        copy_caption: 1,
        cta_click: 0,
      },
      by_platform: [{ platformKey: 'whatsapp', taps: 7, fallback: 2, failed: 1 }],
      by_country: [{ countryCode: 'NG', visits: 10, taps: 7 }],
      timeseries: [{ bucketStart: '2026-12-01T10:00:00+00:00', visits: 10, taps: 7 }],
      buckets_needed: 1,
      per_mobilisation: [],
    };
    const body = toBody(raw);
    expect(body.totals).toEqual({
      visits: 10,
      uniqueVisitors: 8,
      uniqueSharers: 4,
      shareRate: 0.5,
      shareTaps: 7,
      sharesPerSharer: 1.5,
      fallbackRate: 0.3333,
      medianSecondsToFirstShare: 42.3,
      countries: 3,
      actions: { download: 2, copyCaption: 1, ctaClick: 0 },
    });
    expect(body.timeseries[0]!.bucketStart).toBe('2026-12-01T10:00:00.000Z');
  });
});

describe('events still in the Redis queue', () => {
  const t = '2026-12-01T10:00:00.000Z';
  const base = {
    campaignId: null,
    variantId: null,
    countryCode: 'NG',
    deviceType: 'phone' as const,
    osFamily: 'Android',
    anonDeviceId: 'device-1',
    createdAt: t,
  };
  const events: QueuedEvent[] = [
    {
      k: 'visit',
      d: {
        ...base,
        id: 'v1',
        mobilisationId: 'm1',
        state: 'live',
        referrer: null,
        inAppBrowser: false,
      },
    },
    {
      k: 'share',
      d: {
        ...base,
        id: 's1',
        mobilisationId: 'm1',
        platformKey: 'whatsapp',
        method: 'native-file',
        outcome: 'started',
      },
    },
    {
      k: 'action',
      d: { ...base, id: 'a1', mobilisationId: 'm1', type: 'download', platformKey: null },
    },
    {
      k: 'visit',
      d: {
        ...base,
        id: 'v2',
        mobilisationId: 'other',
        state: 'live',
        referrer: null,
        inAppBrowser: false,
      },
    },
  ];

  it('keeps only the asked-for mobilisations and skips malformed lines', async () => {
    const store = createMemoryEventStore();
    await store.pushBack(keys('').queue, [
      ...events.map((e) => JSON.stringify(e)),
      'not json',
      '{}',
    ]);
    const pending = await readPending(['m1'], () => store);
    expect(pending).toEqual({
      visits: [
        {
          id: 'v1',
          mobilisation_id: 'm1',
          created_at: t,
          anon_device_id: 'device-1',
          country_code: 'NG',
        },
      ],
      shares: [
        {
          id: 's1',
          mobilisation_id: 'm1',
          created_at: t,
          anon_device_id: 'device-1',
          country_code: 'NG',
          platform_key: 'whatsapp',
          outcome: 'started',
        },
      ],
      actions: [{ id: 'a1', mobilisation_id: 'm1', created_at: t, type: 'download' }],
    });
  });

  it('reads at most PENDING_MAX lines and does not remove them', async () => {
    const store = createMemoryEventStore();
    const line = JSON.stringify(events[0]);
    await store.pushBack(
      keys('').queue,
      Array.from({ length: PENDING_MAX + 5 }, () => line),
    );
    const pending = await readPending(['m1'], () => store);
    expect(pending!.visits).toHaveLength(PENDING_MAX);
    expect(store.list(keys('').queue)).toHaveLength(PENDING_MAX + 5);
  });

  it('gives null (Postgres only) when Redis is not configured', async () => {
    const missing = () => {
      throw new Error('UPSTASH_REDIS_REST_URL is not set');
    };
    expect(await readPending(['m1'], missing)).toBeNull();
  });

  it('gives null (Postgres only) when Redis is down', async () => {
    const store = createMemoryEventStore();
    store.state.down = true;
    expect(await readPending(['m1'], () => store)).toBeNull();
  });
});

describe('CSV cells', () => {
  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(false)).toBe('false');
    expect(csvCell(new Date('2026-12-01T10:00:00Z'))).toBe('2026-12-01T10:00:00.000Z');
  });

  it('stops spreadsheets running a value as a formula', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-1')).toBe("'-1");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
  });

  it('writes every column in order, with no device id column', () => {
    const line = csvLine({ event: 'visit', country_code: 'NG', in_app_browser: true });
    expect(line.endsWith('\r\n')).toBe(true);
    expect(line.split(',')).toHaveLength(CSV_COLUMNS.length);
    expect(line.startsWith('visit,')).toBe(true);
    expect(CSV_COLUMNS.join(',')).not.toMatch(/device_id|anon|ip|user_agent/);
  });
});

describe('fake events', () => {
  const opts = {
    mobilisations: [
      { id: 'm1', campaignId: 'c1' },
      { id: 'm2', campaignId: 'c1' },
    ],
    start: new Date('2026-12-01T10:00:00Z'),
    devices: 500,
  };
  const strip = (es: QueuedEvent[]) => es.map(({ k, d }) => ({ k, d: { ...d, id: '' } }));

  it('is deterministic for a seed (apart from ids) and different across seeds', () => {
    expect(strip(generateFakeEvents(opts))).toEqual(strip(generateFakeEvents(opts)));
    expect(strip(generateFakeEvents({ ...opts, seed: 7 }))).not.toEqual(
      strip(generateFakeEvents(opts)),
    );
    const [a, b] = [mulberry32(1), mulberry32(1)];
    const seqA = [a(), a(), a()];
    expect(seqA).toEqual([b(), b(), b()]);
    expect(seqA.every((x) => x >= 0 && x < 1)).toBe(true);
  });

  it('marks every device id and gives about 2.4 events per device', () => {
    const events = generateFakeEvents(opts);
    expect(events.every((e) => e.d.anonDeviceId.startsWith(FAKE_DEVICE_PREFIX))).toBe(true);
    expect(events.length / opts.devices).toBeGreaterThan(1.8);
    expect(events.length / opts.devices).toBeLessThan(3);
    expect(new Set(events.map((e) => e.d.id)).size).toBe(events.length);
  });

  it('the JS reference gives sensible numbers on them', () => {
    const ref = referenceStats(generateFakeEvents(opts), ['m1', 'm2'], 300);
    expect(ref.totals.uniqueVisitors).toBeGreaterThan(400);
    expect(ref.totals.shareRate).toBeGreaterThan(0.3);
    expect(ref.totals.shareRate).toBeLessThan(0.6);
    expect(ref.totals.medianSecondsToFirstShare).toBeGreaterThan(0);
    expect(ref.timeseries.reduce((n, b) => n + b.visits, 0)).toBe(ref.totals.visits);
  });
});

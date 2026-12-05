import type { QueuedEvent } from '@/server/events/ingest';

/**
 * An independent, plain-JavaScript calculation of the stats, used by tests to check the SQL.
 * Deliberately written differently (loops and maps, no SQL ideas reused).
 */
export function referenceStats(events: QueuedEvent[], ids: string[], intervalSeconds: number) {
  const wanted = new Set(ids);
  const visits = events.filter(
    (e) => e.k === 'visit' && wanted.has(e.d.mobilisationId!),
  ) as Extract<QueuedEvent, { k: 'visit' }>[];
  const shares = events.filter((e) => e.k === 'share' && wanted.has(e.d.mobilisationId)) as Extract<
    QueuedEvent,
    { k: 'share' }
  >[];
  const actions = events.filter(
    (e) => e.k === 'action' && wanted.has(e.d.mobilisationId),
  ) as Extract<QueuedEvent, { k: 'action' }>[];
  const ok = shares.filter((s) => s.d.outcome !== 'failed');

  const uniq = (xs: string[]) => new Set(xs).size;
  const uniqueVisitors = uniq(visits.map((v) => v.d.anonDeviceId));
  const uniqueSharers = uniq(ok.map((s) => s.d.anonDeviceId));
  const fallback = shares.filter((s) => s.d.outcome === 'fallback').length;
  const r = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 10_000) / 10_000 : null);

  // Median seconds from first visit to first share, per (device, mobilisation).
  const firstVisit = new Map<string, number>();
  for (const v of visits) {
    const k = `${v.d.anonDeviceId}|${v.d.mobilisationId}`;
    const t = Date.parse(v.d.createdAt);
    if (!firstVisit.has(k) || t < firstVisit.get(k)!) firstVisit.set(k, t);
  }
  const firstShare = new Map<string, number>();
  for (const s of ok) {
    const k = `${s.d.anonDeviceId}|${s.d.mobilisationId}`;
    const t = Date.parse(s.d.createdAt);
    if (!firstShare.has(k) || t < firstShare.get(k)!) firstShare.set(k, t);
  }
  const gaps: number[] = [];
  for (const [k, ts] of firstShare) {
    const tv = firstVisit.get(k);
    if (tv !== undefined && ts >= tv) gaps.push((ts - tv) / 1000);
  }
  gaps.sort((a, b) => a - b);
  const median =
    gaps.length === 0
      ? null
      : gaps.length % 2
        ? gaps[(gaps.length - 1) / 2]!
        : (gaps[gaps.length / 2 - 1]! + gaps[gaps.length / 2]!) / 2;

  const countries = new Set(
    [...visits, ...shares].map((e) => e.d.countryCode).filter((c): c is string => c !== null),
  );

  const byPlatform = new Map<
    string,
    { platformKey: string; taps: number; fallback: number; failed: number }
  >();
  for (const s of shares) {
    const p = byPlatform.get(s.d.platformKey) ?? {
      platformKey: s.d.platformKey,
      taps: 0,
      fallback: 0,
      failed: 0,
    };
    p.taps++;
    if (s.d.outcome === 'fallback') p.fallback++;
    if (s.d.outcome === 'failed') p.failed++;
    byPlatform.set(s.d.platformKey, p);
  }
  const byCountry = new Map<
    string | null,
    { countryCode: string | null; visits: number; taps: number }
  >();
  const country = (c: string | null) => {
    if (!byCountry.has(c)) byCountry.set(c, { countryCode: c, visits: 0, taps: 0 });
    return byCountry.get(c)!;
  };
  visits.forEach((v) => country(v.d.countryCode).visits++);
  shares.forEach((s) => country(s.d.countryCode).taps++);

  const bucket = (iso: string) =>
    Math.floor(Date.parse(iso) / 1000 / intervalSeconds) * intervalSeconds;
  const series = new Map<number, { visits: number; taps: number }>();
  const all = [
    ...visits.map((v) => [v.d.createdAt, 'v'] as const),
    ...shares.map((s) => [s.d.createdAt, 's'] as const),
  ];
  if (all.length) {
    const bs = all.map(([t]) => bucket(t));
    for (let b = Math.min(...bs); b <= Math.max(...bs); b += intervalSeconds)
      series.set(b, { visits: 0, taps: 0 });
    for (const [t, kind] of all) {
      const row = series.get(bucket(t))!;
      if (kind === 'v') row.visits++;
      else row.taps++;
    }
  }

  return {
    totals: {
      visits: visits.length,
      uniqueVisitors,
      uniqueSharers,
      shareRate: r(uniqueSharers, uniqueVisitors),
      shareTaps: shares.length,
      sharesPerSharer: r(ok.length, uniqueSharers),
      fallbackRate: r(fallback, ok.length),
      medianSecondsToFirstShare: median === null ? null : Math.round(median * 10) / 10,
      countries: countries.size,
      actions: {
        download: actions.filter((a) => a.d.type === 'download').length,
        copyCaption: actions.filter((a) => a.d.type === 'copy_caption').length,
        ctaClick: actions.filter((a) => a.d.type === 'cta_click').length,
      },
    },
    byPlatform: [...byPlatform.values()].sort(
      (a, b) => b.taps - a.taps || a.platformKey.localeCompare(b.platformKey),
    ),
    byCountry: [...byCountry.values()],
    timeseries: [...series.entries()]
      .sort(([a], [b]) => a - b)
      .map(([b, v]) => ({ bucketStart: new Date(b * 1000).toISOString(), ...v })),
  };
}

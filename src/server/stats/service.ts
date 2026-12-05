import { unstable_cache } from 'next/cache';
import { getDb } from '@/lib/db';
import { notFound, validation } from '@/lib/errors';
import { getRedis } from '@/lib/redis';
import { keys, type QueuedEvent } from '@/server/events/ingest';
import { createUpstashEventStore, type EventStore } from '@/server/events/store';
import {
  runStatsQuery,
  type PendingAction,
  type PendingShare,
  type PendingVisit,
  type RawStats,
} from './query';
import { INTERVALS, MAX_BUCKETS, type StatsQuery } from './schemas';
import { log } from '@/lib/log';

/**
 * Dashboard statistics for a mobilisation or a campaign (definitions in docs/stats.md).
 * Postgres + the events not yet flushed from Redis, so numbers are near real time during a
 * moment. Cached 15 s per (target, interval, window).
 */

export const STATS_CACHE_SECONDS = 15;
/** At most this many queued events are read from Redis per stats request. */
export const PENDING_MAX = 10_000;

export type StatsTotals = {
  visits: number;
  uniqueVisitors: number;
  uniqueSharers: number;
  /** uniqueSharers / uniqueVisitors */
  shareRate: number | null;
  /** All share-button taps, whatever the outcome. */
  shareTaps: number;
  /** Taps that started a share (outcome started or fallback) / uniqueSharers */
  sharesPerSharer: number | null;
  /** fallback / (started + fallback) */
  fallbackRate: number | null;
  medianSecondsToFirstShare: number | null;
  /** Distinct countries seen in visits or shares. */
  countries: number;
  /** Extra (not in the prompt's list): the other taps on the page. */
  actions: { download: number; copyCaption: number; ctaClick: number };
};

export type StatsBody = {
  totals: StatsTotals;
  byPlatform: { platformKey: string; taps: number; fallback: number; failed: number }[];
  byCountry: { countryCode: string | null; visits: number; taps: number }[];
  timeseries: { bucketStart: string; visits: number; taps: number }[];
};

export type StatsMeta = {
  generatedAt: string;
  interval: StatsQuery['interval'];
  from: string | null;
  to: string | null;
  /** Events read from the Redis queue (not yet in Postgres); null = Redis unavailable. */
  pendingIncluded: number | null;
};

export type MobilisationStats = StatsMeta &
  StatsBody & {
    mobilisation: {
      id: string;
      slug: string;
      title: string;
      status: string;
      goLiveAt: string | null;
      endsAt: string | null;
    };
  };

export type CampaignStats = StatsMeta &
  StatsBody & {
    campaign: { id: string; slug: string; name: string };
    perMobilisation: {
      mobilisationId: string;
      slug: string;
      title: string;
      status: string;
      goLiveAt: string | null;
      visits: number;
      uniqueVisitors: number;
      uniqueSharers: number;
      shareTaps: number;
      shareRate: number | null;
    }[];
  };

export type StatsDeps = {
  store: () => EventStore;
  now: () => Date;
  query: typeof runStatsQuery;
  cache: <T>(fn: () => Promise<T>, key: string[]) => Promise<T>;
};

let store: EventStore | undefined;
export const defaultStatsDeps: StatsDeps = {
  store: () => (store ??= createUpstashEventStore(getRedis())),
  now: () => new Date(),
  query: runStatsQuery,
  cache: (fn, key) =>
    unstable_cache(fn, ['stats', ...key], { revalidate: STATS_CACHE_SECONDS, tags: ['stats'] })(),
};

// ───────────────────────────── maths ─────────────────────────────

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;
export const ratio = (a: number, b: number) => (b > 0 ? round(a / b, 4) : null);

export function toBody(raw: RawStats): StatsBody {
  const t = raw.totals;
  return {
    totals: {
      visits: t.visits,
      uniqueVisitors: t.unique_visitors,
      uniqueSharers: t.unique_sharers,
      shareRate: ratio(t.unique_sharers, t.unique_visitors),
      shareTaps: t.taps,
      sharesPerSharer: ratio(t.successful, t.unique_sharers),
      fallbackRate: ratio(t.fallback, t.successful),
      medianSecondsToFirstShare: t.median_seconds === null ? null : round(t.median_seconds, 1),
      countries: t.countries,
      actions: { download: t.downloads, copyCaption: t.copy_caption, ctaClick: t.cta_click },
    },
    byPlatform: raw.by_platform,
    byCountry: raw.by_country,
    timeseries: (raw.timeseries ?? []).map((b) => ({
      bucketStart: new Date(b.bucketStart).toISOString(),
      visits: b.visits,
      taps: b.taps,
    })),
  };
}

// ───────────────────────────── pending (Redis queue) ─────────────────────────────

export type Pending = { visits: PendingVisit[]; shares: PendingShare[]; actions: PendingAction[] };

/** Queued events for these mobilisations, as rows for the SQL. Never throws (null = no Redis). */
export async function readPending(
  ids: readonly string[],
  store: () => EventStore,
): Promise<Pending | null> {
  let raw: string[];
  try {
    raw = await store().peek(keys('').queue, PENDING_MAX);
  } catch (error) {
    log.error('[stats] Redis unavailable; showing Postgres only', error);
    return null;
  }
  const wanted = new Set(ids);
  const pending: Pending = { visits: [], shares: [], actions: [] };
  for (const line of raw) {
    let e: QueuedEvent;
    try {
      e = JSON.parse(line) as QueuedEvent;
    } catch {
      continue;
    }
    const mob = e?.d?.mobilisationId;
    if (!mob || !wanted.has(mob)) continue;
    const base = { id: e.d.id, mobilisation_id: mob, created_at: e.d.createdAt };
    if (e.k === 'visit') {
      pending.visits.push({
        ...base,
        anon_device_id: e.d.anonDeviceId,
        country_code: e.d.countryCode,
      });
    } else if (e.k === 'share') {
      pending.shares.push({
        ...base,
        anon_device_id: e.d.anonDeviceId,
        country_code: e.d.countryCode,
        platform_key: e.d.platformKey,
        outcome: e.d.outcome,
      });
    } else if (e.k === 'action') {
      pending.actions.push({ ...base, type: e.d.type });
    }
  }
  return pending;
}

const countPending = (p: Pending | null) =>
  p ? p.visits.length + p.shares.length + p.actions.length : null;

async function compute(ids: string[], q: StatsQuery, deps: StatsDeps) {
  const pending = ids.length ? await readPending(ids, deps.store) : null;
  const raw = await deps.query({
    mobilisationIds: ids,
    pending: pending ?? { visits: [], shares: [], actions: [] },
    intervalSeconds: INTERVALS[q.interval],
    from: q.from ?? null,
    to: q.to ?? null,
    maxBuckets: MAX_BUCKETS,
  });
  if (raw.timeseries === null) {
    throw validation(
      `Too many points for interval "${q.interval}" (${raw.buckets_needed}; max ${MAX_BUCKETS}). Use a larger interval or a shorter from/to window.`,
      [{ path: 'interval', code: 'too_big', message: 'Use a larger interval.' }],
    );
  }
  const meta: StatsMeta = {
    generatedAt: deps.now().toISOString(),
    interval: q.interval,
    from: q.from?.toISOString() ?? null,
    to: q.to?.toISOString() ?? null,
    pendingIncluded: countPending(pending),
  };
  return { raw, meta };
}

const cacheKey = (kind: string, id: string, q: StatsQuery) => [
  kind,
  id,
  q.interval,
  q.from?.toISOString() ?? '',
  q.to?.toISOString() ?? '',
];

const iso = (d: Date | null) => d?.toISOString() ?? null;

// ───────────────────────────── endpoints ─────────────────────────────

export async function getMobilisationStats(
  id: string,
  q: StatsQuery,
  deps: StatsDeps = defaultStatsDeps,
): Promise<MobilisationStats> {
  const result = await deps.cache(
    async () => {
      const m = await getDb().mobilisation.findUnique({
        where: { id },
        select: { id: true, slug: true, title: true, status: true, goLiveAt: true, endsAt: true },
      });
      if (!m) return null;
      const { raw, meta } = await compute([m.id], q, deps);
      const stats: MobilisationStats = {
        ...meta,
        mobilisation: { ...m, goLiveAt: iso(m.goLiveAt), endsAt: iso(m.endsAt) },
        ...toBody(raw),
      };
      return stats;
    },
    cacheKey('mobilisation', id, q),
  );
  if (!result) throw notFound('Mobilisation');
  return result;
}

export async function getCampaignStats(
  id: string,
  q: StatsQuery,
  deps: StatsDeps = defaultStatsDeps,
): Promise<CampaignStats> {
  const result = await deps.cache(
    async () => {
      const c = await getDb().campaign.findUnique({
        where: { id },
        select: {
          id: true,
          slug: true,
          name: true,
          mobilisations: {
            select: { id: true, slug: true, title: true, status: true, goLiveAt: true },
            orderBy: [{ goLiveAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
          },
        },
      });
      if (!c) return null;
      const { raw, meta } = await compute(
        c.mobilisations.map((m) => m.id),
        q,
        deps,
      );
      const per = new Map(raw.per_mobilisation.map((r) => [r.mobilisationId, r]));
      const stats: CampaignStats = {
        ...meta,
        campaign: { id: c.id, slug: c.slug, name: c.name },
        ...toBody(raw),
        perMobilisation: c.mobilisations.map((m) => {
          const r = per.get(m.id);
          const uv = r?.uniqueVisitors ?? 0;
          const us = r?.uniqueSharers ?? 0;
          return {
            mobilisationId: m.id,
            slug: m.slug,
            title: m.title,
            status: m.status,
            goLiveAt: iso(m.goLiveAt),
            visits: r?.visits ?? 0,
            uniqueVisitors: uv,
            uniqueSharers: us,
            shareTaps: r?.shareTaps ?? 0,
            shareRate: ratio(us, uv),
          };
        }),
      };
      return stats;
    },
    cacheKey('campaign', id, q),
  );
  if (!result) throw notFound('Campaign');
  return result;
}

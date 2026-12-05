import { Prisma } from '@/generated/prisma/client';
import { getDb } from '@/lib/db';

/**
 * The statistics, in ONE SQL statement (one round trip). Rows come from the event tables PLUS
 * the events still waiting in the Redis queue (`pending`), passed in as JSON. A pending event
 * whose id is already in its table is skipped, so an event flushed while we read is never
 * counted twice. Definitions: docs/stats.md.
 */

export type PendingVisit = {
  id: string;
  mobilisation_id: string;
  anon_device_id: string;
  country_code: string | null;
  created_at: string;
};
export type PendingShare = PendingVisit & { platform_key: string; outcome: string };
export type PendingAction = {
  id: string;
  mobilisation_id: string;
  type: string;
  created_at: string;
};

export type StatsQueryInput = {
  mobilisationIds: string[];
  pending: { visits: PendingVisit[]; shares: PendingShare[]; actions: PendingAction[] };
  intervalSeconds: number;
  from: Date | null;
  to: Date | null;
  maxBuckets: number;
};

export type RawTotals = {
  visits: number;
  unique_visitors: number;
  taps: number;
  successful: number;
  fallback: number;
  failed: number;
  unique_sharers: number;
  countries: number;
  median_seconds: number | null;
  downloads: number;
  copy_caption: number;
  cta_click: number;
};

export type RawStats = {
  totals: RawTotals;
  by_platform: { platformKey: string; taps: number; fallback: number; failed: number }[];
  by_country: { countryCode: string | null; visits: number; taps: number }[];
  timeseries: { bucketStart: string; visits: number; taps: number }[] | null;
  buckets_needed: number | null;
  per_mobilisation: {
    mobilisationId: string;
    visits: number;
    uniqueVisitors: number;
    shareTaps: number;
    uniqueSharers: number;
  }[];
};

/** The statement itself (exported so tests can EXPLAIN ANALYZE exactly what runs). */
export function statsSql(input: StatsQueryInput): Prisma.Sql {
  const ids = input.mobilisationIds;
  const sec = input.intervalSeconds;
  const from = input.from;
  const to = input.to;
  const inRange = (col: Prisma.Sql) =>
    Prisma.sql`(${from}::timestamptz is null or ${col} >= ${from}::timestamptz)
           and (${to}::timestamptz is null or ${col} < ${to}::timestamptz)`;
  const bucket = (col: Prisma.Sql) =>
    Prisma.sql`to_timestamp(floor(extract(epoch from ${col}) / ${sec}::int) * ${sec}::int)`;

  return Prisma.sql`
    with
    pv as (
      select * from jsonb_to_recordset(${JSON.stringify(input.pending.visits)}::jsonb)
        as x(id text, mobilisation_id text, anon_device_id text, country_code text, created_at timestamptz)
    ),
    ps as (
      select * from jsonb_to_recordset(${JSON.stringify(input.pending.shares)}::jsonb)
        as x(id text, mobilisation_id text, anon_device_id text, country_code text,
             platform_key text, outcome text, created_at timestamptz)
    ),
    pa as (
      select * from jsonb_to_recordset(${JSON.stringify(input.pending.actions)}::jsonb)
        as x(id text, mobilisation_id text, type text, created_at timestamptz)
    ),
    v as (
      select mobilisation_id, anon_device_id, country_code, created_at
        from visit_events
       where mobilisation_id = any(${ids}::text[]) and ${inRange(Prisma.sql`created_at`)}
      union all
      select mobilisation_id, anon_device_id, country_code, created_at
        from pv
       where mobilisation_id = any(${ids}::text[]) and ${inRange(Prisma.sql`created_at`)}
         and not exists (select 1 from visit_events e where e.id = pv.id)
    ),
    s as (
      select mobilisation_id, anon_device_id, country_code, platform_key, outcome::text as outcome, created_at
        from share_events
       where mobilisation_id = any(${ids}::text[]) and ${inRange(Prisma.sql`created_at`)}
      union all
      select mobilisation_id, anon_device_id, country_code, platform_key, outcome, created_at
        from ps
       where mobilisation_id = any(${ids}::text[]) and ${inRange(Prisma.sql`created_at`)}
         and not exists (select 1 from share_events e where e.id = ps.id)
    ),
    a as (
      select type::text as type from action_events
       where mobilisation_id = any(${ids}::text[]) and ${inRange(Prisma.sql`created_at`)}
      union all
      select type from pa
       where mobilisation_id = any(${ids}::text[]) and ${inRange(Prisma.sql`created_at`)}
         and not exists (select 1 from action_events e where e.id = pa.id)
    ),
    totals as (
      select
        (select count(*) from v)::int as visits,
        (select count(distinct anon_device_id) from v)::int as unique_visitors,
        (select count(*) from s)::int as taps,
        (select count(*) from s where outcome <> 'failed')::int as successful,
        (select count(*) from s where outcome = 'fallback')::int as fallback,
        (select count(*) from s where outcome = 'failed')::int as failed,
        (select count(distinct anon_device_id) from s where outcome <> 'failed')::int as unique_sharers,
        (select count(distinct cc) from (
            select country_code as cc from v union select country_code from s
          ) c where cc is not null)::int as countries,
        (select percentile_cont(0.5) within group (order by extract(epoch from fs.t - fv.t))
           from (select anon_device_id, mobilisation_id, min(created_at) as t from v group by 1, 2) fv
           join (select anon_device_id, mobilisation_id, min(created_at) as t
                   from s where outcome <> 'failed' group by 1, 2) fs
             using (anon_device_id, mobilisation_id)
          where fs.t >= fv.t) as median_seconds,
        (select count(*) from a where type = 'download')::int as downloads,
        (select count(*) from a where type = 'copy_caption')::int as copy_caption,
        (select count(*) from a where type = 'cta_click')::int as cta_click
    ),
    bounds as (
      select coalesce(${from}::timestamptz, min(t)) as lo,
             coalesce(${to}::timestamptz - interval '1 millisecond', max(t)) as hi
        from (select created_at as t from v union all select created_at from s) x
    ),
    buckets as (
      select case when lo is null or hi < lo then 0
                  else (floor(extract(epoch from ${bucket(Prisma.sql`hi`)} - ${bucket(Prisma.sql`lo`)}) / ${sec}::int) + 1)::int
             end as needed,
             lo, hi
        from bounds
    )
    select
      (select row_to_json(totals) from totals) as totals,
      (select coalesce(json_agg(row_to_json(p) order by p.taps desc, p."platformKey"), '[]'::json)
         from (select platform_key as "platformKey", count(*)::int as taps,
                      count(*) filter (where outcome = 'fallback')::int as fallback,
                      count(*) filter (where outcome = 'failed')::int as failed
                 from s group by platform_key) p) as by_platform,
      (select coalesce(json_agg(row_to_json(c) order by c.visits desc, c.taps desc, c."countryCode"), '[]'::json)
         from (select nullif(coalesce(vc.k, sc.k), '') as "countryCode",
                      coalesce(vc.n, 0)::int as visits, coalesce(sc.n, 0)::int as taps
                 from (select coalesce(country_code, '') as k, count(*) as n from v group by 1) vc
                 full join (select coalesce(country_code, '') as k, count(*) as n from s group by 1) sc
                   on vc.k = sc.k) c) as by_country,
      (select needed from buckets) as buckets_needed,
      (select case when (select needed from buckets) > ${input.maxBuckets}::int then null else
         (select coalesce(json_agg(json_build_object(
                   'bucketStart', b.k, 'visits', coalesce(vb.n, 0), 'taps', coalesce(sb.n, 0)) order by b.k), '[]'::json)
            from (select generate_series(${bucket(Prisma.sql`lo`)}, ${bucket(Prisma.sql`hi`)},
                                         make_interval(secs => ${sec}::int)) as k
                    from buckets where needed > 0) b
            left join (select ${bucket(Prisma.sql`created_at`)} as k, count(*)::int as n from v group by 1) vb on vb.k = b.k
            left join (select ${bucket(Prisma.sql`created_at`)} as k, count(*)::int as n from s group by 1) sb on sb.k = b.k)
       end) as timeseries,
      (select coalesce(json_agg(row_to_json(pm)), '[]'::json)
         from (select m.mobilisation_id as "mobilisationId",
                      coalesce(vm.visits, 0)::int as visits, coalesce(vm.uv, 0)::int as "uniqueVisitors",
                      coalesce(sm.taps, 0)::int as "shareTaps", coalesce(sm.us, 0)::int as "uniqueSharers"
                 from unnest(${ids}::text[]) as m(mobilisation_id)
                 left join (select mobilisation_id, count(*) as visits, count(distinct anon_device_id) as uv
                              from v group by 1) vm using (mobilisation_id)
                 left join (select mobilisation_id, count(*) as taps,
                                   count(distinct anon_device_id) filter (where outcome <> 'failed') as us
                              from s group by 1) sm using (mobilisation_id)) pm) as per_mobilisation
  `;
}

export async function runStatsQuery(input: StatsQueryInput): Promise<RawStats> {
  const rows = await getDb().$queryRaw<RawStats[]>(statsSql(input));
  return rows[0]!;
}

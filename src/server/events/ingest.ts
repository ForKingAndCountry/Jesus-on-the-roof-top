import { visibleState } from '@/server/scheduling/isLive';
import { uuidv7 } from '@/lib/uuid';
import type { ActionTapInput, ShareEventInput, ShareTapInput, VisitEventInput } from './schemas';
import type { EventStore, RecordOps } from './store';
import type { DeviceType, OsFamily } from './user-agent';

/**
 * Turns validated events into (1) Redis counters for live stats and (2) rows queued for
 * Postgres, then hands both to the store in one pipeline. Runs AFTER the 202 is sent.
 *
 * Drop rules (the request was already accepted; dropped events are just not counted):
 * - unknown slug, or a mobilisation that isn't public (draft, review, unpublished) → drop;
 * - visits: kept when the page showed it live, upcoming or past; no slug = state "none";
 * - shares and other taps: kept only while live or past (content that can actually be shared);
 * - shares for a platform that isn't enabled → drop.
 */

export type EventTarget = {
  id: string;
  slug: string;
  campaignId: string | null;
  status: Parameters<typeof visibleState>[0]['status'];
  goLiveAt: Date | null;
  endsAt: Date | null;
  variants: { id: string; locale: string; regionCode: string | null }[];
};

/** Server-side facts about the request (never stored: IP, full User-Agent). */
export type RequestFacts = {
  now: Date;
  countryCode: string | null;
  deviceType: DeviceType;
  osFamily: OsFamily | null;
  inApp: boolean;
};

type Common = {
  id: string;
  campaignId: string | null;
  variantId: string | null;
  countryCode: string | null;
  deviceType: DeviceType;
  osFamily: string | null;
  anonDeviceId: string;
  createdAt: string;
};
export type QueuedEvent =
  | {
      k: 'visit';
      d: Common & {
        mobilisationId: string | null;
        state: 'live' | 'upcoming' | 'past' | 'none';
        referrer: string | null;
        inAppBrowser: boolean;
      };
    }
  | {
      k: 'share';
      d: Common & {
        mobilisationId: string;
        platformKey: string;
        method: string;
        outcome: ShareTapInput['outcome'];
      };
    }
  | {
      k: 'action';
      d: Common & {
        mobilisationId: string;
        type: ActionTapInput['type'];
        platformKey: string | null;
      };
    };

export type IngestDeps = {
  target: (slug: string) => Promise<EventTarget | null>;
  enabledPlatforms: () => Promise<Set<string>>;
  store: EventStore;
  /** Key prefix (tests use their own; production ""). */
  prefix: string;
};

export const BUCKET_SECONDS = 300;
export const COUNTER_TTL = 8 * 24 * 3600;
export const UNIQUE_TTL = 30 * 24 * 3600;
export const FLUSH_LOCK_SECONDS = 30;

export const keys = (prefix: string) => ({
  queue: `${prefix}events:queue`,
  lock: `${prefix}events:flush-lock`,
  bucket: (mobId: string, at: Date) =>
    `${prefix}stats:${mobId}:${Math.floor(at.getTime() / 1000 / BUCKET_SECONDS) * BUCKET_SECONDS}`,
  visitors: (mobId: string) => `${prefix}uv:${mobId}`,
  sharers: (mobId: string) => `${prefix}us:${mobId}`,
});

/** "https://l.facebook.com/l.php?u=…" → "l.facebook.com". Anything else → null. */
export function referrerDomain(ref: string | undefined): string | null {
  if (!ref) return null;
  try {
    const url = new URL(ref);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.hostname.toLowerCase().slice(0, 255) || null;
  } catch {
    return null;
  }
}

function variantId(t: EventTarget, locale?: string, regionCode?: string | null): string | null {
  if (!locale) return null;
  const v = t.variants.find(
    (x) => x.locale.toLowerCase() === locale.toLowerCase() && x.regionCode === (regionCode ?? null),
  );
  return v?.id ?? null;
}

function resolver(deps: IngestDeps) {
  const memo = new Map<string, Promise<EventTarget | null>>();
  return (slug: string) => {
    if (!memo.has(slug)) memo.set(slug, deps.target(slug));
    return memo.get(slug)!;
  };
}

export async function buildVisits(
  events: VisitEventInput[],
  facts: RequestFacts,
  deps: IngestDeps,
): Promise<QueuedEvent[]> {
  const target = resolver(deps);
  const out: QueuedEvent[] = [];
  for (const e of events) {
    const common = commonFields(e.anonDeviceId, facts);
    if (!e.slug) {
      out.push({
        k: 'visit',
        d: {
          ...common,
          campaignId: null,
          variantId: null,
          mobilisationId: null,
          state: 'none',
          referrer: referrerDomain(e.referrer),
          inAppBrowser: Boolean(e.inAppBrowser) || facts.inApp,
        },
      });
      continue;
    }
    const t = await target(e.slug);
    if (!t) continue;
    const state = visibleState(t, facts.now);
    if (state === 'hidden') continue;
    out.push({
      k: 'visit',
      d: {
        ...common,
        campaignId: t.campaignId,
        mobilisationId: t.id,
        variantId: variantId(t, e.locale, e.regionCode),
        state,
        referrer: referrerDomain(e.referrer),
        inAppBrowser: Boolean(e.inAppBrowser) || facts.inApp,
      },
    });
  }
  return out;
}

export async function buildTaps(
  events: ShareEventInput[],
  facts: RequestFacts,
  deps: IngestDeps,
): Promise<QueuedEvent[]> {
  const target = resolver(deps);
  const platforms = await deps.enabledPlatforms();
  const out: QueuedEvent[] = [];
  for (const e of events) {
    const t = await target(e.slug);
    if (!t) continue;
    const state = visibleState(t, facts.now);
    if (state !== 'live' && state !== 'past') continue;
    const base = {
      ...commonFields(e.anonDeviceId, facts),
      campaignId: t.campaignId,
      mobilisationId: t.id,
      variantId: variantId(t, e.locale, e.regionCode),
    };
    if (e.type === 'share') {
      if (!platforms.has(e.platformKey)) continue;
      out.push({
        k: 'share',
        d: { ...base, platformKey: e.platformKey, method: e.method, outcome: e.outcome },
      });
    } else {
      out.push({ k: 'action', d: { ...base, type: e.type, platformKey: e.platformKey ?? null } });
    }
  }
  return out;
}

function commonFields(anonDeviceId: string, f: RequestFacts) {
  return {
    id: uuidv7(f.now.getTime()),
    countryCode: f.countryCode,
    deviceType: f.deviceType,
    osFamily: f.osFamily,
    anonDeviceId,
    createdAt: f.now.toISOString(),
  };
}

/**
 * Redis operations for a set of events, grouped so a batch costs about as much as one event:
 *   stats:<mobId>:<bucket5m>  hash  visits | shares | shares:<platform> | fallback | failed |
 *                                   country:<cc> (shares) | action:<type>
 *   uv:<mobId> / us:<mobId>   HyperLogLog of anonDeviceIds (unique visitors / sharers)
 *   events:queue              raw events for Postgres
 */
export function toOps(
  events: QueuedEvent[],
  now: Date,
  prefix: string,
  lockToken: string,
): RecordOps {
  const k = keys(prefix);
  const counts = new Map<string, Map<string, number>>();
  const unique = new Map<string, Set<string>>();
  const inc = (key: string, field: string) => {
    const m = counts.get(key) ?? new Map<string, number>();
    m.set(field, (m.get(field) ?? 0) + 1);
    counts.set(key, m);
  };
  const add = (key: string, member: string) => {
    const s = unique.get(key) ?? new Set<string>();
    s.add(member);
    unique.set(key, s);
  };

  for (const e of events) {
    const mob = e.d.mobilisationId;
    if (!mob) continue; // "none" visits only go to Postgres
    const bucket = k.bucket(mob, now);
    if (e.k === 'visit') {
      inc(bucket, 'visits');
      add(k.visitors(mob), e.d.anonDeviceId);
    } else if (e.k === 'share') {
      if (e.d.outcome === 'failed') {
        inc(bucket, 'failed');
        continue;
      }
      inc(bucket, 'shares');
      inc(bucket, `shares:${e.d.platformKey}`);
      if (e.d.outcome === 'fallback') inc(bucket, 'fallback');
      if (e.d.countryCode) inc(bucket, `country:${e.d.countryCode}`);
      add(k.sharers(mob), e.d.anonDeviceId);
    } else {
      inc(bucket, `action:${e.d.type}`);
    }
  }

  const ops: RecordOps = { hincr: [], expire: [], pfadd: [], push: null, lock: null };
  for (const [key, fields] of counts) {
    for (const [field, by] of fields) ops.hincr.push([key, field, by]);
    ops.expire.push([key, COUNTER_TTL]);
  }
  for (const [key, members] of unique) {
    ops.pfadd.push([key, [...members]]);
    ops.expire.push([key, UNIQUE_TTL]);
  }
  if (events.length) {
    ops.push = { key: k.queue, values: events.map((e) => JSON.stringify(e)) };
    ops.lock = { key: k.lock, token: lockToken, seconds: FLUSH_LOCK_SECONDS };
  }
  return ops;
}

import { getEnv } from '@/lib/env';
import { DEFAULT_LIMIT } from '@/lib/pagination';
import { visibleState } from '@/server/scheduling/isLive';
import type { Settings } from '@/server/settings/service';
import { cachedCampaign, cachedMobilisation, cachedSettings, cachedTimeline } from './cached';
import { publicCacheControl } from './http-cache';
import { effectiveStates, nextTransition, pickCurrent } from './pick';
import { revive, type PublicRecord, type StoredCampaign, type StoredRecord } from './repo';
import { selectVariant } from './select-variant';
import {
  buildPublicResponse,
  serializeMobilisation,
  serializeUpcoming,
  type PublicMobilisation,
  type PublicResponse,
  type PublicUpcoming,
  type SerializeOptions,
} from './serialize';

/**
 * The public API (no sign-in). Every function returns the body AND the Cache-Control to send,
 * because what may be cached, and for how long, depends on the content (see http-cache.ts).
 */

export type PublicDeps = {
  now: () => Date;
  settings: () => Promise<Settings>;
  delivery: () => SerializeOptions['delivery'];
  timeline: () => Promise<StoredRecord[]>;
  mobilisation: (slug: string) => Promise<StoredRecord | null>;
  campaign: (slug: string) => Promise<StoredCampaign | null>;
};

export const defaultPublicDeps: PublicDeps = {
  now: () => new Date(),
  settings: cachedSettings,
  delivery: () => getEnv().MEDIA_DELIVERY,
  timeline: cachedTimeline,
  mobilisation: cachedMobilisation,
  campaign: cachedCampaign,
};

export type Who = { locale: string | null; region: string | null };

export type Result<T> =
  | { kind: 'ok'; body: T; cacheControl: string }
  | { kind: 'redirect'; slug: string; cacheControl: string }
  | { kind: 'not_found'; cacheControl: string };

async function serializeOptions(deps: PublicDeps): Promise<SerializeOptions> {
  const settings = await deps.settings();
  return {
    delivery: deps.delivery(),
    defaultShareWindowMinutes: settings.shareWindowMinutes,
    captionFooter: settings.captionFooter,
  };
}

// ───────────────────────────── GET /current ─────────────────────────────

export async function getCurrent(
  who: Who,
  deps: PublicDeps = defaultPublicDeps,
): Promise<Result<PublicResponse>> {
  const [stored, opts] = await Promise.all([deps.timeline(), serializeOptions(deps)]);
  const rows = stored.map(revive);
  const now = deps.now();
  const pick = pickCurrent(rows, now, who.locale, who.region);

  const body = buildPublicResponse({
    state: pick.state,
    now,
    mobilisation: pick.state === 'none' ? null : pick.mobilisation,
    variant: pick.state === 'live' || pick.state === 'past' ? pick.variant : null,
    next: pick.next,
    opts,
  });
  return { kind: 'ok', body, cacheControl: publicCacheControl(now, nextTransition(rows, now)) };
}

// ───────────────────────────── GET /mobilisations/{slug} ─────────────────────────────

/**
 * visibleState(), plus the open-end rule: an open-ended live mobilisation that a later one has
 * fully replaced says "past" on its own page too, as on /current.
 */
async function effectiveState(m: PublicRecord, now: Date, deps: PublicDeps) {
  const state = visibleState(m, now);
  if (state !== 'live' || m.endsAt) return state;
  const rows = (await deps.timeline()).map(revive);
  const self = rows.find((r) => r.slug === m.slug);
  if (!self) return state;
  return effectiveStates(rows, now).states.get(self) ?? state;
}

/** Live or past only. Anything else is a 404 that says nothing about why. */
export async function getPublicMobilisation(
  slug: string,
  who: Who,
  deps: PublicDeps = defaultPublicDeps,
): Promise<Result<PublicResponse>> {
  const [stored, opts] = await Promise.all([deps.mobilisation(slug), serializeOptions(deps)]);
  const now = deps.now();
  if (!stored) return { kind: 'not_found', cacheControl: publicCacheControl(now) };

  const m = revive(stored);
  const state = await effectiveState(m, now, deps);
  // Upcoming: a 404 now, but not one cached past the go-live time.
  const until = state === 'upcoming' ? m.goLiveAt : state === 'live' ? m.endsAt : null;
  const cacheControl = publicCacheControl(now, until);
  if (state !== 'live' && state !== 'past') return { kind: 'not_found', cacheControl };

  // An old slug: send visitors to the current one (only once it's public, checked above).
  if (m.slug !== slug) return { kind: 'redirect', slug: m.slug, cacheControl };

  const variant = selectVariant(m.variants, who.locale, who.region);
  if (!variant) return { kind: 'not_found', cacheControl };
  const body = buildPublicResponse({ state, now, mobilisation: m, variant, opts });
  return { kind: 'ok', body, cacheControl };
}

// ───────────────────────────── GET /campaigns/{slug} ─────────────────────────────

export type PublicCampaignItem = { state: 'live' | 'past'; mobilisation: PublicMobilisation };

export type PublicCampaignPage = {
  serverTime: string;
  campaign: {
    name: string;
    slug: string;
    description: string | null;
    eventStartsAt: string | null;
    eventEndsAt: string | null;
  };
  /** Live first, then past, newest first. */
  items: PublicCampaignItem[];
  nextCursor: string | null;
  /** The campaign's soonest upcoming mobilisation (title, slug, time only). */
  next: PublicUpcoming | null;
};

/**
 * A campaign page (e.g. /c/mlr-2026). It is a 404 until the campaign has at least one
 * mobilisation that is upcoming, live or past, so a campaign set up in advance stays private
 * (D60). Pagination: ?cursor= is the slug of the last item of the previous page.
 */
export async function getPublicCampaign(
  slug: string,
  who: Who & { cursor?: string; limit?: number },
  deps: PublicDeps = defaultPublicDeps,
): Promise<Result<PublicCampaignPage>> {
  const [stored, opts] = await Promise.all([deps.campaign(slug), serializeOptions(deps)]);
  const now = deps.now();
  if (!stored) return { kind: 'not_found', cacheControl: publicCacheControl(now) };

  const rows = stored.mobilisations.map(revive);
  const cacheControl = publicCacheControl(now, nextTransition(rows, now));
  const { states, active } = effectiveStates(rows, now);
  const stateOf = (r: PublicRecord) => states.get(r)!;

  const visible = rows.filter((r) => stateOf(r) === 'live' || stateOf(r) === 'past');
  const upcoming = rows
    .filter((r) => stateOf(r) === 'upcoming')
    .sort((a, b) => a.goLiveAt!.getTime() - b.goLiveAt!.getTime());
  if (visible.length === 0 && upcoming.length === 0) return { kind: 'not_found', cacheControl };
  if (stored.slug !== slug) return { kind: 'redirect', slug: stored.slug, cacheControl };

  // Live first, then past; rows are already newest first.
  const ordered = [
    ...visible.filter((r) => stateOf(r) === 'live'),
    ...visible.filter((r) => stateOf(r) === 'past'),
  ];
  const limit = who.limit ?? DEFAULT_LIMIT;
  const start = who.cursor ? ordered.findIndex((r) => r.slug === who.cursor) + 1 : 0;
  const pageRows = ordered.slice(start, start + limit);
  const hasMore = start + limit < ordered.length;

  const items: PublicCampaignItem[] = [];
  for (const r of pageRows) {
    const variant = selectVariant(active.get(r) ?? r.variants, who.locale, who.region);
    if (!variant) continue;
    items.push({
      state: stateOf(r) as 'live' | 'past',
      mobilisation: serializeMobilisation(r, variant, opts),
    });
  }

  return {
    kind: 'ok',
    cacheControl,
    body: {
      serverTime: now.toISOString(),
      campaign: {
        name: stored.name,
        slug: stored.slug,
        description: stored.description,
        eventStartsAt: stored.eventStartsAt,
        eventEndsAt: stored.eventEndsAt,
      },
      items,
      nextCursor: hasMore && pageRows.length ? pageRows[pageRows.length - 1]!.slug : null,
      next: upcoming[0] ? serializeUpcoming(upcoming[0]) : null,
    },
  };
}

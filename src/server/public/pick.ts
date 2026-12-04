import { targetKey } from '@/server/mobilisations/overlap';
import { visibleState, type VisibleState } from '@/server/scheduling/isLive';
import { selectVariant } from './select-variant';
import type { PublicRecord } from './repo';

/**
 * Which mobilisation /current shows, decided per request from rows + the real clock.
 * Pure (no I/O), so every rule below is unit-tested.
 */

type Variant = PublicRecord['variants'][number];

/**
 * How well a mobilisation fits the visitor: the best of its variants.
 *   3 same locale and region · 2 same locale, all regions · 1 same language · 0 only the default.
 * Mirrors selectVariant()'s order, so the variant we then pick is the one that scored.
 */
export function matchScore(
  variants: readonly Pick<Variant, 'locale' | 'regionCode'>[],
  locale?: string | null,
  region?: string | null,
): number {
  if (!locale) return 0;
  const loc = locale.toLowerCase();
  const lang = loc.split('-')[0];
  const reg = region?.toUpperCase() ?? null;
  let best = 0;
  for (const v of variants) {
    const vl = v.locale.toLowerCase();
    if (vl === loc && reg && v.regionCode === reg) return 3;
    if (vl === loc && v.regionCode === null) best = Math.max(best, 2);
    else if (vl.split('-')[0] === lang && (v.regionCode === null || v.regionCode === reg)) {
      best = Math.max(best, 1);
    }
  }
  return best;
}

/**
 * The visible state at `now`, plus the open-end rule (D46), applied per (locale, region) target:
 * an open-ended mobilisation stops being live for a target as soon as a later one sharing that
 * target has started (even if that later one has ended since: an open end never comes back).
 *
 * `active` holds, for each live row, the variants still live. A row whose every target was
 * replaced counts as "past". Example: "ci" (en + fr-CI, open-ended) then "global" (en + fr):
 * for en, "global" replaced "ci"; for fr-CI, "ci" is still the one.
 */
export function effectiveStates(rows: readonly PublicRecord[], now: Date) {
  const states = new Map<PublicRecord, VisibleState>();
  const active = new Map<PublicRecord, Variant[]>();
  for (const r of rows) states.set(r, visibleState(r, now));
  const started = rows.filter((r) => states.get(r) === 'live' || states.get(r) === 'past');

  for (const a of rows) {
    if (states.get(a) !== 'live') continue;
    if (a.endsAt) {
      active.set(a, a.variants);
      continue;
    }
    const replacedKeys = new Set<string>();
    for (const b of started) {
      if (b === a || b.goLiveAt!.getTime() <= a.goLiveAt!.getTime()) continue;
      for (const v of b.variants) replacedKeys.add(targetKey(v.locale, v.regionCode));
    }
    const still = a.variants.filter((v) => !replacedKeys.has(targetKey(v.locale, v.regionCode)));
    if (still.length === 0) states.set(a, 'past');
    else active.set(a, still);
  }
  return { states, active };
}

export type CurrentPick =
  | { state: 'none'; next: PublicRecord | null }
  | {
      state: 'live' | 'past';
      mobilisation: PublicRecord;
      variant: Variant;
      next: PublicRecord | null;
    }
  | { state: 'upcoming'; mobilisation: PublicRecord; next: PublicRecord | null };

const time = (d: Date | null) => d?.getTime() ?? 0;

/**
 * - live:     best variant match, then the latest goLiveAt (the newer one replaced the older),
 *             then the highest priority (AD-09 safety net);
 * - upcoming: the soonest go-live (only title, slug and time are ever shown);
 * - past:     the most recent, then the best match.
 * `next` is the soonest upcoming one other than the one shown (for a countdown).
 */
export function pickCurrent(
  rows: readonly PublicRecord[],
  now: Date,
  locale?: string | null,
  region?: string | null,
): CurrentPick {
  const { states, active } = effectiveStates(rows, now);
  const of = (s: VisibleState) => rows.filter((r) => states.get(r) === s);
  // Live rows only offer the variants still live for their target (see effectiveStates).
  const variantsOf = (r: PublicRecord) => active.get(r) ?? r.variants;
  const score = (r: PublicRecord) => matchScore(variantsOf(r), locale, region);

  const upcoming = of('upcoming').sort((a, b) => time(a.goLiveAt) - time(b.goLiveAt));
  const nextAfter = (shown: PublicRecord | null) => upcoming.find((r) => r !== shown) ?? null;

  const withVariant = (state: 'live' | 'past', m: PublicRecord | undefined): CurrentPick | null => {
    const variant = m ? selectVariant(variantsOf(m), locale, region) : null;
    return m && variant ? { state, mobilisation: m, variant, next: nextAfter(null) } : null;
  };

  const live = of('live').sort(
    (a, b) => score(b) - score(a) || time(b.goLiveAt) - time(a.goLiveAt) || b.priority - a.priority,
  );
  const pickedLive = withVariant(
    'live',
    live.find((m) => m.variants.length > 0),
  );
  if (pickedLive) return pickedLive;

  if (upcoming[0]) {
    return { state: 'upcoming', mobilisation: upcoming[0], next: nextAfter(upcoming[0]) };
  }

  const past = of('past').sort(
    (a, b) => time(b.goLiveAt) - time(a.goLiveAt) || score(b) - score(a),
  );
  const pickedPast = withVariant(
    'past',
    past.find((m) => m.variants.length > 0),
  );
  if (pickedPast) return pickedPast;

  return { state: 'none', next: null };
}

/**
 * The next moment the answer could change on its own (a go-live or an end), so a shared cache
 * never serves an "upcoming" response after the real go-live.
 */
export function nextTransition(rows: readonly PublicRecord[], now: Date): Date | null {
  let next: number | null = null;
  for (const r of rows) {
    if (r.status !== 'scheduled' && r.status !== 'live') continue;
    for (const d of [r.goLiveAt, r.endsAt]) {
      const t = time(d);
      if (d && t > now.getTime() && (next === null || t < next)) next = t;
    }
  }
  return next === null ? null : new Date(next);
}

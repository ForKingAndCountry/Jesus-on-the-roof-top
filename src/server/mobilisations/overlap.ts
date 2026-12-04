/**
 * Overlap rule (product rule 5: only one live mobilisation per locale/region).
 *
 * Each mobilisation targets the (locale, region) pairs of its variants; region null = "all
 * regions" for that locale, which is its own key ("en|*"). Two mobilisations can only clash if
 * they share a key.
 *
 * Windows:
 * - With endsAt: live from goLiveAt (inclusive) to endsAt (exclusive). An explicit end is a
 *   promise: nothing else for the same key may start inside it.
 * - Without endsAt: open-ended, it stays live only until the next mobilisation for the same key
 *   starts. An open end never blocks a later start; the later one replaces it.
 *
 * So for two mobilisations A and B sharing a key, with A starting first:
 * - same goLiveAt                         → clash (neither could replace the other)
 * - A.endsAt set and A.endsAt > B.goLiveAt → clash (B would start inside A's promised window)
 * - otherwise                             → fine (A has ended, or is open-ended and B replaces it)
 *
 * Module 7 picks, among live mobilisations for a key, the one with the latest goLiveAt (then
 * highest priority), which is exactly "the next one replaces the open-ended one".
 */
export type Window = { goLiveAt: Date; endsAt: Date | null };

export type Candidate = Window & {
  id: string;
  /** "locale|region" keys, see targetKey(). */
  keys: readonly string[];
};

export const targetKey = (locale: string, regionCode: string | null) =>
  `${locale}|${regionCode ?? '*'}`;

export function windowsClash(a: Window, b: Window): boolean {
  const [first, second] = a.goLiveAt <= b.goLiveAt ? [a, b] : [b, a];
  if (first.goLiveAt.getTime() === second.goLiveAt.getTime()) return true;
  return first.endsAt !== null && first.endsAt > second.goLiveAt;
}

/** The first other mobilisation that clashes with `candidate`, and the shared key. */
export function findOverlap<T extends Candidate>(
  candidate: Candidate,
  others: readonly T[],
): { with: T; key: string } | null {
  const keys = new Set(candidate.keys);
  for (const other of others) {
    if (other.id === candidate.id) continue;
    const shared = other.keys.find((k) => keys.has(k));
    if (shared && windowsClash(candidate, other)) return { with: other, key: shared };
  }
  return null;
}

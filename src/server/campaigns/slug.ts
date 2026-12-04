/**
 * Slugs: lowercase letters, digits and single hyphens, e.g. "mlr-2026". Used in public links
 * (/c/mlr-2026), so they must be stable, readable and unique.
 */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const SLUG_MIN = 3;
export const SLUG_MAX = 80;

/** "MLR 2026 – Ministers Leadership Retreat" → "mlr-2026-ministers-leadership-retreat". */
export function slugify(text: string, fallback = 'campaign'): string {
  let slug = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // drop accents: é → e
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (slug.length > SLUG_MAX) {
    slug = slug.slice(0, SLUG_MAX);
    // Cut at a word boundary when one is reasonably close.
    const lastHyphen = slug.lastIndexOf('-');
    if (lastHyphen >= SLUG_MAX - 20) slug = slug.slice(0, lastHyphen);
    slug = slug.replace(/-+$/, '');
  }

  // Names in non-Latin scripts can slugify to nothing: fall back to a generic base.
  if (slug.length < SLUG_MIN) slug = slug ? `${fallback}-${slug}` : fallback;
  return slug;
}

/**
 * First free slug from `base`, `base-2`, `base-3`, ... `isTaken` decides what is free
 * (it should also count other records' previous slugs, which still redirect).
 */
export async function pickAvailableSlug(
  base: string,
  isTaken: (slug: string) => Promise<boolean>,
  maxAttempts = 50,
): Promise<string> {
  for (let n = 1; n <= maxAttempts; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    const candidate = `${base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (!(await isTaken(candidate))) return candidate;
  }
  throw new Error(`No free slug found for "${base}" after ${maxAttempts} attempts.`);
}

/** previousSlugs after renaming `oldSlug` → `newSlug`: keep the old one, never list the current one. */
export function nextPreviousSlugs(previous: readonly string[], oldSlug: string, newSlug: string) {
  if (oldSlug === newSlug) return [...previous];
  return [...new Set([...previous, oldSlug])].filter((s) => s !== newSlug);
}

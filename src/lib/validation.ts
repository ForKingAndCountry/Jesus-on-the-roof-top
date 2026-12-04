import { z } from 'zod';

/** Shared field rules, reused by campaigns (Module 3) and variants (Module 5). */

/** Optional text: trimmed, and an empty string counts as "not set" (null). */
export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Must be at most ${max} characters.`)
    .transform((s) => (s === '' ? null : s))
    .nullable();

/** https:// links only (CTA links end up in posts shared worldwide). */
export const httpsUrl = z
  .url({ protocol: /^https$/, message: 'Must be a full https:// link.' })
  .max(2048);

/** ISO 8601 date-time with a time zone (e.g. 2026-12-24T18:00:00Z) → Date. */
export const isoDateTime = z.iso
  .datetime({ offset: true, message: 'Must be an ISO 8601 date-time, e.g. 2026-12-24T18:00:00Z.' })
  .transform((s) => new Date(s));

/** One hashtag: a leading "#" is optional and removed; no spaces; letters, digits, underscore. */
export const hashtag = z
  .string()
  .trim()
  .transform((s) => s.replace(/^#/, ''))
  .pipe(
    z
      .string()
      .min(1, 'A hashtag cannot be empty.')
      .max(50, 'A hashtag can be at most 50 characters.')
      .regex(
        /^[\p{L}\p{N}_]+$/u,
        'Hashtags can only contain letters, numbers and underscores (no spaces).',
      ),
  );

/** Up to `max` hashtags, de-duplicated case-insensitively (first spelling kept). */
export const hashtagList = (max = 10) =>
  z
    .array(hashtag)
    .max(max, `At most ${max} hashtags.`)
    .transform((tags) => dedupeHashtags(tags));

export function dedupeHashtags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(tag);
    }
  }
  return out;
}

import { z } from 'zod';
import { readQuery } from '@/lib/http';
import { locale, regionCode } from '@/server/mobilisations/schemas';

/**
 * Who is asking: locale and region.
 *   locale: ?locale=, else the best Accept-Language entry, else none (→ default variant)
 *   region: ?region=, else Vercel's geo header x-vercel-ip-country, else none
 *
 * Caching: only the URL is part of a shared cache's key. When either value came from a header,
 * the response depends on something the URL doesn't show, so it must not be cached publicly
 * (`fromHeaders` → private, no-store; the data cache behind it still makes it fast). The share
 * page should always pass ?locale=&region= explicitly so every response is cacheable (D58).
 */
export const audienceQuery = z.object({
  locale: locale.optional(),
  region: regionCode.optional(),
});

export type Audience = { locale: string | null; region: string | null; fromHeaders: boolean };

/** "fr-CI,fr;q=0.9,en;q=0.8" → "fr-CI" (highest q; garbage and "*" ignored). */
export function parseAcceptLanguage(header: string | null): string | null {
  if (!header) return null;
  const entries = header
    .split(',')
    .slice(0, 20)
    .map((part, i) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      const weight = q ? Number(q.slice(2)) : 1;
      return { tag: tag.trim(), weight: Number.isFinite(weight) ? weight : 0, i };
    })
    .filter((e) => e.tag && e.tag !== '*' && e.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.i - b.i);
  for (const e of entries) {
    // "zh-Hant-TW" and the like don't fit our locale format: try just the language.
    const parsed = locale.safeParse(e.tag);
    if (parsed.success) return parsed.data;
    const lang = locale.safeParse(e.tag.split('-')[0]);
    if (lang.success) return lang.data;
  }
  return null;
}

export function resolveAudience(req: Request): Audience {
  const q = readQuery(req, audienceQuery);
  let fromHeaders = false;

  let loc = q.locale ?? null;
  if (!loc) {
    loc = parseAcceptLanguage(req.headers.get('accept-language'));
    fromHeaders ||= loc !== null;
  }

  let region = q.region ?? null;
  if (!region) {
    const geo = regionCode.safeParse(req.headers.get('x-vercel-ip-country') ?? '');
    region = geo.success ? geo.data : null;
    fromHeaders ||= region !== null;
  }
  return { locale: loc, region, fromHeaders };
}

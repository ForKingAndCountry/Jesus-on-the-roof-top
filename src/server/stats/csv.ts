import type { ActionEvent, ShareEvent, VisitEvent } from '@/generated/prisma/client';
import { getDb } from '@/lib/db';
import { log } from '@/lib/log';

/**
 * CSV export of the raw events (visits, share taps, other taps), streamed in pages of 2,000 so
 * a large moment never has to fit in memory.
 *
 * No personal data: no IP or User-Agent exist anywhere, and the anonymous device id is left out
 * too (it would let someone follow one phone across mobilisations). Event ids are left out.
 * Values that a spreadsheet could run as a formula (=, +, -, @) are prefixed with ' .
 */
export const CSV_COLUMNS = [
  'event',
  'created_at',
  'mobilisation_slug',
  'variant_locale',
  'variant_region',
  'page_state',
  'platform_key',
  'method',
  'outcome',
  'action',
  'country_code',
  'device_type',
  'os_family',
  'referrer_domain',
  'in_app_browser',
] as const;

type Row = Partial<Record<(typeof CSV_COLUMNS)[number], string | number | boolean | Date | null>>;

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvLine = (row: Row) => CSV_COLUMNS.map((c) => csvCell(row[c])).join(',') + '\r\n';

export const PAGE = 2000;

type Lookup = {
  slugs: Map<string, string>;
  variants: Map<string, { locale: string; regionCode: string | null }>;
};

async function lookup(ids: string[]): Promise<Lookup> {
  const ms = await getDb().mobilisation.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      slug: true,
      variants: { select: { id: true, locale: true, regionCode: true } },
    },
  });
  return {
    slugs: new Map(ms.map((m) => [m.id, m.slug])),
    variants: new Map(ms.flatMap((m) => m.variants.map((v) => [v.id, v] as const))),
  };
}

/** Yields CSV text: header, then visits, share taps and other taps, each oldest first. */
export async function* csvChunks(ids: string[]): AsyncGenerator<string> {
  yield '﻿' + CSV_COLUMNS.join(',') + '\r\n'; // BOM: Excel opens UTF-8 correctly
  if (ids.length === 0) return;
  const db = getDb();
  const { slugs, variants } = await lookup(ids);
  const common = (e: {
    mobilisationId: string | null;
    variantId: string | null;
    createdAt: Date;
    countryCode: string | null;
    deviceType: string;
    osFamily: string | null;
  }): Row => {
    const v = e.variantId ? variants.get(e.variantId) : undefined;
    return {
      created_at: e.createdAt,
      mobilisation_slug: e.mobilisationId ? (slugs.get(e.mobilisationId) ?? null) : null,
      variant_locale: v?.locale ?? null,
      variant_region: v?.regionCode ?? null,
      country_code: e.countryCode,
      device_type: e.deviceType,
      os_family: e.osFamily,
    };
  };

  // Keyset pagination on the UUIDv7 id (time-ordered), so pages stay fast however deep.
  let cursor: string | undefined;
  for (;;) {
    const page: VisitEvent[] = await db.visitEvent.findMany({
      where: { mobilisationId: { in: ids }, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: 'asc' },
      take: PAGE,
    });
    if (!page.length) break;
    yield page
      .map((e) =>
        csvLine({
          event: 'visit',
          ...common(e),
          page_state: e.state,
          referrer_domain: e.referrer,
          in_app_browser: e.inAppBrowser,
        }),
      )
      .join('');
    cursor = page.at(-1)!.id;
  }

  cursor = undefined;
  for (;;) {
    const page: ShareEvent[] = await db.shareEvent.findMany({
      where: { mobilisationId: { in: ids }, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: 'asc' },
      take: PAGE,
    });
    if (!page.length) break;
    yield page
      .map((e) =>
        csvLine({
          event: 'share',
          ...common(e),
          platform_key: e.platformKey,
          method: e.method,
          outcome: e.outcome,
        }),
      )
      .join('');
    cursor = page.at(-1)!.id;
  }

  cursor = undefined;
  for (;;) {
    const page: ActionEvent[] = await db.actionEvent.findMany({
      where: { mobilisationId: { in: ids }, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: 'asc' },
      take: PAGE,
    });
    if (!page.length) break;
    yield page
      .map((e) =>
        csvLine({ event: 'action', ...common(e), action: e.type, platform_key: e.platformKey }),
      )
      .join('');
    cursor = page.at(-1)!.id;
  }
}

/** A streamed download response. */
export function csvResponse(chunks: AsyncGenerator<string>, filename: string): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await chunks.next();
        if (done) controller.close();
        else controller.enqueue(encoder.encode(value));
      } catch (error) {
        log.error('[stats] CSV export failed mid-stream', error);
        controller.error(error);
      }
    },
    async cancel() {
      await chunks.return(undefined);
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}

/** Ids + filename for an export target. Null = not found. */
export async function exportTarget(kind: 'mobilisation' | 'campaign', id: string, now: Date) {
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  if (kind === 'mobilisation') {
    const m = await getDb().mobilisation.findUnique({
      where: { id },
      select: { id: true, slug: true },
    });
    return m ? { ids: [m.id], filename: `rooftop-${m.slug}-events-${day}.csv` } : null;
  }
  const c = await getDb().campaign.findUnique({
    where: { id },
    select: { slug: true, mobilisations: { select: { id: true } } },
  });
  return c
    ? {
        ids: c.mobilisations.map((m) => m.id),
        filename: `rooftop-campaign-${c.slug}-events-${day}.csv`,
      }
    : null;
}

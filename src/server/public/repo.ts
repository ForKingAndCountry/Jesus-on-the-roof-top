import type { Prisma } from '@/generated/prisma/client';
import type { MobilisationStatus } from '@/generated/prisma/enums';
import { getDb } from '@/lib/db';

/**
 * Database reads for the public API. The select is a whitelist: no ids, no admin references,
 * no comments, no job ids, no asset keys are ever loaded, so they can't leak even by mistake.
 *
 * Rows go through Next's data cache (see cached.ts), which stores JSON. So loaders return
 * plain JSON (dates as ISO strings) and `revive()` turns them back into Dates afterwards.
 */

const publicSelect = {
  title: true,
  slug: true,
  previousSlugs: true,
  status: true,
  goLiveAt: true,
  endsAt: true,
  priority: true,
  shareWindowMinutes: true,
  campaign: {
    select: {
      name: true,
      slug: true,
      defaultCtaLabel: true,
      defaultCtaUrl: true,
      defaultHashtags: true,
    },
  },
  variants: {
    orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
    select: {
      locale: true,
      regionCode: true,
      isDefault: true,
      caption: true,
      hashtags: true,
      ctaLabel: true,
      ctaUrl: true,
      altText: true,
      mediaItems: {
        orderBy: { position: 'asc' },
        select: { type: true, position: true, asset: { select: { renditions: true } } },
      },
    },
  },
} satisfies Prisma.MobilisationSelect;

type Row = Prisma.MobilisationGetPayload<{ select: typeof publicSelect }>;

/** A mobilisation as the public layer sees it (Dates revived). */
export type PublicRecord = Row;

/** The same, JSON-safe, as stored in the data cache. */
export type StoredRecord = Omit<Row, 'goLiveAt' | 'endsAt'> & {
  goLiveAt: string | null;
  endsAt: string | null;
};

const store = (r: Row): StoredRecord => ({
  ...r,
  goLiveAt: r.goLiveAt?.toISOString() ?? null,
  endsAt: r.endsAt?.toISOString() ?? null,
});

export const revive = (r: StoredRecord): PublicRecord => ({
  ...r,
  goLiveAt: r.goLiveAt ? new Date(r.goLiveAt) : null,
  endsAt: r.endsAt ? new Date(r.endsAt) : null,
});

/** Statuses that can ever be public. Everything else is filtered out in SQL already. */
const PUBLIC_STATUSES: MobilisationStatus[] = ['scheduled', 'live', 'ended'];

/** How many ended mobilisations /current looks at for the "past" fallback (newest first). */
export const RECENT_ENDED = 10;
/** Upper bound of mobilisations loaded for one campaign page. */
export const CAMPAIGN_MAX = 500;

/**
 * Everything /current may need: all scheduled and live rows (a handful at any time), plus the
 * most recent ended ones. Which one is shown is decided per request with the real clock.
 */
export async function loadTimeline(): Promise<StoredRecord[]> {
  const db = getDb();
  const [active, ended] = await Promise.all([
    db.mobilisation.findMany({
      where: { status: { in: ['scheduled', 'live'] }, goLiveAt: { not: null } },
      select: publicSelect,
      orderBy: { goLiveAt: 'asc' },
    }),
    db.mobilisation.findMany({
      where: { status: 'ended', goLiveAt: { not: null } },
      select: publicSelect,
      orderBy: { goLiveAt: 'desc' },
      take: RECENT_ENDED,
    }),
  ]);
  return [...active, ...ended].map(store);
}

/** By current or previous slug. Hidden statuses are never returned. */
export async function loadBySlug(slug: string): Promise<StoredRecord | null> {
  const db = getDb();
  // A current slug beats an old one that another mobilisation used to have.
  const row =
    (await db.mobilisation.findFirst({
      where: { slug, status: { in: PUBLIC_STATUSES } },
      select: publicSelect,
    })) ??
    (await db.mobilisation.findFirst({
      where: { previousSlugs: { has: slug }, status: { in: PUBLIC_STATUSES } },
      select: publicSelect,
      orderBy: { goLiveAt: 'desc' },
    }));
  return row ? store(row) : null;
}

export type StoredCampaign = {
  name: string;
  slug: string;
  description: string | null;
  eventStartsAt: string | null;
  eventEndsAt: string | null;
  mobilisations: StoredRecord[];
};

/** By current or previous slug, with its possibly-public mobilisations (newest first). */
export async function loadCampaign(slug: string): Promise<StoredCampaign | null> {
  const db = getDb();
  const c =
    (await db.campaign.findUnique({ where: { slug }, select: { id: true } })) ??
    (await db.campaign.findFirst({
      where: { previousSlugs: { has: slug } },
      select: { id: true },
    }));
  if (!c) return null;
  const campaign = await db.campaign.findUniqueOrThrow({
    where: { id: c.id },
    select: {
      name: true,
      slug: true,
      description: true,
      eventStartsAt: true,
      eventEndsAt: true,
      mobilisations: {
        where: { status: { in: PUBLIC_STATUSES }, goLiveAt: { not: null } },
        select: publicSelect,
        orderBy: { goLiveAt: 'desc' },
        take: CAMPAIGN_MAX,
      },
    },
  });
  return {
    name: campaign.name,
    slug: campaign.slug,
    description: campaign.description,
    eventStartsAt: campaign.eventStartsAt?.toISOString() ?? null,
    eventEndsAt: campaign.eventEndsAt?.toISOString() ?? null,
    mobilisations: campaign.mobilisations.map(store),
  };
}

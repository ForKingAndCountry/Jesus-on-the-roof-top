import type { Prisma } from '@/generated/prisma/client';
import { getDb } from '@/lib/db';
import type { ListMobilisationsQuery } from './schemas';

type Db = Prisma.TransactionClient;

const adminRef = { select: { id: true, name: true } } as const;

export const variantInclude = {
  mediaItems: {
    orderBy: { position: 'asc' },
    include: { asset: { select: { id: true, renditions: true, width: true, height: true } } },
  },
} as const satisfies Prisma.VariantInclude;

/** Everything the detail view, the rules and the preview need. */
export const detailInclude = {
  campaign: {
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      defaultCtaLabel: true,
      defaultCtaUrl: true,
      defaultHashtags: true,
    },
  },
  createdBy: adminRef,
  approvedBy: adminRef,
  // Default first, then in creation order.
  variants: { orderBy: [{ isDefault: 'desc' }, { id: 'asc' }], include: variantInclude },
  _count: { select: { comments: true } },
} as const satisfies Prisma.MobilisationInclude;

export type MobilisationDetailRow = Prisma.MobilisationGetPayload<{
  include: typeof detailInclude;
}>;
export type VariantRow = MobilisationDetailRow['variants'][number];

const listInclude = {
  campaign: { select: { id: true, name: true, slug: true } },
  variants: {
    orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      locale: true,
      regionCode: true,
      isDefault: true,
      mediaItems: {
        orderBy: { position: 'asc' },
        take: 1,
        select: { asset: { select: { renditions: true } } },
      },
    },
  },
} as const satisfies Prisma.MobilisationInclude;

export type MobilisationListRow = Prisma.MobilisationGetPayload<{ include: typeof listInclude }>;

export const mobilisationRepo = {
  findDetail(id: string, db: Db = getDb()) {
    return db.mobilisation.findUnique({ where: { id }, include: detailInclude });
  },

  /** Is `slug` used by another mobilisation, now or as a redirecting old slug? */
  async isSlugTaken(slug: string, exceptId?: string, db: Db = getDb()) {
    const owner = await db.mobilisation.findFirst({
      where: {
        OR: [{ slug }, { previousSlugs: { has: slug } }],
        ...(exceptId ? { NOT: { id: exceptId } } : {}),
      },
      select: { id: true },
    });
    return owner !== null;
  },

  /** Newest first; `limit + 1` rows so the caller can tell whether there is a next page. */
  list(q: ListMobilisationsQuery, db: Db = getDb()) {
    const where: Prisma.MobilisationWhereInput = {
      ...(q.status ? { status: { in: q.status } } : {}),
      ...(q.campaignId === 'none'
        ? { campaignId: null }
        : q.campaignId
          ? { campaignId: q.campaignId }
          : {}),
      ...(q.from || q.to ? { goLiveAt: { gte: q.from, lt: q.to } } : {}),
      ...(q.search
        ? {
            OR: [
              { title: { contains: q.search, mode: 'insensitive' } },
              { slug: { contains: q.search.toLowerCase() } },
            ],
          }
        : {}),
      ...(q.cursor ? { id: { lt: q.cursor } } : {}),
    };
    return db.mobilisation.findMany({
      where,
      include: listInclude,
      orderBy: { id: 'desc' },
      take: q.limit + 1,
    });
  },

  /** Scheduled and live mobilisations with their (locale, region) targets, for the overlap rule. */
  scheduleCandidates(exceptId: string, db: Db = getDb()) {
    return db.mobilisation.findMany({
      where: {
        status: { in: ['scheduled', 'live'] },
        goLiveAt: { not: null },
        NOT: { id: exceptId },
      },
      select: {
        id: true,
        slug: true,
        title: true,
        status: true,
        goLiveAt: true,
        endsAt: true,
        variants: { select: { locale: true, regionCode: true } },
      },
    });
  },

  /**
   * Serialises every "enter scheduled" decision across all requests until the transaction ends,
   * so two approvals can't both pass the overlap check at the same moment.
   */
  async lockScheduling(db: Db) {
    // executeRaw: the function returns `void`, which the Neon adapter cannot decode as a row.
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('mobilisation-scheduling'))`;
  },

  listComments(
    mobilisationId: string,
    cursor: string | undefined,
    limit: number,
    db: Db = getDb(),
  ) {
    return db.approvalComment.findMany({
      where: { mobilisationId, ...(cursor ? { id: { lt: cursor } } : {}) },
      include: { admin: adminRef },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
  },

  regionExists(code: string, db: Db = getDb()) {
    return db.region.findUnique({ where: { code }, select: { id: true } }).then(Boolean);
  },
};

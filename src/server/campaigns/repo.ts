import type { Prisma } from '@/generated/prisma/client';
import { getDb } from '@/lib/db';
import type { ListCampaignsQuery } from './schemas';

type Db = Prisma.TransactionClient;

const withCount = { _count: { select: { mobilisations: true } } } as const;

export type CampaignRow = Prisma.CampaignGetPayload<{ include: typeof withCount }>;

export const campaignRepo = {
  findById(id: string, db: Db = getDb()) {
    return db.campaign.findUnique({ where: { id }, include: withCount });
  },

  /** Is `slug` used by another campaign, as its current slug or as a redirecting old one? */
  async isSlugTaken(slug: string, exceptId?: string, db: Db = getDb()) {
    const owner = await db.campaign.findFirst({
      where: {
        OR: [{ slug }, { previousSlugs: { has: slug } }],
        ...(exceptId ? { NOT: { id: exceptId } } : {}),
      },
      select: { id: true },
    });
    return owner !== null;
  },

  /** Newest first; `limit + 1` rows so the caller can tell whether there is a next page. */
  list(query: ListCampaignsQuery, db: Db = getDb()) {
    const where: Prisma.CampaignWhereInput = {
      status: query.status,
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { slug: { contains: query.search.toLowerCase() } },
            ],
          }
        : {}),
      ...(query.cursor ? { id: { lt: query.cursor } } : {}),
    };
    return db.campaign.findMany({
      where,
      orderBy: { id: 'desc' },
      take: query.limit + 1,
      include: withCount,
    });
  },

  create(data: Prisma.CampaignCreateInput, db: Db) {
    return db.campaign.create({ data, include: withCount });
  },

  update(id: string, data: Prisma.CampaignUpdateInput, db: Db) {
    return db.campaign.update({ where: { id }, data, include: withCount });
  },
};

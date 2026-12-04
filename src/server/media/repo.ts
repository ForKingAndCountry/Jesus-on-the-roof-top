import type { Prisma } from '@/generated/prisma/client';
import { getDb } from '@/lib/db';

type Db = Prisma.TransactionClient;

/** Where the asset is used: media items with their mobilisation's status. */
const withUsage = {
  mediaItems: {
    select: {
      id: true,
      variant: { select: { mobilisation: { select: { id: true, status: true } } } },
    },
  },
} as const;

export type AssetRow = Prisma.AssetGetPayload<object>;
export type AssetWithUsage = Prisma.AssetGetPayload<{ include: typeof withUsage }>;

export const assetRepo = {
  findById(id: string, db: Db = getDb()) {
    return db.asset.findUnique({ where: { id } });
  },

  findByIdWithUsage(id: string, db: Db = getDb()) {
    return db.asset.findUnique({ where: { id }, include: withUsage });
  },

  findByKey(originalKey: string, db: Db = getDb()) {
    return db.asset.findUnique({ where: { originalKey } });
  },

  create(data: Prisma.AssetUncheckedCreateInput, db: Db = getDb()) {
    return db.asset.create({ data });
  },

  updateRenditions(id: string, renditions: Prisma.InputJsonValue, db: Db = getDb()) {
    return db.asset.update({ where: { id }, data: { renditions } });
  },

  /** Removes the asset from draft variants, then deletes it. */
  async deleteWithDraftUsage(id: string, mediaItemIds: string[], db: Db) {
    if (mediaItemIds.length) await db.mediaItem.deleteMany({ where: { id: { in: mediaItemIds } } });
    await db.asset.delete({ where: { id } });
  },
};

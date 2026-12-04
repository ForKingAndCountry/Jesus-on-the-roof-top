import type { Prisma } from '@/generated/prisma/client';
import { getDb } from '@/lib/db';
import { toPage, type Page } from '@/lib/pagination';
import { auditDiff } from './diff';
import type { AuditLogQuery } from './schemas';

export type AuditInput = {
  /** null = system action (e.g. a scheduled go-live job). */
  adminId: string | null;
  /** Dotted verb, e.g. "campaign.create", "mobilisation.approve", "auth.sign_in". */
  action: string;
  entityType: string;
  entityId: string;
  /** Full objects; only changed fields are stored, secrets are redacted. */
  before?: object | null;
  after?: object | null;
  ip?: string | null;
};

/** Anything with an auditLog delegate: the client or a transaction client. */
type Db = Pick<Prisma.TransactionClient, 'auditLog'>;

/**
 * Write one audit entry. Pass `tx` inside a transaction so the entry is saved (or rolled
 * back) together with the change it describes.
 */
export async function recordAudit(input: AuditInput, tx: Db = getDb()) {
  const { before, after } = auditDiff(input.before, input.after);
  return tx.auditLog.create({
    data: {
      adminId: input.adminId,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      before: before ?? undefined,
      after: after ?? undefined,
      ip: input.ip ?? null,
    },
  });
}

export type AuditLogItem = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  ip: string | null;
  createdAt: string;
  admin: { id: string; name: string; email: string } | null;
};

/** Newest first, cursor-paginated, with optional filters. */
export async function listAuditLog(query: AuditLogQuery): Promise<Page<AuditLogItem>> {
  const where: Prisma.AuditLogWhereInput = {
    entityType: query.entityType,
    entityId: query.entityId,
    adminId: query.adminId,
    action: query.action,
    createdAt:
      query.from || query.to
        ? { gte: query.from ?? undefined, lt: query.to ?? undefined }
        : undefined,
    id: query.cursor ? { lt: query.cursor } : undefined,
  };

  const rows = await getDb().auditLog.findMany({
    where,
    orderBy: { id: 'desc' },
    take: query.limit + 1,
    include: { admin: { select: { id: true, name: true, email: true } } },
  });

  const page = toPage(rows, query.limit);
  return {
    nextCursor: page.nextCursor,
    items: page.items.map((r) => ({
      id: r.id,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      before: r.before,
      after: r.after,
      ip: r.ip,
      createdAt: r.createdAt.toISOString(),
      admin: r.admin,
    })),
  };
}

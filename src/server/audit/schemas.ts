import { z } from 'zod';
import { paginationQuery } from '@/lib/pagination';

/** GET /api/v1/admin/audit-log query: filters + cursor pagination. Dates are ISO 8601. */
export const auditLogQuery = paginationQuery
  .extend({
    entityType: z.string().min(1).max(50).optional(),
    entityId: z.string().min(1).max(64).optional(),
    adminId: z.string().min(1).max(64).optional(),
    action: z.string().min(1).max(80).optional(),
    from: z.iso
      .datetime({ offset: true })
      .transform((s) => new Date(s))
      .optional(),
    to: z.iso
      .datetime({ offset: true })
      .transform((s) => new Date(s))
      .optional(),
  })
  .refine((q) => !q.from || !q.to || q.from < q.to, {
    message: '"from" must be before "to".',
    path: ['to'],
  });

export type AuditLogQuery = z.infer<typeof auditLogQuery>;

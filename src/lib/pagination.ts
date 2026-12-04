import { z } from 'zod';

/**
 * Cursor pagination (API convention): ?cursor=&limit= (default 20, max 100) → { items, nextCursor }.
 *
 * IDs are UUIDv7 (time-ordered), so "newest first" is ORDER BY id DESC and the cursor is simply
 * the last id returned. Query `limit + 1` rows: if the extra row exists, there is a next page.
 */
export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

export const paginationQuery = z.object({
  cursor: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
});

export type PaginationQuery = z.infer<typeof paginationQuery>;

export type Page<T> = { items: T[]; nextCursor: string | null };

/** Turn `limit + 1` fetched rows into a page. */
export function toPage<T extends { id: string }>(rows: T[], limit: number): Page<T> {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return { items, nextCursor: hasMore ? items[items.length - 1]!.id : null };
}

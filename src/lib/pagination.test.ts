import { describe, expect, it } from 'vitest';
import { paginationQuery, toPage } from './pagination';

describe('cursor pagination', () => {
  it('defaults to 20 and caps at 100', () => {
    expect(paginationQuery.parse({})).toEqual({ limit: 20 });
    expect(paginationQuery.parse({ limit: '100' }).limit).toBe(100);
    expect(() => paginationQuery.parse({ limit: '101' })).toThrow();
    expect(() => paginationQuery.parse({ limit: '0' })).toThrow();
  });

  it('returns nextCursor = last item id when there are more rows', () => {
    const rows = [{ id: 'c' }, { id: 'b' }, { id: 'a' }];
    expect(toPage(rows, 2)).toEqual({ items: [{ id: 'c' }, { id: 'b' }], nextCursor: 'b' });
  });

  it('returns nextCursor = null on the last page', () => {
    expect(toPage([{ id: 'a' }], 2)).toEqual({ items: [{ id: 'a' }], nextCursor: null });
    expect(toPage([], 2)).toEqual({ items: [], nextCursor: null });
  });
});

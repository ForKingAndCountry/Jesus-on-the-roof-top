import { z } from 'zod';
import { isoDateTime } from '@/lib/validation';

/** ?interval= (time series bucket), ?from= / ?to= (ISO, optional window; to is exclusive). */
export const INTERVALS = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '1d': 86400 } as const;
export type Interval = keyof typeof INTERVALS;
export const MAX_BUCKETS = 2000;

export const statsQuery = z
  .object({
    interval: z.enum(Object.keys(INTERVALS) as [Interval, ...Interval[]]).default('5m'),
    from: isoDateTime.optional(),
    to: isoDateTime.optional(),
  })
  .refine((q) => !q.from || !q.to || new Date(q.from) < new Date(q.to), {
    message: '"from" must be before "to".',
    path: ['to'],
  });
export type StatsQuery = z.infer<typeof statsQuery>;

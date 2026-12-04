import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import { getDb } from '@/lib/db';

/**
 * Platform settings (Setting table: key → JSON). Module 5 only reads them; Module 8 adds the
 * admin endpoints and the full schema. A missing or malformed value falls back to its default,
 * so a bad edit can never break publishing.
 */
export const SETTING_DEFAULTS = {
  approvalRequired: true,
  shareWindowMinutes: 60,
  captionFooter: '',
  siteNotice: null as { text: string; level: string } | null,
  defaultLocale: 'en',
};

export type Settings = typeof SETTING_DEFAULTS;

const fieldSchemas: { [K in keyof Settings]: z.ZodType<Settings[K]> } = {
  approvalRequired: z.boolean(),
  shareWindowMinutes: z
    .number()
    .int()
    .min(1)
    .max(7 * 24 * 60),
  captionFooter: z.string().max(500),
  siteNotice: z.object({ text: z.string(), level: z.string() }).nullable(),
  defaultLocale: z.string().min(2),
};

export async function getSettings(
  db: Pick<Prisma.TransactionClient, 'setting'> = getDb(),
): Promise<Settings> {
  const rows = await db.setting.findMany({ where: { key: { in: Object.keys(SETTING_DEFAULTS) } } });
  const settings = { ...SETTING_DEFAULTS };
  for (const row of rows) {
    const key = row.key as keyof Settings;
    const parsed = fieldSchemas[key].safeParse(row.value);
    if (parsed.success) (settings as Record<string, unknown>)[key] = parsed.data;
  }
  return settings;
}

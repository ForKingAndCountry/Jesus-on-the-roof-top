import { Prisma } from '@/generated/prisma/client';
import { getDb } from '@/lib/db';
import { auditDiff } from '@/server/audit/diff';
import { recordAudit } from '@/server/audit/service';
import {
  PUBLIC_SETTING_KEYS,
  SETTING_KEYS,
  settingFields,
  type Settings,
  type UpdateSettingsInput,
} from './schemas';
import { log } from '@/lib/log';

export type { Settings } from './schemas';

/**
 * Platform settings. A missing or malformed stored value falls back to its default, so a bad
 * row can never break publishing.
 */
export const SETTING_DEFAULTS: Settings = {
  approvalRequired: true,
  shareWindowMinutes: 60,
  captionFooter: '',
  siteNotice: null,
  defaultLocale: 'en',
};

export async function getSettings(
  db: Pick<Prisma.TransactionClient, 'setting'> = getDb(),
): Promise<Settings> {
  const rows = await db.setting.findMany({ where: { key: { in: SETTING_KEYS } } });
  const settings = { ...SETTING_DEFAULTS };
  for (const row of rows) {
    const key = row.key as keyof Settings;
    const parsed = settingFields[key].safeParse(row.value);
    if (parsed.success) (settings as Record<string, unknown>)[key] = parsed.data;
    else log.warn(`[settings] stored "${key}" is invalid; using the default`);
  }
  return settings;
}

export type PublicSite = Pick<Settings, (typeof PUBLIC_SETTING_KEYS)[number]>;

/** Only the whitelisted public settings. */
export function toPublicSite(s: Settings): PublicSite {
  return { siteNotice: s.siteNotice, defaultLocale: s.defaultLocale };
}

export type Actor = { id: string; ip: string | null };

export type SettingsDeps = {
  /** Purges public caches that depend on settings (Module 7/8 tags). Never throws. */
  revalidate: (changed: (keyof Settings)[]) => void;
};

/**
 * PATCH /admin/settings. Only keys whose value really changes are written and audited
 * (one audit entry with before/after of those keys). Returns all settings.
 */
export async function updateSettings(
  input: UpdateSettingsInput,
  actor: Actor,
  deps: SettingsDeps,
): Promise<Settings> {
  const db = getDb();
  const current = await getSettings(db);
  const next = { ...current, ...input } as Settings;
  const diff = auditDiff(current, next);
  const changed = Object.keys(diff.after ?? {}) as (keyof Settings)[];
  if (changed.length === 0) return current;

  await db.$transaction(async (tx) => {
    for (const key of changed) {
      // JSON null (siteNotice: none) must be written as Prisma.JsonNull.
      const value = next[key] === null ? Prisma.JsonNull : (next[key] as Prisma.InputJsonValue);
      await tx.setting.upsert({
        where: { key },
        create: { key, value, updatedById: actor.id },
        update: { value, updatedById: actor.id },
      });
    }
    await recordAudit(
      {
        adminId: actor.id,
        action: 'settings.update',
        entityType: 'settings',
        entityId: 'settings',
        before: diff.before,
        after: diff.after,
        ip: actor.ip,
      },
      tx,
    );
  });
  deps.revalidate(changed);
  return next;
}

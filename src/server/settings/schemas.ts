import { z } from 'zod';
import { locale } from '@/server/mobilisations/schemas';

/**
 * Every platform setting (Setting table: key → JSON value), with its rules. The admin PATCH,
 * the reader (getSettings) and the seed all use these, so a stored value is always one of them.
 */
export const NOTICE_LEVELS = ['info', 'warning', 'urgent'] as const;
export const MAX_CAPTION_FOOTER = 300;
export const MAX_NOTICE = 280;

export const settingFields = {
  /** Off: submit goes straight to scheduled (Module 5). */
  approvalRequired: z.boolean(),
  /** Recommended share window after go-live, when a mobilisation sets none. Up to 7 days. */
  shareWindowMinutes: z
    .number()
    .int('Use whole minutes.')
    .min(1, 'At least 1 minute.')
    .max(7 * 24 * 60, 'At most 7 days (10080 minutes).'),
  /** Appended to every public caption after a blank line ("" = none). */
  captionFooter: z
    .string()
    .trim()
    .max(MAX_CAPTION_FOOTER, `At most ${MAX_CAPTION_FOOTER} characters.`),
  /** Banner on the share page, or null for none. */
  siteNotice: z
    .object({
      text: z
        .string()
        .trim()
        .min(1, 'Write the notice, or set siteNotice to null to remove it.')
        .max(MAX_NOTICE, `At most ${MAX_NOTICE} characters.`),
      level: z.enum(NOTICE_LEVELS),
    })
    .strict()
    .nullable(),
  /** Language of the share page when the visitor's can't be matched. */
  defaultLocale: locale,
};

export const settingsSchema = z.object(settingFields).strict();
export type Settings = z.infer<typeof settingsSchema>;
export type SettingKey = keyof Settings;
export const SETTING_KEYS = Object.keys(settingFields) as SettingKey[];

/** PATCH /admin/settings: any subset of keys; unknown keys are rejected. */
export const updateSettingsBody = settingsSchema
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Send at least one setting to change.');
export type UpdateSettingsInput = z.infer<typeof updateSettingsBody>;

/** What GET /api/v1/site may show. Everything else stays admin-only. */
export const PUBLIC_SETTING_KEYS = ['siteNotice', 'defaultLocale'] as const satisfies SettingKey[];

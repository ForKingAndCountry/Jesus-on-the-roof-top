import { z } from 'zod';
import { hintKey, shareMethodsSchema } from './methods';

/** "whatsapp", "x", "linkedin", "telegram"… lowercase, stable: used in URLs and stats. */
export const platformKey = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9-]{0,29}$/, 'Use lowercase letters, numbers and hyphens, e.g. "telegram".');

const fields = {
  label: z.string().trim().min(1, 'Give the button a label.').max(40, 'At most 40 characters.'),
  enabled: z.boolean(),
  /** 1 = first button. Others shift to make room (positions are always 1..n). */
  position: z.number().int('Use a whole number.').min(1, 'Positions start at 1.').max(1000),
  methods: shareMethodsSchema,
  hintKey: hintKey.nullable(),
};

/** POST /admin/platforms. A new platform starts switched off unless `enabled: true` is sent. */
export const createPlatformBody = z
  .object({
    key: platformKey,
    label: fields.label,
    enabled: fields.enabled.default(false),
    position: fields.position.optional(),
    methods: fields.methods,
    hintKey: fields.hintKey.optional(),
  })
  .strict();

/** PATCH /admin/platforms/{key}: any subset; the key itself never changes (stats use it). */
export const updatePlatformBody = z
  .object({
    label: fields.label.optional(),
    enabled: fields.enabled.optional(),
    position: fields.position.optional(),
    methods: fields.methods.optional(),
    hintKey: fields.hintKey.optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Send at least one field to change.');

export type CreatePlatformInput = z.infer<typeof createPlatformBody>;
export type UpdatePlatformInput = z.infer<typeof updatePlatformBody>;

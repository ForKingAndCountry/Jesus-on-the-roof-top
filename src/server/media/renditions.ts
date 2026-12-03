import { z } from 'zod';

/**
 * Typed shape of Asset.renditions (a JSON column).
 *
 * Keys are rendition names. Module 4 fills these in: display, display_small, share, og.
 * The keys are data, not a fixed list, so new sizes can be added without a migration.
 */
export const RENDITION_KEYS = ['display', 'display_small', 'share', 'og'] as const;
export type KnownRenditionKey = (typeof RENDITION_KEYS)[number];

export const renditionSchema = z.object({
  url: z.url(),
  format: z.string().min(1), // e.g. "jpg", "webp", "avif", or "auto" for Cloudinary f_auto
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().nonnegative().optional(), // unknown until first delivered for f_auto
  provider: z.enum(['cloudinary', 'r2']),
});

export const renditionsSchema = z.record(z.string().min(1), renditionSchema);

export type Rendition = z.infer<typeof renditionSchema>;
export type Renditions = z.infer<typeof renditionsSchema>;

/** Parse the JSON column. Throws if the stored data is not in the expected shape. */
export function parseRenditions(value: unknown): Renditions {
  return renditionsSchema.parse(value ?? {});
}

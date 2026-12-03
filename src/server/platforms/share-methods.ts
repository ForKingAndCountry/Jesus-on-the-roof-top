import { z } from 'zod';

/**
 * Typed shape of Platform.methods (a JSON column): the ordered list of share methods
 * a platform's button tries, best first. Module 8 adds the full method registry with
 * per-method config validation; this is the storage shape it builds on.
 *
 *  - native-file:    phone share sheet with the image file (+ caption where supported)
 *  - web-intent:     open a URL built from config.urlTemplate ({caption} {url} placeholders)
 *  - download-open:  download image + copy caption, then open config.appUrl if given;
 *                    config.hintKey is the translation key for the one-line instruction
 */
export const shareMethodSchema = z.object({
  id: z.string().min(1),
  config: z.record(z.string(), z.unknown()).default({}),
});

export const shareMethodsSchema = z.array(shareMethodSchema);

export type ShareMethod = z.infer<typeof shareMethodSchema>;
export type ShareMethods = z.infer<typeof shareMethodsSchema>;

export function parseShareMethods(value: unknown): ShareMethods {
  return shareMethodsSchema.parse(value ?? []);
}

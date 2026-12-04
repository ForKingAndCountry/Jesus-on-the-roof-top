import { z } from 'zod';

/**
 * The share method registry: every method a platform button may use, and the config each one
 * takes. Platform.methods (JSON) is an ordered list of these, best first; the share page tries
 * them in order and uses the first one the visitor's device supports.
 *
 *  - native-file     the phone's share sheet with the image file (+ caption where supported)
 *  - web-intent      open a URL built from `urlTemplate`; placeholders {caption} and {url} are
 *                    replaced (URL-encoded) by the share page
 *  - download-open   download the image + copy the caption, then open `appUrl` if given;
 *                    `hintKey` is the translation key of the one-line instruction
 *
 * Adding a method = one entry here (+ the frontend code that performs it).
 */

export const PLACEHOLDERS = ['caption', 'url'] as const;

/** A translation key such as "share.hint.instagram". */
export const hintKey = z
  .string()
  .trim()
  .max(100, 'Hint key must be at most 100 characters.')
  .regex(
    /^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/,
    'Use a translation key such as "share.hint.instagram".',
  );

const urlTemplate = z
  .string()
  .trim()
  .max(500, 'URL template must be at most 500 characters.')
  .superRefine((template, ctx) => {
    const found = [...template.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!);
    const unknown = found.filter((p) => !(PLACEHOLDERS as readonly string[]).includes(p));
    if (unknown.length) {
      ctx.addIssue({
        code: 'custom',
        message: `Unknown placeholder ${unknown.map((p) => `{${p}}`).join(', ')}. Use {caption} and/or {url}.`,
      });
      return;
    }
    if (found.length === 0) {
      ctx.addIssue({ code: 'custom', message: 'Include {caption} and/or {url}.' });
      return;
    }
    let url: URL;
    try {
      url = new URL(template.replace(/\{(caption|url)\}/g, 'x'));
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Must be a full https:// URL.' });
      return;
    }
    if (url.protocol !== 'https:') {
      ctx.addIssue({ code: 'custom', message: 'Must be a full https:// URL.' });
    }
  });

/** Schemes that run code or read local files: never allowed as an app link. */
const BLOCKED_SCHEMES = new Set([
  'javascript',
  'data',
  'vbscript',
  'file',
  'blob',
  'about',
  'http',
]);

/** An app deep link ("instagram://app", "snssdk1233://") or an https link. */
const appUrl = z
  .string()
  .trim()
  .max(200, 'App link must be at most 200 characters.')
  .superRefine((value, ctx) => {
    const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value)?.[1]?.toLowerCase();
    if (!scheme) {
      ctx.addIssue({ code: 'custom', message: 'Use an app link such as "instagram://app".' });
    } else if (BLOCKED_SCHEMES.has(scheme)) {
      ctx.addIssue({ code: 'custom', message: `"${scheme}:" links are not allowed.` });
    } else if (/\s/.test(value)) {
      ctx.addIssue({ code: 'custom', message: 'App links cannot contain spaces.' });
    }
  });

export const METHOD_CONFIGS = {
  'native-file': z.object({}).strict(),
  'web-intent': z.object({ urlTemplate }).strict(),
  'download-open': z.object({ appUrl: appUrl.optional(), hintKey }).strict(),
} as const;

export type MethodId = keyof typeof METHOD_CONFIGS;
export const METHOD_IDS = Object.keys(METHOD_CONFIGS) as MethodId[];

export const shareMethodSchema = z.discriminatedUnion(
  'id',
  [
    z.object({ id: z.literal('native-file'), config: METHOD_CONFIGS['native-file'].default({}) }),
    z.object({ id: z.literal('web-intent'), config: METHOD_CONFIGS['web-intent'] }),
    z.object({ id: z.literal('download-open'), config: METHOD_CONFIGS['download-open'] }),
  ],
  { error: () => `Unknown share method. Use one of: ${METHOD_IDS.join(', ')}.` },
);

export const MAX_METHODS = 10;

export const shareMethodsSchema = z
  .array(shareMethodSchema)
  .min(1, 'Give at least one share method.')
  .max(MAX_METHODS, `At most ${MAX_METHODS} share methods.`);

export type ShareMethod = z.infer<typeof shareMethodSchema>;
export type ShareMethods = z.infer<typeof shareMethodsSchema>;

/** Strict parse (admin input, seed). Throws a ZodError with paths like "1.config.urlTemplate". */
export function parseShareMethods(value: unknown): ShareMethods {
  return shareMethodsSchema.parse(value);
}

/**
 * Lenient read of a stored list (public endpoint): drops entries that no longer validate
 * (e.g. a method removed from the registry) instead of breaking the share buttons.
 */
export function readStoredMethods(value: unknown): ShareMethods {
  if (!Array.isArray(value)) return [];
  return value.flatMap((m) => {
    const parsed = shareMethodSchema.safeParse(m);
    return parsed.success ? [parsed.data] : [];
  });
}

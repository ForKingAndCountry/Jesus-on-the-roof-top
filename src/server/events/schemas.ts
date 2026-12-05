import { z } from 'zod';
import { SLUG_MAX, SLUG_PATTERN } from '@/server/campaigns/slug';
import { locale, regionCode } from '@/server/mobilisations/schemas';
import { METHOD_IDS } from '@/server/platforms/methods';
import { platformKey } from '@/server/platforms/schemas';

/**
 * Event bodies (POST /api/v1/events/visit and /events/share).
 *
 * The mobilisation is identified by its SLUG, plus the `locale` / `regionCode` of the variant
 * shown, exactly as the public API returned them. The public API never exposes database ids
 * (Module 7), so the server resolves slug → ids itself (D71).
 *
 * Unknown extra fields are ignored (forward compatible); the timestamp is always the server's.
 */
export const MAX_BATCH = 20;
export const MAX_BODY_BYTES = 32 * 1024;

const anonDeviceId = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    'anonDeviceId must be a UUID.',
  )
  .transform((s) => s.toLowerCase());

const slug = z.string().max(SLUG_MAX).regex(SLUG_PATTERN, 'Not a valid slug.');

/** The variant shown: as in the public response's mobilisation.locale / regionCode. */
const variantRef = {
  locale: locale.optional(),
  regionCode: regionCode.nullable().optional(),
};

/** A page view. No slug = the page showed nothing (state "none"). */
export const visitEvent = z.object({
  slug: slug.optional(),
  ...variantRef,
  /** The page's own in-app browser detection; the server also checks the User-Agent. */
  inAppBrowser: z.boolean().optional(),
  /** document.referrer; only its domain is kept. */
  referrer: z.string().max(2000).optional(),
  anonDeviceId,
});

export const SHARE_OUTCOMES = ['started', 'fallback', 'failed'] as const;
export const ACTION_TYPES = ['download', 'copy_caption', 'cta_click'] as const;

const shareTap = z.object({
  type: z.literal('share'),
  slug,
  ...variantRef,
  platformKey,
  method: z.enum(METHOD_IDS as [string, ...string[]]),
  outcome: z.enum(SHARE_OUTCOMES),
  anonDeviceId,
});

const actionTap = z.object({
  type: z.enum(ACTION_TYPES),
  slug,
  ...variantRef,
  /** The platform whose button led to it (e.g. download-open for Instagram), if any. */
  platformKey: platformKey.optional(),
  anonDeviceId,
});

/** /events/share takes shares (type "share", the default) and the other taps (D72). */
export const shareEvent = z.preprocess(
  (v) =>
    v && typeof v === 'object' && !Array.isArray(v) && !('type' in v) ? { ...v, type: 'share' } : v,
  z.discriminatedUnion('type', [
    shareTap,
    actionTap.extend({ type: z.literal('download') }),
    actionTap.extend({ type: z.literal('copy_caption') }),
    actionTap.extend({ type: z.literal('cta_click') }),
  ]),
);

export type VisitEventInput = z.infer<typeof visitEvent>;
export type ShareEventInput = z.infer<typeof shareEvent>;
export type ShareTapInput = Extract<ShareEventInput, { type: 'share' }>;
export type ActionTapInput = Exclude<ShareEventInput, { type: 'share' }>;

export type Issue = { path: string; code: string; message: string };

/**
 * A single event or a batch (array, or { events: [...] }) of up to MAX_BATCH. Each event is
 * validated on its own: valid ones are kept, invalid ones reported (paths like "3.outcome").
 * A batch that is too big, or not an object/array, is rejected whole.
 */
export function parseBatch<T>(
  raw: unknown,
  schema: z.ZodType<T>,
): { ok: true; valid: T[]; issues: Issue[] } | { ok: false; issues: Issue[] } {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { events?: unknown }).events)
      ? (raw as { events: unknown[] }).events
      : raw && typeof raw === 'object'
        ? [raw]
        : null;
  if (!list) {
    return {
      ok: false,
      issues: [
        { path: '', code: 'invalid_type', message: 'Send an event object or an array of events.' },
      ],
    };
  }
  if (list.length === 0 || list.length > MAX_BATCH) {
    return {
      ok: false,
      issues: [
        { path: '', code: 'too_big', message: `Send 1 to ${MAX_BATCH} events per request.` },
      ],
    };
  }
  const valid: T[] = [];
  const issues: Issue[] = [];
  const batch = list.length > 1 || Array.isArray(raw) || !!(raw as { events?: unknown }).events;
  list.forEach((item, i) => {
    const r = schema.safeParse(item);
    if (r.success) valid.push(r.data);
    else {
      for (const issue of r.error.issues) {
        const path = [...(batch ? [i] : []), ...issue.path].map(String).join('.');
        issues.push({ path, code: issue.code, message: issue.message });
      }
    }
  });
  return { ok: true, valid, issues };
}

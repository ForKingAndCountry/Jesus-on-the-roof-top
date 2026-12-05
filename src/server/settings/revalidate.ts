import { revalidateTag } from 'next/cache';
import { SITE_TAG } from '@/server/public/cached';
import type { Settings } from './schemas';
import { log } from '@/lib/log';

/**
 * After a settings change. Every public response reads settings through the cached "site"
 * entry (site notice, default locale, caption footer, share window), so purging that one tag
 * updates /site, /current and the slug endpoints alike. approvalRequired is admin-only.
 * Never throws.
 */
export function revalidateSettings(
  changed: (keyof Settings)[],
  revalidate: (tag: string) => void = (tag) => revalidateTag(tag, { expire: 0 }),
): string[] {
  if (changed.every((k) => k === 'approvalRequired')) return [];
  try {
    revalidate(SITE_TAG);
  } catch (error) {
    log.error(`[cache] revalidating "${SITE_TAG}" failed`, error);
  }
  return [SITE_TAG];
}

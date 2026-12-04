/**
 * Which variant a visitor sees (Module 7 uses this for /current; the admin preview uses it too):
 *   1. same locale and region            (fr + CI)
 *   2. same locale, all regions          (fr)
 *   3. same language, region or not      (pt-BR asked, pt available)
 *   4. the default variant
 * Locales compare case-insensitively.
 */
export type SelectableVariant = { locale: string; regionCode: string | null; isDefault: boolean };

const lang = (locale: string) => locale.toLowerCase().split('-')[0]!;

export function selectVariant<T extends SelectableVariant>(
  variants: readonly T[],
  locale?: string | null,
  region?: string | null,
): T | null {
  const fallback = variants.find((v) => v.isDefault) ?? variants[0] ?? null;
  if (!locale) return fallback;
  const loc = locale.toLowerCase();
  const reg = region?.toUpperCase() ?? null;
  const same = (v: T) => v.locale.toLowerCase() === loc;

  return (
    (reg ? variants.find((v) => same(v) && v.regionCode === reg) : undefined) ??
    variants.find((v) => same(v) && v.regionCode === null) ??
    (reg
      ? variants.find((v) => lang(v.locale) === lang(loc) && v.regionCode === reg)
      : undefined) ??
    variants.find((v) => lang(v.locale) === lang(loc) && v.regionCode === null) ??
    fallback
  );
}

import { describe, expect, it } from 'vitest';
import { selectVariant } from './select-variant';

const v = (locale: string, regionCode: string | null, isDefault = false) => ({
  id: `${locale}/${regionCode ?? '*'}`,
  locale,
  regionCode,
  isDefault,
});
const variants = [v('en', null, true), v('fr', null), v('fr', 'CI'), v('pt', null), v('en', 'NG')];
const pick = (locale?: string, region?: string) => selectVariant(variants, locale, region)?.id;

describe('selectVariant: locale+region > locale > language > default', () => {
  it.each([
    ['fr', 'CI', 'fr/CI'],
    ['fr', 'SN', 'fr/*'],
    ['fr', undefined, 'fr/*'],
    ['FR', 'ci', 'fr/CI'], // case-insensitive
    ['en', 'NG', 'en/NG'],
    ['en', 'GH', 'en/*'],
    ['pt-BR', 'BR', 'pt/*'], // same language
    ['fr-CI', 'CI', 'fr/CI'],
    ['de', 'DE', 'en/*'], // default
    [undefined, 'NG', 'en/*'], // no locale: default
  ])('%s + %s → %s', (locale, region, expected) => {
    expect(pick(locale, region)).toBe(expected);
  });

  it('no variants → null', () => {
    expect(selectVariant([], 'en')).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { parseAcceptLanguage, resolveAudience } from './audience';

describe('parseAcceptLanguage', () => {
  it.each([
    ['fr-CI,fr;q=0.9,en;q=0.8', 'fr-CI'],
    ['en;q=0.5, pt-br;q=0.9', 'pt-BR'],
    ['*, de;q=0.1', 'de'],
    ['zh-Hant-TW', 'zh'],
    ['en;q=0', null],
    ['', null],
    [null, null],
    ['!!!,???', null],
  ])('%s → %s', (header, expected) => {
    expect(parseAcceptLanguage(header)).toBe(expected);
  });
});

const req = (qs: string, headers: Record<string, string> = {}) =>
  new Request(`http://localhost/api/v1/current${qs}`, { headers });

describe('resolveAudience', () => {
  it('query first; then cacheable', () => {
    expect(
      resolveAudience(
        req('?locale=fr-ci&region=ci', { 'accept-language': 'en', 'x-vercel-ip-country': 'NG' }),
      ),
    ).toEqual({ locale: 'fr-CI', region: 'CI', fromHeaders: false });
  });

  it('falls back to Accept-Language and the geo header, and says so', () => {
    expect(
      resolveAudience(
        req('', { 'accept-language': 'pt-BR,pt;q=0.9', 'x-vercel-ip-country': 'br' }),
      ),
    ).toEqual({ locale: 'pt-BR', region: 'BR', fromHeaders: true });
  });

  it('nothing at all: default variant, still cacheable', () => {
    expect(resolveAudience(req(''))).toEqual({ locale: null, region: null, fromHeaders: false });
  });

  it('a malformed query is a 400', () => {
    expect(() => resolveAudience(req('?locale=not a locale'))).toThrow(
      expect.objectContaining({ status: 400 }),
    );
  });
});

import { describe, expect, it } from 'vitest';
import { PLATFORMS } from '../../../prisma/seed-data';
import { parseShareMethods, readStoredMethods, shareMethodsSchema } from './methods';

const issues = (value: unknown) => {
  const r = shareMethodsSchema.safeParse(value);
  return r.success ? [] : r.error.issues.map((i) => [i.path.join('.'), i.message]);
};

describe('share method registry', () => {
  it('accepts the seeded platforms (WhatsApp, Facebook, Instagram, TikTok)', () => {
    for (const p of PLATFORMS) expect(() => parseShareMethods(p.methods)).not.toThrow();
  });

  it('native-file needs no config (defaults to {})', () => {
    expect(parseShareMethods([{ id: 'native-file' }])).toEqual([{ id: 'native-file', config: {} }]);
  });

  it.each([
    ['unknown method', [{ id: 'carrier-pigeon', config: {} }], 'Unknown share method'],
    ['web-intent without a template', [{ id: 'web-intent', config: {} }], ['0.config.urlTemplate']],
    [
      'unknown placeholder',
      [{ id: 'web-intent', config: { urlTemplate: 'https://t.me/share?text={title}' } }],
      ['0.config.urlTemplate', 'Unknown placeholder {title}'],
    ],
    [
      'no placeholder',
      [{ id: 'web-intent', config: { urlTemplate: 'https://t.me/share' } }],
      ['0.config.urlTemplate', 'Include {caption} and/or {url}.'],
    ],
    [
      'http template',
      [{ id: 'web-intent', config: { urlTemplate: 'http://t.me/share?url={url}' } }],
      ['0.config.urlTemplate', 'Must be a full https:// URL.'],
    ],
    [
      'javascript app link',
      [
        {
          id: 'download-open',
          config: { appUrl: 'javascript://alert(1)', hintKey: 'share.hint.x' },
        },
      ],
      ['0.config.appUrl', '"javascript:" links are not allowed.'],
    ],
    [
      'download-open without hint key',
      [{ id: 'native-file' }, { id: 'download-open', config: { appUrl: 'tiktok://' } }],
      ['1.config.hintKey'],
    ],
    [
      'bad hint key',
      [{ id: 'download-open', config: { hintKey: 'Share Hint!' } }],
      ['0.config.hintKey', 'Use a translation key such as "share.hint.instagram".'],
    ],
    ['extra config field', [{ id: 'native-file', config: { foo: 1 } }], ['0.config']],
    ['empty list', [], ['', 'Give at least one share method.']],
  ])('rejects %s, with the field path', (_, value, expected) => {
    const found = issues(value);
    expect(found.length).toBeGreaterThan(0);
    if (typeof expected === 'string') {
      expect(found.some(([, m]) => m!.includes(expected))).toBe(true);
    } else {
      expect(found).toContainEqual([
        expected[0],
        expected[1] ? expect.stringContaining(expected[1]) : expect.any(String),
      ]);
    }
  });

  it('accepts app deep links and https links as appUrl', () => {
    for (const appUrl of [
      'instagram://app',
      'snssdk1233://',
      'fb-messenger://share',
      'https://t.me',
    ]) {
      expect(
        issues([{ id: 'download-open', config: { appUrl, hintKey: 'share.hint.x' } }]),
      ).toEqual([]);
    }
  });

  it('reading stored methods drops entries that no longer validate', () => {
    expect(
      readStoredMethods([
        { id: 'native-file', config: {} },
        { id: 'retired-method', config: {} },
        { id: 'web-intent', config: { urlTemplate: 'javascript:{url}' } },
      ]),
    ).toEqual([{ id: 'native-file', config: {} }]);
    expect(readStoredMethods(null)).toEqual([]);
  });
});

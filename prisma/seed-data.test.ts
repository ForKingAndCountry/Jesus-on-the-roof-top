import { describe, expect, it } from 'vitest';
import { parseShareMethods } from '../src/server/platforms/methods';
import { DEFAULT_SETTINGS, PLATFORMS, REGIONS, SAMPLE_CAMPAIGN } from './seed-data';

describe('seed data', () => {
  it('has the four Phase 1 platforms with unique keys and positions', () => {
    expect(PLATFORMS.map((p) => p.key)).toEqual(['whatsapp', 'facebook', 'instagram', 'tiktok']);
    expect(new Set(PLATFORMS.map((p) => p.position)).size).toBe(PLATFORMS.length);
  });

  it('gives every platform a valid, non-empty method list starting with native file share', () => {
    for (const p of PLATFORMS) {
      const methods = parseShareMethods(p.methods);
      expect(methods.length).toBeGreaterThan(0);
      expect(methods[0]!.id).toBe('native-file');
    }
  });

  it('ends every platform with a download fallback (SH-03)', () => {
    for (const p of PLATFORMS) {
      expect(p.methods.at(-1)!.id).toBe('download-open');
    }
  });

  it('uses the spec web-intent URLs for WhatsApp and Facebook', () => {
    const template = (key: string) =>
      (
        PLATFORMS.find((p) => p.key === key)!.methods.find((m) => m.id === 'web-intent')?.config as
          { urlTemplate: string } | undefined
      )?.urlTemplate;
    expect(template('whatsapp')).toBe('https://wa.me/?text={caption}%20{url}');
    expect(template('facebook')).toBe('https://www.facebook.com/sharer/sharer.php?u={url}');
  });

  it('has the default settings the later modules rely on', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      approvalRequired: true,
      shareWindowMinutes: 60,
      captionFooter: '',
      siteNotice: null,
      defaultLocale: 'en',
    });
  });

  it('uses ISO country codes for regions and a lowercase-hyphen campaign slug', () => {
    for (const r of REGIONS) expect(r.code).toMatch(/^[A-Z]{2}$/);
    expect(SAMPLE_CAMPAIGN.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(SAMPLE_CAMPAIGN.defaultCtaUrl.startsWith('https://')).toBe(true);
  });
});

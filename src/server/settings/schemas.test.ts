import { describe, expect, it } from 'vitest';
import { SETTING_DEFAULTS } from './service';
import { settingsSchema, updateSettingsBody } from './schemas';
import { revalidateSettings } from './revalidate';

const paths = (value: unknown) => {
  const r = updateSettingsBody.safeParse(value);
  return r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
};

describe('settings schema', () => {
  it('the defaults are valid', () => {
    expect(settingsSchema.parse(SETTING_DEFAULTS)).toEqual(SETTING_DEFAULTS);
  });

  it('accepts a partial update, normalising the locale', () => {
    expect(
      updateSettingsBody.parse({
        defaultLocale: 'pt-br',
        siteNotice: { text: '  Prayer at 6pm  ', level: 'info' },
      }),
    ).toEqual({ defaultLocale: 'pt-BR', siteNotice: { text: 'Prayer at 6pm', level: 'info' } });
    expect(updateSettingsBody.parse({ siteNotice: null })).toEqual({ siteNotice: null });
  });

  it.each([
    [{ shareWindowMinutes: 0 }, 'shareWindowMinutes'],
    [{ shareWindowMinutes: 1.5 }, 'shareWindowMinutes'],
    [{ approvalRequired: 'no' }, 'approvalRequired'],
    [{ siteNotice: { text: 'x', level: 'panic' } }, 'siteNotice.level'],
    [{ siteNotice: { text: ' ', level: 'info' } }, 'siteNotice.text'],
    [{ captionFooter: 'x'.repeat(301) }, 'captionFooter'],
    [{ defaultLocale: 'english' }, 'defaultLocale'],
  ])('rejects %j at %s', (body, path) => {
    expect(paths(body)).toContain(path);
  });

  it('rejects unknown keys and empty bodies', () => {
    expect(updateSettingsBody.safeParse({ adminEmail: 'x' }).success).toBe(false);
    expect(updateSettingsBody.safeParse({}).success).toBe(false);
  });
});

describe('revalidateSettings', () => {
  it('purges "site" when anything public changes, nothing for approvalRequired alone', () => {
    const tags: string[] = [];
    expect(revalidateSettings(['approvalRequired'], (t) => tags.push(t))).toEqual([]);
    expect(revalidateSettings(['captionFooter'], (t) => tags.push(t))).toEqual(['site']);
    expect(tags).toEqual(['site']);
  });

  it('never throws', () => {
    expect(() =>
      revalidateSettings(['siteNotice'], () => {
        throw new Error('no request context');
      }),
    ).not.toThrow();
  });
});

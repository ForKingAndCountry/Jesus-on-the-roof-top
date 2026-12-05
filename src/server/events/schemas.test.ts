import { describe, expect, it } from 'vitest';
import { MAX_BATCH, parseBatch, shareEvent, visitEvent } from './schemas';

const anon = '7f1c2a4e-9b1d-4c3e-8f00-123456789abc';
const share = {
  slug: 'mlr-day-1',
  platformKey: 'whatsapp',
  method: 'native-file',
  outcome: 'started',
  anonDeviceId: anon,
};

describe('parseBatch', () => {
  it('a single event, an array, or { events: [...] }', () => {
    for (const body of [share, [share, share], { events: [share] }]) {
      const r = parseBatch(body, shareEvent);
      expect(r.ok && r.valid.length).toBe(Array.isArray(body) ? 2 : 1);
    }
  });

  it('a share without a type is a share; other taps use type', () => {
    const r = parseBatch(
      [
        share,
        { type: 'cta_click', slug: 'mlr-day-1', anonDeviceId: anon },
        { type: 'download', slug: 'x-y', platformKey: 'instagram', anonDeviceId: anon },
      ],
      shareEvent,
    );
    expect(r.ok && r.valid.map((e) => (e as { type: string }).type)).toEqual([
      'share',
      'cta_click',
      'download',
    ]);
  });

  it('keeps valid events and reports the invalid ones with their index', () => {
    const r = parseBatch(
      [share, { ...share, outcome: 'maybe' }, { ...share, anonDeviceId: 'me' }],
      shareEvent,
    );
    expect(r.ok && r.valid).toHaveLength(1);
    expect(r.issues.map((i) => i.path)).toEqual(['1.outcome', '2.anonDeviceId']);
  });

  it(`rejects empty batches and more than ${MAX_BATCH}`, () => {
    expect(parseBatch([], visitEvent).ok).toBe(false);
    expect(parseBatch(Array(MAX_BATCH + 1).fill({ anonDeviceId: anon }), visitEvent).ok).toBe(
      false,
    );
    expect(parseBatch(Array(MAX_BATCH).fill({ anonDeviceId: anon }), visitEvent).ok).toBe(true);
    expect(parseBatch('hello', visitEvent).ok).toBe(false);
  });

  it.each([
    ['unknown method', { ...share, method: 'telepathy' }, 'method'],
    ['bad platform key', { ...share, platformKey: 'What App' }, 'platformKey'],
    ['bad slug', { ...share, slug: '../admin' }, 'slug'],
    ['unknown type', { ...share, type: 'like' }, 'type'],
  ])('rejects %s', (_, event, path) => {
    const r = parseBatch(event, shareEvent);
    expect(r.ok && r.valid).toEqual([]);
    expect(r.issues.map((i) => i.path)).toContain(path);
  });

  it('visits: slug optional (state none), ids normalised to lower case', () => {
    const r = parseBatch(
      {
        anonDeviceId: anon.toUpperCase(),
        referrer: 'https://l.facebook.com/x',
        inAppBrowser: true,
      },
      visitEvent,
    );
    expect(r.ok && r.valid[0]).toMatchObject({ anonDeviceId: anon, inAppBrowser: true });
  });
});

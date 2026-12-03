import { describe, expect, it } from 'vitest';
import pkg from '../../../../../package.json';
import { appVersion } from '@/lib/version';
import { GET } from './route';

describe('GET /api/v1/health', () => {
  it('returns status ok, the current time and the version, with X-Server-Time', async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Server-Time')).toBeTruthy();
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.status).toBe('ok');
    expect(Number.isNaN(Date.parse(body.time))).toBe(false);
    expect(body.version).toBe(appVersion());
  });

  it('appends a short commit SHA when deployed', () => {
    expect(appVersion('abcdef1234567890')).toBe(`${pkg.version}+abcdef1`);
    expect(appVersion(undefined)).toBe(pkg.version);
  });
});

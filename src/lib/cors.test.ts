import { describe, expect, it } from 'vitest';
import { corsDecision, originOf } from './cors';

const adminOrigin = 'https://admin.example.org';
const decide = (method: string, pathname: string, origin: string | null) =>
  corsDecision({ method, pathname, origin }, { adminOrigin });

describe('CORS and origin checks', () => {
  it('admin: only the admin app origin, with cookies', () => {
    const pre = decide('OPTIONS', '/api/v1/admin/campaigns', adminOrigin);
    expect(pre).toMatchObject({
      kind: 'preflight',
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': adminOrigin,
        'Access-Control-Allow-Credentials': 'true',
        Vary: 'Origin',
      },
    });
    expect(decide('OPTIONS', '/api/v1/admin/campaigns', 'https://evil.example')).toMatchObject({
      kind: 'preflight',
      status: 403,
    });
    expect(decide('GET', '/api/v1/admin/me', adminOrigin)).toMatchObject({
      kind: 'pass',
      headers: { 'Access-Control-Allow-Origin': adminOrigin },
    });
  });

  it('admin: a write from another origin is refused before the route runs', () => {
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      expect(decide(method, '/api/v1/admin/users/invite', 'https://evil.example')).toMatchObject({
        kind: 'reject',
        status: 403,
        code: 'FORBIDDEN_ORIGIN',
      });
    }
    // Reads get no CORS headers (the browser hides the answer); no Origin (curl) passes.
    expect(decide('GET', '/api/v1/admin/me', 'https://evil.example')).toEqual({
      kind: 'pass',
      headers: { Vary: 'Origin' },
    });
    expect(decide('POST', '/api/v1/admin/campaigns', null).kind).toBe('pass');
  });

  it('public: any origin, no cookies, one cacheable answer', () => {
    const res = decide('GET', '/api/v1/current', 'https://share.example');
    expect(res).toEqual({
      kind: 'pass',
      headers: expect.objectContaining({ 'Access-Control-Allow-Origin': '*' }),
    });
    expect(JSON.stringify(res)).not.toContain('Credentials');
    expect(decide('OPTIONS', '/api/v1/events/visit', 'https://share.example')).toMatchObject({
      kind: 'preflight',
      status: 204,
    });
  });

  it('internal job routes get no CORS', () => {
    expect(decide('OPTIONS', '/api/v1/internal/jobs/go-live', 'https://x.example')).toMatchObject({
      status: 403,
    });
    expect(decide('POST', '/api/v1/internal/jobs/go-live', null)).toEqual({
      kind: 'pass',
      headers: {},
    });
  });

  it('origin of APP_BASE_URL', () => {
    expect(originOf('https://admin.example.org/some/path')).toBe(adminOrigin);
    expect(originOf(undefined)).toBeNull();
    expect(originOf('not a url')).toBeNull();
  });
});

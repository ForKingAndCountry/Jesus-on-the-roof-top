import { describe, expect, it } from 'vitest';
import { EnvValidationError, parseEnv } from './env';

const minimal = {
  APP_BASE_URL: 'http://localhost:3000',
  DATABASE_URL: 'postgresql://user:pass@ep-example-pooler.neon.tech/neondb?sslmode=require',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
  BETTER_AUTH_URL: 'http://localhost:3000',
  UPSTASH_REDIS_REST_URL: 'https://example.upstash.io',
  UPSTASH_REDIS_REST_TOKEN: 'token',
};

describe('parseEnv', () => {
  it('accepts the minimal required set and applies defaults', () => {
    const env = parseEnv(minimal);
    expect(env.APP_BASE_URL).toBe('http://localhost:3000');
    expect(env.MEDIA_DELIVERY).toBe('cloudinary');
    expect(env.NODE_ENV).toBe('development');
  });

  it('fails with a clear message when a required variable is missing', () => {
    try {
      parseEnv({});
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect((error as Error).message).toContain('APP_BASE_URL is required but not set');
      expect((error as Error).message).toContain('DATABASE_URL is required but not set');
      expect((error as Error).message).toContain('.env.example');
    }
  });

  it('rejects a Better Auth secret shorter than 32 characters', () => {
    expect(() => parseEnv({ ...minimal, BETTER_AUTH_SECRET: 'short' })).toThrowError(
      /BETTER_AUTH_SECRET:/,
    );
  });

  it('treats an empty string as missing', () => {
    expect(() => parseEnv({ ...minimal, APP_BASE_URL: '  ' })).toThrowError(
      /APP_BASE_URL is required/,
    );
  });

  it('reports invalid values with the variable name', () => {
    expect(() => parseEnv({ ...minimal, MEDIA_DELIVERY: 's3' })).toThrowError(/MEDIA_DELIVERY:/);
    expect(() => parseEnv({ ...minimal, DATABASE_URL: 'not a url' })).toThrowError(/DATABASE_URL:/);
  });

  it('lists every problem at once, not just the first', () => {
    try {
      parseEnv({ MEDIA_DELIVERY: 's3' });
      expect.unreachable();
    } catch (error) {
      // 6 required variables missing + MEDIA_DELIVERY invalid
      expect((error as EnvValidationError).problems).toHaveLength(7);
    }
  });

  it('leaves optional later-module variables unset when empty', () => {
    const env = parseEnv({ ...minimal, SENTRY_DSN: '', R2_BUCKET: '' });
    expect(env.SENTRY_DSN).toBeUndefined();
    expect(env.R2_BUCKET).toBeUndefined();
  });
});

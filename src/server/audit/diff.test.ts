import { describe, expect, it } from 'vitest';
import { auditDiff, REDACTED, sanitize } from './diff';

describe('auditDiff', () => {
  it('keeps only the fields that changed', () => {
    const before = { id: 'c1', name: 'MLR', slug: 'mlr', updatedAt: new Date(1) };
    const after = { id: 'c1', name: 'MLR 2026', slug: 'mlr', updatedAt: new Date(2) };
    expect(auditDiff(before, after)).toEqual({
      before: { name: 'MLR' },
      after: { name: 'MLR 2026' },
    });
  });

  it('records the whole object on create (before = null) and delete (after = null)', () => {
    expect(auditDiff(null, { id: 'c1', name: 'MLR' })).toEqual({
      before: null,
      after: { id: 'c1', name: 'MLR' },
    });
    expect(auditDiff({ id: 'c1' }, null)).toEqual({ before: { id: 'c1' }, after: null });
  });

  it('treats added and removed keys as changes', () => {
    expect(auditDiff({ a: 1 }, { b: 2 })).toEqual({
      before: { a: 1, b: null },
      after: { a: null, b: 2 },
    });
  });

  it('compares arrays and nested objects by value', () => {
    const same = auditDiff(
      { tags: ['a', 'b'], cta: { url: 'x' } },
      { tags: ['a', 'b'], cta: { url: 'x' } },
    );
    expect(same).toEqual({ before: {}, after: {} });
  });

  it('turns dates into ISO strings', () => {
    const d = new Date(Date.UTC(2026, 11, 3));
    expect(auditDiff(null, { goLiveAt: d }).after).toEqual({
      goLiveAt: '2026-12-03T00:00:00.000Z',
    });
  });
});

describe('sanitize: secrets never reach the audit log', () => {
  it('redacts passwords, secrets, tokens and backup codes at any depth', () => {
    const out = sanitize({
      email: 'a@b.org',
      password: 'hunter2hunter2',
      account: { passwordHash: 'x', accessToken: 't', nested: { totpSecret: 's' } },
      backupCodes: ['1', '2'],
    });
    expect(out).toEqual({
      email: 'a@b.org',
      password: REDACTED,
      account: { passwordHash: REDACTED, accessToken: REDACTED, nested: { totpSecret: REDACTED } },
      backupCodes: REDACTED,
    });
  });
});

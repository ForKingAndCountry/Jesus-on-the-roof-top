import { describe, expect, it, vi } from 'vitest';
import { createResendMailer, RESEND_ENDPOINT } from '@/lib/email';
import { inviteEmail, resetEmail } from './emails';
import { createPublicAuthLimits } from './rate-limit';
import { assertKeepsASuperAdmin, assertNotSelf, dedupeRoles, isSuperAdmin } from './rules';
import { acceptInviteBody, inviteBody, rolesBody } from './schemas';
import { hashToken, newToken, tokenIdentifier, tokenLink } from './tokens';

const g = (
  role: 'super_admin' | 'editor',
  scopeType: 'global' | 'campaign' = 'global',
  scopeId: string | null = null,
) => ({
  role,
  scopeType,
  scopeId,
});

describe('invite and role input', () => {
  it('accepts plain role names and scoped roles; lower-cases the email', () => {
    const body = inviteBody.parse({
      email: '  New.Person@Example.ORG ',
      name: ' Ada ',
      roles: ['editor', { role: 'approver', scopeType: 'campaign', scopeId: 'c1' }],
    });
    expect(body).toEqual({
      email: 'new.person@example.org',
      name: 'Ada',
      roles: [
        { role: 'editor', scopeType: 'global', scopeId: null },
        { role: 'approver', scopeType: 'campaign', scopeId: 'c1' },
      ],
    });
  });

  it('refuses unknown roles, empty lists, scoped super admins and scopes without ids', () => {
    expect(rolesBody.safeParse({ roles: [] }).success).toBe(false);
    expect(rolesBody.safeParse({ roles: ['owner'] }).success).toBe(false);
    expect(
      rolesBody.safeParse({ roles: [{ role: 'super_admin', scopeType: 'region', scopeId: 'r1' }] })
        .success,
    ).toBe(false);
    expect(
      rolesBody.safeParse({ roles: [{ role: 'editor', scopeType: 'campaign' }] }).success,
    ).toBe(false);
    expect(rolesBody.safeParse({ roles: [{ role: 'editor', scopeId: 'x' }] }).success).toBe(false);
  });

  it('passwords: 12 to 128 characters', () => {
    const token = 'x'.repeat(43);
    expect(acceptInviteBody.safeParse({ token, password: 'short' }).success).toBe(false);
    expect(acceptInviteBody.safeParse({ token, password: 'a'.repeat(12) }).success).toBe(true);
    expect(acceptInviteBody.safeParse({ token, password: 'a'.repeat(129) }).success).toBe(false);
  });
});

describe('rules', () => {
  it('only a global super_admin grant counts as super admin', () => {
    expect(isSuperAdmin([g('editor'), g('super_admin')])).toBe(true);
    expect(isSuperAdmin([g('editor')])).toBe(false);
    expect(isSuperAdmin([g('super_admin', 'campaign', 'c1')])).toBe(false);
  });

  it('removes repeated grants', () => {
    expect(dedupeRoles([g('editor'), g('editor'), g('editor', 'campaign', 'c1')])).toEqual([
      g('editor'),
      g('editor', 'campaign', 'c1'),
    ]);
  });

  it('admins cannot change their own roles or deactivate themselves', () => {
    expect(() => assertNotSelf('a', 'a', 'roles')).toThrow(
      expect.objectContaining({ code: 'CANNOT_CHANGE_OWN_ROLES', status: 403 }),
    );
    expect(() => assertNotSelf('a', 'a', 'deactivate')).toThrow(
      expect.objectContaining({ code: 'CANNOT_DEACTIVATE_SELF' }),
    );
    expect(() => assertNotSelf('a', 'b', 'roles')).not.toThrow();
  });

  it('the last active super admin stays', () => {
    const last = { targetIsActiveSuperAdmin: true, remainsSuperAdmin: false, othersActive: 0 };
    expect(() => assertKeepsASuperAdmin(last)).toThrow(
      expect.objectContaining({ code: 'LAST_SUPER_ADMIN', status: 409 }),
    );
    expect(() => assertKeepsASuperAdmin({ ...last, othersActive: 1 })).not.toThrow();
    expect(() => assertKeepsASuperAdmin({ ...last, remainsSuperAdmin: true })).not.toThrow();
    expect(() =>
      assertKeepsASuperAdmin({ ...last, targetIsActiveSuperAdmin: false }),
    ).not.toThrow();
  });
});

describe('tokens', () => {
  it('are random, stored only as a SHA-256 hash, and travel in the URL fragment', () => {
    const a = newToken('admin-invite');
    const b = newToken('admin-invite');
    expect(a.token).not.toBe(b.token);
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.identifier).toBe(`admin-invite:${hashToken(a.token)}`);
    expect(a.identifier).not.toContain(a.token);
    expect(tokenIdentifier('admin-reset', a.token)).not.toBe(a.identifier);
    expect(tokenLink('https://app.example.org/', 'accept-invite', 'abc')).toBe(
      'https://app.example.org/admin/accept-invite#token=abc',
    );
  });
});

describe('emails', () => {
  const expiresAt = new Date('2026-12-08T10:00:00Z');

  it('invitation: names the platform, roles and expiry; escapes what people typed', () => {
    const m = inviteEmail({
      to: 'a@example.org',
      name: '<b>Ada</b>',
      invitedBy: 'Grace & Co',
      roles: ['editor', 'approver (campaign)'],
      link: 'https://app.example.org/admin/accept-invite#token=abc',
      expiresAt,
    });
    expect(m.subject).toBe("You're invited to the Jesus on the Rooftop admin");
    expect(m.html).toContain('Hello &lt;b&gt;Ada&lt;/b&gt;');
    expect(m.html).not.toContain('<b>Ada</b>');
    expect(m.html).toContain('Grace &amp; Co');
    expect(m.html).toContain('href="https://app.example.org/admin/accept-invite#token=abc"');
    expect(m.text).toContain('editor, approver (campaign)');
    expect(m.text).toContain('8 December 2026 at 10:00 UTC');
  });

  it('reset: link, expiry and a reassurance line', () => {
    const m = resetEmail({
      to: 'a@example.org',
      name: 'Ada',
      link: 'https://x/admin/reset-password#token=t',
      expiresAt,
    });
    expect(m.subject).toContain('Reset your');
    expect(m.text).toContain('https://x/admin/reset-password#token=t');
    expect(m.text).toContain('your password stays the same');
  });
});

describe('Resend mailer', () => {
  const message = { to: 'a@example.org', subject: 'Hi', html: '<p>Hi</p>', text: 'Hi' };

  it('posts the message with the key and sender', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"id":"1"}', { status: 200 }));
    await createResendMailer(
      { apiKey: 're_test', from: 'Rooftop <no-reply@example.org>' },
      fetchImpl,
    ).send(message, 'k1');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(RESEND_ENDPOINT);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer re_test');
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('k1');
    expect(JSON.parse(init.body as string)).toEqual({
      from: 'Rooftop <no-reply@example.org>',
      to: ['a@example.org'],
      subject: 'Hi',
      html: '<p>Hi</p>',
      text: 'Hi',
    });
  });

  it('throws when Resend refuses, without the key in the message', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('{"message":"domain not verified"}', { status: 403 }),
    );
    const send = createResendMailer({ apiKey: 're_secret', from: 'x@example.org' }, fetchImpl).send(
      message,
    );
    await expect(send).rejects.toThrow(/403.*domain not verified/);
    await expect(send).rejects.not.toThrow(/re_secret/);
  });
});

describe('public endpoint limits', () => {
  const req = (ip?: string) =>
    new Request('http://x', { headers: ip ? { 'x-forwarded-for': ip } : {} });

  it('429 over the limit; the IP is keyed by HMAC, never stored as is', async () => {
    const seen: string[] = [];
    const limits = createPublicAuthLimits(
      async (_b, key) => (seen.push(key), seen.length <= 1),
      's'.repeat(32),
    );
    await expect(limits.checkIp(req('203.0.113.9'))).resolves.toBeUndefined();
    await expect(limits.checkIp(req('203.0.113.9'))).rejects.toMatchObject({ status: 429 });
    expect(seen.join()).not.toContain('203.0.113.9');
  });

  it('fails open when Redis is down; no IP = not limited', async () => {
    const check = vi.fn(async () => {
      throw new Error('down');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const limits = createPublicAuthLimits(check, 's'.repeat(32));
    await expect(limits.checkIp(req('203.0.113.9'))).resolves.toBeUndefined();
    expect(await limits.allowResetEmail('a@example.org')).toBe(true);
    check.mockClear();
    await limits.checkIp(req());
    expect(check).not.toHaveBeenCalled();
  });
});

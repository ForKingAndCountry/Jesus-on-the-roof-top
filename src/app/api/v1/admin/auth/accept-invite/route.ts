import { getAuth } from '@/lib/auth/auth';
import { ok, readJson, withErrorHandling } from '@/lib/http';
import { clientIp } from '@/lib/request';
import { getPublicAuthLimits } from '@/server/users/rate-limit';
import { acceptInviteBody } from '@/server/users/schemas';
import { acceptInvite } from '@/server/users/service';
import { log } from '@/lib/log';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/admin/auth/accept-invite { token, password } (public, rate-limited)
 * Sets the password and signs the new admin in (session cookie). Every admin endpoint then
 * answers 403 TWO_FACTOR_SETUP_REQUIRED until /admin/auth/two-factor/enable + verify-totp.
 * (A static route: it takes precedence over Better Auth's /admin/auth/[...all].)
 */
export const POST = withErrorHandling(async (req: Request) => {
  await getPublicAuthLimits().checkIp(req);
  const body = await readJson(req, acceptInviteBody);
  const admin = await acceptInvite(body, clientIp(req.headers));

  // Sign in with the new password through Better Auth (same hooks, audit and cookies as a
  // normal sign-in). If that fails for any reason the account is still ready: sign in normally.
  const cookies: string[] = [];
  try {
    const signIn = await getAuth().api.signInEmail({
      body: { email: admin.email, password: body.password },
      headers: req.headers,
      asResponse: true,
    });
    if (signIn.ok) cookies.push(...signIn.headers.getSetCookie());
  } catch (error) {
    log.error('[users] sign-in after accepting the invitation failed', error);
  }
  const headers = new Headers();
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return ok(
    {
      email: admin.email,
      status: 'active',
      signedIn: cookies.length > 0,
      twoFactorSetupRequired: true,
    },
    { headers },
  );
});

import { ok, readJson, withErrorHandling } from '@/lib/http';
import { clientIp } from '@/lib/request';
import { getPublicAuthLimits } from '@/server/users/rate-limit';
import { resetPasswordBody } from '@/server/users/schemas';
import { resetPassword } from '@/server/users/service';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/admin/auth/reset-password { token, password } (public, rate-limited)
 * Sets the new password and signs the admin out everywhere. Sign in again (with the
 * authenticator code) afterwards.
 */
export const POST = withErrorHandling(async (req: Request) => {
  await getPublicAuthLimits().checkIp(req);
  await resetPassword(await readJson(req, resetPasswordBody), clientIp(req.headers));
  return ok({ ok: true });
});

import { after } from 'next/server';
import { ok, readJson, withErrorHandling } from '@/lib/http';
import { clientIp } from '@/lib/request';
import { getPublicAuthLimits } from '@/server/users/rate-limit';
import { requestResetBody } from '@/server/users/schemas';
import { requestPasswordReset } from '@/server/users/service';
import { log } from '@/lib/log';

export const dynamic = 'force-dynamic';

const MESSAGE = 'If this email belongs to an admin account, a reset link is on its way.';

/**
 * POST /api/v1/admin/auth/request-password-reset { email } (public, rate-limited)
 * Always 200 with the same body, and the work (lookup, email) runs after the response, so
 * neither the answer nor its timing shows whether the address belongs to an admin.
 */
export const POST = withErrorHandling(async (req: Request) => {
  const limits = getPublicAuthLimits();
  await limits.checkIp(req);
  const { email } = await readJson(req, requestResetBody);
  const ip = clientIp(req.headers);
  after(async () => {
    try {
      await requestPasswordReset(email, ip, limits.allowResetEmail);
    } catch (error) {
      log.error('[users] password reset request failed', error);
    }
  });
  return ok({ ok: true, message: MESSAGE });
});

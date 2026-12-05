import { created, readJson, withErrorHandling } from '@/lib/http';
import { requireUserManager } from '@/server/users/actor';
import { inviteBody } from '@/server/users/schemas';
import { inviteUser } from '@/server/users/service';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/admin/users/invite { email, name, roles[] } (super_admin)
 * Creates an invited admin and emails a single-use link (72 h). 201 with the admin and
 * `emailSent` (false = the email failed; use resend).
 */
export const POST = withErrorHandling(async (req: Request) => {
  const actor = await requireUserManager(req);
  return created(await inviteUser(actor, await readJson(req, inviteBody)));
});

import { ok, readQuery, withErrorHandling } from '@/lib/http';
import { requireUserManager } from '@/server/users/actor';
import { usersQuery } from '@/server/users/schemas';
import { listUsers } from '@/server/users/service';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/admin/users?status=&cursor=&limit= (super_admin)
 * Admins newest first, with roles, status, 2FA, last sign-in and (for invites) link expiry.
 */
export const GET = withErrorHandling(async (req: Request) => {
  await requireUserManager(req);
  return ok(await listUsers(readQuery(req, usersQuery)));
});

import { requireAdmin } from '@/lib/auth/guard';
import { created, ok, readJson, withErrorHandling } from '@/lib/http';
import { createPlatformBody } from '@/server/platforms/schemas';
import { createPlatform, listPlatforms } from '@/server/platforms/service';

export const dynamic = 'force-dynamic';

/** GET /api/v1/admin/platforms (super admin): all platforms, enabled or not, in order. */
export const GET = withErrorHandling(async (req: Request) => {
  await requireAdmin(req, { permission: 'platforms.manage' });
  return ok({ items: await listPlatforms() });
});

/** POST /api/v1/admin/platforms (super admin): add a platform (off unless enabled: true). */
export const POST = withErrorHandling(async (req: Request) => {
  const admin = await requireAdmin(req, { permission: 'platforms.manage' });
  const body = await readJson(req, createPlatformBody);
  return created(await createPlatform(body, admin));
});

import { requireAdmin } from '@/lib/auth/guard';
import { ok, readJson, withErrorHandling } from '@/lib/http';
import { updatePlatformBody } from '@/server/platforms/schemas';
import { updatePlatform } from '@/server/platforms/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ key: string }> };

/**
 * PATCH /api/v1/admin/platforms/{key} (super admin)
 * label, enabled, position (others shift), methods (validated against the registry), hintKey.
 */
export const PATCH = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const admin = await requireAdmin(req, { permission: 'platforms.manage' });
  const body = await readJson(req, updatePlatformBody);
  return ok(await updatePlatform((await ctx.params).key, body, admin));
});

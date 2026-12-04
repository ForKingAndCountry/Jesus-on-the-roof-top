import { requireAdmin } from '@/lib/auth/guard';
import { ok, readJson, withErrorHandling } from '@/lib/http';
import { updateSettingsBody } from '@/server/settings/schemas';
import { revalidateSettings } from '@/server/settings/revalidate';
import { getSettings, updateSettings } from '@/server/settings/service';

export const dynamic = 'force-dynamic';

/** GET /api/v1/admin/settings (super admin): every setting. */
export const GET = withErrorHandling(async (req: Request) => {
  await requireAdmin(req, { permission: 'settings.manage' });
  return ok(await getSettings());
});

/** PATCH /api/v1/admin/settings (super admin): any subset; audit-logged; caches purged. */
export const PATCH = withErrorHandling(async (req: Request) => {
  const admin = await requireAdmin(req, { permission: 'settings.manage' });
  const body = await readJson(req, updateSettingsBody);
  return ok(await updateSettings(body, admin, { revalidate: revalidateSettings }));
});

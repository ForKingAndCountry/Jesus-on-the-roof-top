import { requireAdmin } from '@/lib/auth/guard';
import { noContent, ok, withErrorHandling } from '@/lib/http';
import { deleteAsset, getAsset } from '@/server/media/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/v1/admin/assets/{id} (all admins): the asset, its rendition URLs and where it's used. */
export const GET = withErrorHandling(async (req: Request, ctx: Ctx) => {
  await requireAdmin(req, { permission: 'admin.read' });
  return ok(await getAsset((await ctx.params).id));
});

/** DELETE /api/v1/admin/assets/{id} (editor+): refused while a non-draft mobilisation uses it. */
export const DELETE = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const admin = await requireAdmin(req, { permission: 'upload.write' });
  await deleteAsset((await ctx.params).id, admin);
  return noContent();
});

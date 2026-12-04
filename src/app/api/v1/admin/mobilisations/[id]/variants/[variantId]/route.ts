import { requireAdmin } from '@/lib/auth/guard';
import { ok, readJson, withErrorHandling } from '@/lib/http';
import { updateVariantBody } from '@/server/mobilisations/schemas';
import { deleteVariant, updateVariant } from '@/server/mobilisations/variants';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string; variantId: string }> };

/** PATCH: returns the whole mobilisation (its status may have changed). */
export const PATCH = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const admin = await requireAdmin(req, { permission: 'admin.read' }); // status decides the rest
  const { id, variantId } = await ctx.params;
  return ok(await updateVariant(id, variantId, await readJson(req, updateVariantBody), admin));
});

/** DELETE: not the default variant. Returns the whole mobilisation. */
export const DELETE = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const admin = await requireAdmin(req, { permission: 'admin.read' }); // status decides the rest
  const { id, variantId } = await ctx.params;
  return ok(await deleteVariant(id, variantId, admin));
});

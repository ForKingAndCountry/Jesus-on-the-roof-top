import { requireAdmin } from '@/lib/auth/guard';
import { created, ok, readJson, withErrorHandling } from '@/lib/http';
import { createVariantBody } from '@/server/mobilisations/schemas';
import { getMobilisation } from '@/server/mobilisations/service';
import { createVariant } from '@/server/mobilisations/variants';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/v1/admin/mobilisations/{id}/variants: default first. */
export const GET = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const admin = await requireAdmin(req, { permission: 'admin.read' });
  const m = await getMobilisation((await ctx.params).id, admin);
  return ok({ items: m.variants, nextCursor: null });
});

/** POST: adds a language/region version. Returns the whole mobilisation. */
export const POST = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const admin = await requireAdmin(req, { permission: 'admin.read' }); // status decides the rest
  const body = await readJson(req, createVariantBody);
  return created(await createVariant((await ctx.params).id, body, admin));
});

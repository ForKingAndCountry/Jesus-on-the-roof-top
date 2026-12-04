import { requireAdmin } from '@/lib/auth/guard';
import { ok, readJson, withErrorHandling } from '@/lib/http';
import { setMediaBody } from '@/server/mobilisations/schemas';
import { setVariantMedia } from '@/server/mobilisations/variants';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string; variantId: string }> };

/** PUT { items: [{ type, assetId }] }: the variant's media, in order (replaces the list). */
export const PUT = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const admin = await requireAdmin(req, { permission: 'admin.read' }); // status decides the rest
  const { id, variantId } = await ctx.params;
  return ok(await setVariantMedia(id, variantId, await readJson(req, setMediaBody), admin));
});

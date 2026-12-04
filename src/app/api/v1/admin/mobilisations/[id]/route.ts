import { requireAdmin } from '@/lib/auth/guard';
import { noContent, ok, readJson, withErrorHandling } from '@/lib/http';
import { updateMobilisationBody } from '@/server/mobilisations/schemas';
import {
  deleteMobilisation,
  getMobilisation,
  updateMobilisation,
} from '@/server/mobilisations/service';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/v1/admin/mobilisations/{id}: everything, incl. variants and allowed actions. */
export const GET = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const admin = await requireAdmin(req, { permission: 'admin.read' });
  return ok(await getMobilisation((await ctx.params).id, admin));
});

/** PATCH: editor+ (draft, in review, scheduled → back to review); approver+ when live. */
export const PATCH = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const admin = await requireAdmin(req, { permission: 'admin.read' }); // status decides the rest
  const body = await readJson(req, updateMobilisationBody);
  return ok(await updateMobilisation((await ctx.params).id, body, admin));
});

/** DELETE: drafts only, super admin. */
export const DELETE = withErrorHandling(async (req: Request, ctx: Ctx) => {
  const admin = await requireAdmin(req, { permission: 'mobilisation.delete' });
  await deleteMobilisation((await ctx.params).id, admin);
  return noContent();
});

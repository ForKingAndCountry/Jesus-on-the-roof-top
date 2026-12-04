import { requireAdmin } from '@/lib/auth/guard';
import { created, ok, readJson, readQuery, withErrorHandling } from '@/lib/http';
import { createMobilisationBody, listMobilisationsQuery } from '@/server/mobilisations/schemas';
import { createMobilisation, listMobilisations } from '@/server/mobilisations/service';

export const dynamic = 'force-dynamic';

/** GET /api/v1/admin/mobilisations?status=&campaignId=&from=&to=&search=&cursor=&limit= */
export const GET = withErrorHandling(async (req: Request) => {
  await requireAdmin(req, { permission: 'admin.read' });
  return ok(await listMobilisations(readQuery(req, listMobilisationsQuery)));
});

/** POST /api/v1/admin/mobilisations (editor+): creates a draft and its default variant. */
export const POST = withErrorHandling(async (req: Request) => {
  const admin = await requireAdmin(req, { permission: 'mobilisation.write' });
  return created(await createMobilisation(await readJson(req, createMobilisationBody), admin));
});

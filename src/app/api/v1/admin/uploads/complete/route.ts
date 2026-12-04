import { requireAdmin } from '@/lib/auth/guard';
import { created, ok, readJson, withErrorHandling } from '@/lib/http';
import { completeUploadBody } from '@/server/media/schemas';
import { completeUpload } from '@/server/media/service';

export const dynamic = 'force-dynamic';
/** Making the renditions waits on Cloudinary; allow more than the default time. */
export const maxDuration = 60;

/**
 * POST /api/v1/admin/uploads/complete (editor+) { publicId }: checks the uploaded image, makes
 * its renditions and saves the Asset. 201 when created, 200 if it already existed.
 */
export const POST = withErrorHandling(async (req: Request) => {
  const admin = await requireAdmin(req, { permission: 'upload.write' });
  const body = await readJson(req, completeUploadBody);
  const result = await completeUpload(body, admin);
  return result.created ? created(result.asset) : ok(result.asset);
});

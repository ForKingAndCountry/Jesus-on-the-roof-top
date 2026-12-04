import { requireAdmin } from '@/lib/auth/guard';
import { ok, withErrorHandling } from '@/lib/http';
import { createUploadParams } from '@/server/media/service';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/admin/uploads (editor+): signed parameters for a direct browser upload to
 * Cloudinary. Nothing is stored yet; call /admin/uploads/complete after the upload.
 */
export const POST = withErrorHandling(async (req: Request) => {
  await requireAdmin(req, { permission: 'upload.write' });
  return ok(createUploadParams());
});

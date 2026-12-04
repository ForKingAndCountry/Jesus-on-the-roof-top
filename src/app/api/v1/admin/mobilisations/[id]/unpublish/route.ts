import { z } from 'zod';
import { requireAdmin } from '@/lib/auth/guard';
import { ok, readJson, withErrorHandling } from '@/lib/http';
import { unpublish } from '@/server/scheduling/publish';

export const dynamic = 'force-dynamic';

const body = z
  .object({
    reason: z
      .string()
      .trim()
      .min(3, 'Say why it is being unpublished.')
      .max(500, 'Reason must be at most 500 characters.'),
  })
  .strict();

/** POST /api/v1/admin/mobilisations/{id}/unpublish { reason } (approver+): off public at once. */
export const POST = withErrorHandling(
  async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
    const admin = await requireAdmin(req, { permission: 'mobilisation.publish' });
    const { reason } = await readJson(req, body);
    return ok(await unpublish((await ctx.params).id, reason, admin));
  },
);

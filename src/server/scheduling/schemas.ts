import { z } from 'zod';

/** POST /admin/mobilisations/{id}/unpublish */
export const unpublishBody = z
  .object({
    reason: z
      .string()
      .trim()
      .min(3, 'Say why it is being unpublished.')
      .max(500, 'Reason must be at most 500 characters.'),
  })
  .strict();

/** QStash job bodies (signed; /internal/jobs/*). */
export const goLiveJobBody = z.object({
  mobilisationId: z.string().min(1),
  expectedGoLiveAt: z.iso.datetime(),
});
export const endJobBody = z.object({
  mobilisationId: z.string().min(1),
  expectedEndsAt: z.iso.datetime(),
});

import { z } from 'zod';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** Cloudinary public_id we hand out: rooftop/<env>/<random uuid>. */
export const PUBLIC_ID_PATTERN = new RegExp(`^rooftop/(production|preview|development)/${UUID}$`);

export const completeUploadBody = z
  .object({
    publicId: z
      .string()
      .trim()
      .regex(PUBLIC_ID_PATTERN, 'Must be the publicId returned by POST /admin/uploads.'),
  })
  .strict();

export type CompleteUploadInput = z.infer<typeof completeUploadBody>;

import { v2 as cloudinary } from 'cloudinary';
import { getEnv } from '@/lib/env';
import { AppError } from '@/lib/errors';

/**
 * The few Cloudinary calls we make, behind a small interface so tests can swap in a fake.
 * Uses the official SDK for request signing and the Upload/Admin APIs.
 */
export type CloudinaryResource = {
  publicId: string;
  format: string;
  width: number;
  height: number;
  bytes: number;
  etag: string | null;
};

export type EagerResult = {
  transformation: string;
  secureUrl: string;
  width: number;
  height: number;
  bytes: number;
  format: string;
};

export interface CloudinaryClient {
  readonly cloudName: string;
  readonly apiKey: string;
  /** Signature for a signed browser upload (SHA-1 of the sorted params + API secret). */
  sign(params: Record<string, string | number>): string;
  /** The uploaded original's details, or null if Cloudinary has no such image. */
  getResource(publicId: string): Promise<CloudinaryResource | null>;
  /** Generates the given transformations now (eager) and returns them in the same order. */
  generate(publicId: string, transformations: string[]): Promise<EagerResult[]>;
  /** Deletes the original and its derived images (and clears them from the CDN). */
  destroy(publicId: string): Promise<void>;
}

export const mediaNotConfigured = () =>
  new AppError(
    'MEDIA_NOT_CONFIGURED',
    'Image upload is not set up yet (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET).',
    503,
  );

type SdkError = { http_code?: number; error?: { http_code?: number; message?: string } };
const httpCode = (e: unknown) =>
  (e as SdkError)?.http_code ?? (e as SdkError)?.error?.http_code ?? null;

export function createCloudinaryClient(config: {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}): CloudinaryClient {
  const auth = {
    cloud_name: config.cloudName,
    api_key: config.apiKey,
    api_secret: config.apiSecret,
    secure: true,
  };

  return {
    cloudName: config.cloudName,
    apiKey: config.apiKey,

    sign(params) {
      return cloudinary.utils.api_sign_request(params, config.apiSecret);
    },

    async getResource(publicId) {
      try {
        const r = await cloudinary.api.resource(publicId, { ...auth, resource_type: 'image' });
        return {
          publicId: r.public_id,
          format: r.format,
          width: r.width,
          height: r.height,
          bytes: r.bytes,
          etag: r.etag ?? null,
        };
      } catch (error) {
        if (httpCode(error) === 404) return null;
        throw error;
      }
    },

    async generate(publicId, transformations) {
      const r = await cloudinary.uploader.explicit(publicId, {
        ...auth,
        type: 'upload',
        resource_type: 'image',
        eager: transformations.map((t) => ({ raw_transformation: t })),
        eager_async: false,
      });
      const eager = (r.eager ?? []) as {
        transformation: string;
        secure_url: string;
        width: number;
        height: number;
        bytes: number;
        format: string;
      }[];
      if (eager.length !== transformations.length) {
        throw new Error(`Cloudinary returned ${eager.length} of ${transformations.length} sizes.`);
      }
      return eager.map((e, i) => ({
        transformation: transformations[i]!,
        secureUrl: e.secure_url,
        width: e.width,
        height: e.height,
        bytes: e.bytes,
        format: e.format,
      }));
    },

    async destroy(publicId) {
      await cloudinary.uploader.destroy(publicId, {
        ...auth,
        resource_type: 'image',
        invalidate: true,
      });
    },
  };
}

let cached: CloudinaryClient | undefined;

/** The shared client. Throws 503 MEDIA_NOT_CONFIGURED if the Cloudinary keys are missing. */
export function getCloudinary(): CloudinaryClient {
  if (cached) return cached;
  const env = getEnv();
  if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
    throw mediaNotConfigured();
  }
  cached = createCloudinaryClient({
    cloudName: env.CLOUDINARY_CLOUD_NAME,
    apiKey: env.CLOUDINARY_API_KEY,
    apiSecret: env.CLOUDINARY_API_SECRET,
  });
  return cached;
}

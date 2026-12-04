import { DeleteObjectsCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getEnv } from '@/lib/env';
import { AppError } from '@/lib/errors';

/**
 * Cloudflare R2 (S3-compatible) bucket used to serve finished image sizes without bandwidth
 * fees. Only needed when MEDIA_DELIVERY=r2. Behind an interface so tests can use a fake.
 */
export interface ObjectStore {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  delete(keys: string[]): Promise<void>;
  /** Public URL of an object (R2_PUBLIC_BASE_URL + key). */
  publicUrl(key: string): string;
}

/** Renditions never change once made (new image = new asset), so they can be cached forever. */
export const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

export const r2NotConfigured = () =>
  new AppError(
    'R2_NOT_CONFIGURED',
    'R2 delivery is not set up (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_BASE_URL).',
    503,
  );

export function createR2Store(config: {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicBaseUrl: string;
}): ObjectStore {
  const s3 = new S3Client({
    region: 'auto',
    endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
  const base = config.publicBaseUrl.replace(/\/+$/, '');

  return {
    async put(key, body, contentType) {
      await s3.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: IMMUTABLE_CACHE,
        }),
      );
    },
    async delete(keys) {
      if (keys.length === 0) return;
      await s3.send(
        new DeleteObjectsCommand({
          Bucket: config.bucket,
          Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
        }),
      );
    },
    publicUrl(key) {
      return `${base}/${key}`;
    },
  };
}

let cached: ObjectStore | undefined;

/** The shared R2 store, or null if R2 is not configured. */
export function getR2(): ObjectStore | null {
  if (cached) return cached;
  const env = getEnv();
  if (
    !env.R2_ACCOUNT_ID ||
    !env.R2_ACCESS_KEY_ID ||
    !env.R2_SECRET_ACCESS_KEY ||
    !env.R2_BUCKET ||
    !env.R2_PUBLIC_BASE_URL
  ) {
    return null;
  }
  cached = createR2Store({
    accountId: env.R2_ACCOUNT_ID,
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    bucket: env.R2_BUCKET,
    publicBaseUrl: env.R2_PUBLIC_BASE_URL,
  });
  return cached;
}

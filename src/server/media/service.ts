import { randomUUID } from 'node:crypto';
import { Prisma } from '@/generated/prisma/client';
import { getDb } from '@/lib/db';
import { getEnv } from '@/lib/env';
import { AppError, businessRule, conflict, notFound, validation } from '@/lib/errors';
import { recordAudit } from '@/server/audit/service';
import { getCloudinary, type CloudinaryClient, type CloudinaryResource } from './cloudinary';
import { getR2, r2NotConfigured, type ObjectStore } from './r2';
import {
  ALLOWED_FORMATS,
  cloudinaryUrl,
  fittedSize,
  getDeliveryUrl,
  MAX_BYTES,
  MIN_WIDTH,
  parseRenditions,
  r2KeyFor,
  RENDITION_KEYS,
  RENDITIONS,
  SHARE_MAX_BYTES,
  SHARE_QUALITY_STEPS,
  transformationFor,
  type KnownRenditionKey,
  type Rendition,
  type Renditions,
} from './renditions';
import { assetRepo, type AssetRow } from './repo';
import type { CompleteUploadInput } from './schemas';
import { checkOriginal, mimeTypeFor } from './validate';
import { log } from '@/lib/log';

export type Actor = { id: string; ip: string | null };

/** Outside services, swappable in tests. */
export type MediaDeps = {
  cloudinary: () => CloudinaryClient;
  r2: () => ObjectStore | null;
  fetch: typeof fetch;
  deliveryMode: () => 'cloudinary' | 'r2';
  /** "production" | "preview" | "development": the Cloudinary sub-folder. */
  envName: () => string;
  now: () => Date;
};

export const defaultMediaDeps: MediaDeps = {
  cloudinary: getCloudinary,
  r2: getR2,
  fetch: (...args) => fetch(...args),
  deliveryMode: () => getEnv().MEDIA_DELIVERY,
  envName: () =>
    getEnv().VERCEL_ENV ?? (getEnv().NODE_ENV === 'production' ? 'production' : 'development'),
  now: () => new Date(),
};

/** A signed Cloudinary upload stays valid for one hour after its timestamp. */
const SIGNATURE_LIFETIME_SECONDS = 60 * 60;

// ───────────────────────────── DTO ─────────────────────────────

export type AssetDto = {
  id: string;
  provider: string;
  originalKey: string;
  mimeType: string;
  width: number;
  height: number;
  bytes: number;
  renditions: Record<
    string,
    {
      /** The URL to use, following MEDIA_DELIVERY. */
      url: string;
      width: number;
      height: number;
      bytes: number | null;
      format: string;
      cloudinaryUrl: string;
      r2Url: string | null;
    }
  >;
  createdById: string | null;
  createdAt: string;
  /** Only on GET: mobilisations whose variants use this image. */
  usedBy?: { mobilisationId: string; status: string }[];
};

export function toAssetDto(a: AssetRow, mode: 'cloudinary' | 'r2'): AssetDto {
  const renditions = parseRenditions(a.renditions);
  return {
    id: a.id,
    provider: a.provider,
    originalKey: a.originalKey,
    mimeType: a.mimeType,
    width: a.width,
    height: a.height,
    bytes: a.bytes,
    renditions: Object.fromEntries(
      orderedEntries(renditions).map(([name, r]) => [
        name,
        {
          url: getDeliveryUrl(renditions, name, mode)!,
          width: r.width,
          height: r.height,
          bytes: r.bytes ?? null,
          format: r.format,
          cloudinaryUrl: r.url,
          r2Url: r.mirror?.url ?? null,
        },
      ]),
    ),
    createdById: a.createdById,
    createdAt: a.createdAt.toISOString(),
  };
}

/** Known sizes first in a fixed order, then any others (jsonb does not keep key order). */
function orderedEntries(renditions: Renditions) {
  const known: readonly string[] = RENDITION_KEYS;
  return Object.entries(renditions).sort(([a], [b]) => {
    const ia = known.indexOf(a);
    const ib = known.indexOf(b);
    return (ia === -1 ? known.length : ia) - (ib === -1 ? known.length : ib) || a.localeCompare(b);
  });
}

/** What the audit log keeps about an asset (no URLs: they are derived). */
const snapshot = (a: AssetRow) => ({
  originalKey: a.originalKey,
  mimeType: a.mimeType,
  width: a.width,
  height: a.height,
  bytes: a.bytes,
});

// ───────────────────────────── 1. Signed upload ─────────────────────────────

/**
 * Parameters for a direct browser → Cloudinary upload. The file never passes through our
 * server. The browser POSTs `fields` + `file` as multipart/form-data to `uploadUrl`, then calls
 * POST /admin/uploads/complete with the publicId.
 */
export function createUploadParams(deps: MediaDeps = defaultMediaDeps) {
  const client = deps.cloudinary();
  const folder = `rooftop/${deps.envName()}`;
  // The folder is part of the public_id itself, so it works in both Cloudinary folder modes.
  const publicId = `${folder}/${randomUUID()}`;
  const timestamp = Math.floor(deps.now().getTime() / 1000);
  const allowedFormats = ALLOWED_FORMATS.join(',');
  const signature = client.sign({
    allowed_formats: allowedFormats,
    public_id: publicId,
    timestamp,
  });

  return {
    uploadUrl: `https://api.cloudinary.com/v1_1/${client.cloudName}/image/upload`,
    cloudName: client.cloudName,
    apiKey: client.apiKey,
    timestamp,
    signature,
    folder,
    publicId,
    allowedFormats: [...ALLOWED_FORMATS],
    expiresAt: new Date((timestamp + SIGNATURE_LIFETIME_SECONDS) * 1000).toISOString(),
    /** Checked after upload; shown here so the admin UI can check before uploading. */
    limits: { minWidth: MIN_WIDTH, maxBytes: MAX_BYTES },
    /** Send exactly these form fields (plus `file`). */
    fields: {
      api_key: client.apiKey,
      timestamp: String(timestamp),
      signature,
      public_id: publicId,
      allowed_formats: allowedFormats,
    },
  };
}

// ───────────────────────────── 2–3. Complete: validate + renditions ─────────────────────────────

/**
 * Checks the uploaded original, makes every rendition, and saves the Asset. Invalid images are
 * deleted from Cloudinary. Calling it again for the same publicId returns the same asset.
 */
export async function completeUpload(
  input: CompleteUploadInput,
  actor: Actor,
  deps: MediaDeps = defaultMediaDeps,
): Promise<{ asset: AssetDto; created: boolean }> {
  const mode = deps.deliveryMode();
  const folder = `rooftop/${deps.envName()}/`;
  if (!input.publicId.startsWith(folder)) {
    throw validation('The request is not valid.', [
      {
        path: 'publicId',
        code: 'wrong_folder',
        message: `Must be an upload from this environment (${folder}...).`,
      },
    ]);
  }

  const existing = await assetRepo.findByKey(input.publicId);
  if (existing) return { asset: toAssetDto(existing, mode), created: false };

  const client = deps.cloudinary();
  const original = await client.getResource(input.publicId);
  if (!original) {
    throw new AppError(
      'UPLOAD_NOT_FOUND',
      'No uploaded image with this publicId. Upload the file to Cloudinary first.',
      404,
    );
  }

  const problems = checkOriginal(original);
  if (problems.length) await reject(client, original, problems);

  const renditions = await makeRenditions(client, original, deps);

  try {
    const asset = await getDb().$transaction(async (tx) => {
      const a = await assetRepo.create(
        {
          provider: 'cloudinary',
          originalKey: original.publicId,
          mimeType: mimeTypeFor(original.format),
          width: original.width,
          height: original.height,
          bytes: original.bytes,
          checksum: original.etag,
          renditions,
          createdById: actor.id,
        },
        tx,
      );
      await recordAudit(
        {
          adminId: actor.id,
          action: 'asset.create',
          entityType: 'asset',
          entityId: a.id,
          after: snapshot(a),
          ip: actor.ip,
        },
        tx,
      );
      return a;
    });
    return { asset: toAssetDto(asset, mode), created: true };
  } catch (error) {
    // Two "complete" calls for the same upload at once: the other one won; return its asset.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const winner = await assetRepo.findByKey(input.publicId);
      if (winner) return { asset: toAssetDto(winner, mode), created: false };
    }
    throw error;
  }
}

async function reject(
  client: CloudinaryClient,
  original: CloudinaryResource,
  problems: { code: string; message: string }[],
): Promise<never> {
  await client.destroy(original.publicId);
  throw businessRule('IMAGE_REJECTED', problems.map((p) => p.message).join(' '), {
    problems,
    image: {
      format: original.format,
      width: original.width,
      height: original.height,
      bytes: original.bytes,
    },
  });
}

/** Exported for tests. */
export async function makeRenditions(
  client: CloudinaryClient,
  original: CloudinaryResource,
  deps: MediaDeps,
): Promise<Renditions> {
  const renditions: Renditions = {};

  // share + og have a fixed format, so Cloudinary makes them now (eager) and reports their size.
  const shareT = (quality: string) => transformationFor(RENDITIONS.share, { quality });
  const ogT = transformationFor(RENDITIONS.og);
  const first = await client.generate(original.publicId, [shareT(SHARE_QUALITY_STEPS[0]), ogT]);
  let share = first[0]!;
  const og = first[1]!;

  // The share image must stay ≤ 1.5 MB: lower the quality a step at a time.
  for (const quality of SHARE_QUALITY_STEPS.slice(1)) {
    if (share.bytes <= SHARE_MAX_BYTES) break;
    share = (await client.generate(original.publicId, [shareT(quality)]))[0]!;
  }
  if (share.bytes > SHARE_MAX_BYTES) {
    await reject(client, original, [
      {
        code: 'SHARE_IMAGE_TOO_LARGE',
        message:
          'This image is too detailed to share under 1.5 MB. Use a simpler or smaller image.',
      },
    ]);
  }

  for (const [name, result] of [
    ['share', share],
    ['og', og],
  ] as const) {
    renditions[name] = {
      url: result.secureUrl,
      format: result.format,
      width: result.width,
      height: result.height,
      bytes: result.bytes,
      provider: 'cloudinary',
      transformation: result.transformation,
    };
  }

  // display sizes use f_auto (AVIF/WebP/JPEG per browser), which can't be made in advance:
  // request each format once now so they are cached before go-live.
  const autoSized: KnownRenditionKey[] = ['display', 'display_small'];
  for (const name of autoSized) {
    const spec = RENDITIONS[name];
    const transformation = transformationFor(spec);
    renditions[name] = {
      url: cloudinaryUrl(client.cloudName, transformation, original.publicId),
      format: 'auto',
      ...fittedSize(original, spec.box),
      provider: 'cloudinary',
      transformation,
    };
  }
  await warm(
    autoSized.map((n) => renditions[n]!.url),
    deps,
  );

  return Object.fromEntries(orderedEntries(renditions));
}

const WARM_ACCEPT_HEADERS = ['image/avif,image/webp,*/*', 'image/webp,*/*', 'image/jpeg,*/*'];

/** Best effort: a failed warm-up only means the first viewer waits a moment longer. */
async function warm(urls: string[], deps: MediaDeps) {
  await Promise.allSettled(
    urls.flatMap((url) =>
      WARM_ACCEPT_HEADERS.map(async (accept) => {
        const res = await deps.fetch(url, {
          headers: { accept },
          signal: AbortSignal.timeout(15_000),
        });
        await res.body?.cancel();
      }),
    ),
  );
}

// ───────────────────────────── 5. Read + delete ─────────────────────────────

export async function getAsset(id: string, deps: MediaDeps = defaultMediaDeps): Promise<AssetDto> {
  const asset = await assetRepo.findByIdWithUsage(id);
  if (!asset) throw notFound('Asset');
  return { ...toAssetDto(asset, deps.deliveryMode()), usedBy: usage(asset) };
}

function usage(asset: NonNullable<Awaited<ReturnType<typeof assetRepo.findByIdWithUsage>>>) {
  const seen = new Map<string, string>();
  for (const item of asset.mediaItems) {
    const m = item.variant.mobilisation;
    seen.set(m.id, m.status);
  }
  return [...seen].map(([mobilisationId, status]) => ({ mobilisationId, status }));
}

/**
 * Deletes an image. Refused (409 ASSET_IN_USE) while any non-draft mobilisation uses it;
 * draft variants that use it lose the image. Cloudinary/R2 copies are removed afterwards.
 */
export async function deleteAsset(
  id: string,
  actor: Actor,
  deps: MediaDeps = defaultMediaDeps,
): Promise<void> {
  const asset = await assetRepo.findByIdWithUsage(id);
  if (!asset) throw notFound('Asset');

  const usedBy = usage(asset);
  const blocking = usedBy.filter((u) => u.status !== 'draft');
  if (blocking.length) {
    throw conflict(
      'ASSET_IN_USE',
      'This image is used by a mobilisation that is no longer a draft, so it cannot be deleted.',
      { mobilisationIds: blocking.map((b) => b.mobilisationId) },
    );
  }

  await getDb().$transaction(async (tx) => {
    await assetRepo.deleteWithDraftUsage(
      id,
      asset.mediaItems.map((m) => m.id),
      tx,
    );
    await recordAudit(
      {
        adminId: actor.id,
        action: 'asset.delete',
        entityType: 'asset',
        entityId: id,
        before: { ...snapshot(asset), removedFromDrafts: usedBy.map((u) => u.mobilisationId) },
        ip: actor.ip,
      },
      tx,
    );
  });

  // The database is the source of truth; leftover files are harmless, so don't fail on them.
  const mirrorKeys = Object.values(parseRenditions(asset.renditions))
    .map((r) => r.mirror?.key)
    .filter((k): k is string => Boolean(k));
  const cleanups = await Promise.allSettled([
    deps.cloudinary().destroy(asset.originalKey),
    mirrorKeys.length ? deps.r2()?.delete(mirrorKeys) : undefined,
  ]);
  for (const c of cleanups) {
    if (c.status === 'rejected') log.error('[media] cleanup after delete failed', c.reason);
  }
}

// ───────────────────────────── 4. R2 mirror ─────────────────────────────

const MIME: Record<string, string> = { jpg: 'image/jpeg', webp: 'image/webp' };

/**
 * Copies each rendition to R2 once and records its R2 URL. Safe to call again (already mirrored
 * renditions are skipped). Module 6 calls this before go-live when MEDIA_DELIVERY=r2.
 */
export async function mirrorAssetToR2(
  assetId: string,
  deps: MediaDeps = defaultMediaDeps,
): Promise<AssetDto> {
  const store = deps.r2();
  if (!store) throw r2NotConfigured();
  const asset = await assetRepo.findById(assetId);
  if (!asset) throw notFound('Asset');

  const renditions = parseRenditions(asset.renditions);
  const todo = Object.entries(renditions).filter(
    ([name, r]) => !r.mirror && name in RENDITIONS,
  ) as [KnownRenditionKey, Rendition][];
  if (todo.length === 0) return toAssetDto(asset, deps.deliveryMode());

  await Promise.all(
    todo.map(async ([name, r]) => {
      const spec = RENDITIONS[name];
      // R2 can't choose a format per browser, so f_auto sizes are stored as WebP.
      const source =
        r.format === 'auto'
          ? cloudinaryUrl(
              deps.cloudinary().cloudName,
              transformationFor(spec, { format: spec.mirrorFormat }),
              asset.originalKey,
            )
          : r.url;
      const res = await deps.fetch(source, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`Downloading ${name} from Cloudinary failed (${res.status}).`);
      const body = new Uint8Array(await res.arrayBuffer());
      const key = r2KeyFor(asset.id, name);
      await store.put(key, body, MIME[spec.mirrorFormat]!);
      renditions[name] = {
        ...r,
        mirror: { url: store.publicUrl(key), key },
        ...(r.format === 'auto' ? {} : { bytes: r.bytes ?? body.byteLength }),
      };
    }),
  );

  const updated = await assetRepo.updateRenditions(asset.id, renditions);
  return toAssetDto(updated, deps.deliveryMode());
}

import { z } from 'zod';

/**
 * The image sizes the share page needs, all made by Cloudinary from the uploaded original,
 * and the typed shape of Asset.renditions (a JSON column).
 *
 * Keys in the JSON are data, not a fixed list, so new sizes can be added without a migration.
 * Every rendition keeps the aspect ratio and is never cropped (c_limit shrinks to fit, c_pad
 * adds a border). Cloudinary strips metadata (EXIF, GPS) from transformed images by default.
 */

export const RENDITION_KEYS = ['display', 'display_small', 'share', 'og'] as const;
export type KnownRenditionKey = (typeof RENDITION_KEYS)[number];

/** Rules for the uploaded original. */
export const ALLOWED_FORMATS = ['jpg', 'png', 'webp'] as const;
export const MIN_WIDTH = 1080;
/** 10 MB: Cloudinary's free plan refuses bigger image uploads anyway (decision D45). */
export const MAX_BYTES = 10 * 1024 * 1024;

/** The share image is what people post; platforms reject or recompress big files. */
export const SHARE_MAX_BYTES = 1.5 * 1024 * 1024;
/** Tried in order until the share image fits under SHARE_MAX_BYTES. */
export const SHARE_QUALITY_STEPS = ['q_auto:good', 'q_80', 'q_70', 'q_60', 'q_50'] as const;

export type RenditionSpec = {
  /** Size/padding part of the transformation. */
  resize: string;
  /**
   * 'auto' = f_auto: Cloudinary picks AVIF/WebP/JPEG per browser at delivery time. Those can't
   * be generated in advance as eager transformations, so they are warmed by requesting them.
   */
  format: 'auto' | 'jpg';
  quality: string;
  /** Format used when the rendition is copied to R2, which can't pick a format per browser. */
  mirrorFormat: 'webp' | 'jpg';
  /** Box the image is fitted into; used to work out the output size. */
  box: { width: number; height: number | null; pad: boolean };
};

export const RENDITIONS: Record<KnownRenditionKey, RenditionSpec> = {
  display: {
    resize: 'c_limit,w_1080',
    format: 'auto',
    quality: 'q_auto',
    mirrorFormat: 'webp',
    box: { width: 1080, height: null, pad: false },
  },
  display_small: {
    resize: 'c_limit,w_640',
    format: 'auto',
    quality: 'q_auto',
    mirrorFormat: 'webp',
    box: { width: 640, height: null, pad: false },
  },
  share: {
    resize: 'c_limit,w_1080,h_1920',
    format: 'jpg',
    quality: SHARE_QUALITY_STEPS[0],
    mirrorFormat: 'jpg',
    box: { width: 1080, height: 1920, pad: false },
  },
  og: {
    resize: 'c_pad,w_1200,h_630,b_auto',
    format: 'jpg',
    quality: 'q_auto',
    mirrorFormat: 'jpg',
    box: { width: 1200, height: 630, pad: true },
  },
};

/** Cloudinary transformation string, e.g. "c_limit,w_1080/f_auto,q_auto". */
export function transformationFor(
  spec: RenditionSpec,
  overrides: { format?: string; quality?: string } = {},
): string {
  return `${spec.resize}/f_${overrides.format ?? spec.format},${overrides.quality ?? spec.quality}`;
}

/** Output size for a box: padded boxes are exact; limited boxes shrink only, keeping the ratio. */
export function fittedSize(
  original: { width: number; height: number },
  box: RenditionSpec['box'],
): { width: number; height: number } {
  if (box.pad) return { width: box.width, height: box.height ?? box.width };
  const scale = Math.min(
    1,
    box.width / original.width,
    box.height ? box.height / original.height : 1,
  );
  return {
    width: Math.round(original.width * scale),
    height: Math.round(original.height * scale),
  };
}

/** Public delivery URL for an image in Cloudinary. */
export function cloudinaryUrl(cloudName: string, transformation: string, publicId: string) {
  return `https://res.cloudinary.com/${cloudName}/image/upload/${transformation}/${publicId}`;
}

export const renditionSchema = z.object({
  /** Where the rendition is stored and served from by default (Cloudinary delivery URL). */
  url: z.url(),
  format: z.string().min(1), // e.g. "jpg", "webp", or "auto" for Cloudinary f_auto
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().nonnegative().optional(), // unknown for f_auto (varies per browser)
  provider: z.enum(['cloudinary', 'r2']),
  /** Cloudinary transformation that made it (Module 4). */
  transformation: z.string().optional(),
  /** Copy on Cloudflare R2, set by mirrorAssetToR2 (Module 4; called by Module 6). */
  mirror: z.object({ url: z.url(), key: z.string().min(1) }).optional(),
});

export const renditionsSchema = z.record(z.string().min(1), renditionSchema);

export type Rendition = z.infer<typeof renditionSchema>;
export type Renditions = z.infer<typeof renditionsSchema>;

/** Parse the JSON column. Throws if the stored data is not in the expected shape. */
export function parseRenditions(value: unknown): Renditions {
  return renditionsSchema.parse(value ?? {});
}

/** R2 object key for a rendition. */
export function r2KeyFor(assetId: string, name: KnownRenditionKey): string {
  return `rooftop/${assetId}/${name}.${RENDITIONS[name].mirrorFormat}`;
}

/** Picks the URL to serve, following MEDIA_DELIVERY. Falls back to Cloudinary if not mirrored. */
export function getDeliveryUrl(
  renditions: Renditions,
  name: string,
  mode: 'cloudinary' | 'r2',
): string | null {
  const r = renditions[name];
  if (!r) return null;
  return mode === 'r2' && r.mirror ? r.mirror.url : r.url;
}

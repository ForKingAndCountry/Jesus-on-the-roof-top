import type { CloudinaryResource } from './cloudinary';
import { ALLOWED_FORMATS, MAX_BYTES, MIN_WIDTH } from './renditions';

export type ImageProblem = { code: string; message: string };

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Every reason the uploaded original can't be used (empty list = fine). */
export function checkOriginal(r: Pick<CloudinaryResource, 'format' | 'width' | 'bytes'>) {
  const problems: ImageProblem[] = [];
  if (!(ALLOWED_FORMATS as readonly string[]).includes(r.format.toLowerCase())) {
    problems.push({
      code: 'IMAGE_FORMAT_NOT_ALLOWED',
      message: `The image is ${r.format.toUpperCase()}; use JPG, PNG or WebP.`,
    });
  }
  if (r.width < MIN_WIDTH) {
    problems.push({
      code: 'IMAGE_TOO_SMALL',
      message: `The image is ${r.width} px wide; it must be at least ${MIN_WIDTH} px wide.`,
    });
  }
  if (r.bytes > MAX_BYTES) {
    problems.push({
      code: 'IMAGE_TOO_LARGE',
      message: `The image is ${mb(r.bytes)}; the limit is ${mb(MAX_BYTES)}.`,
    });
  }
  return problems;
}

/** MIME type stored on the Asset. */
export function mimeTypeFor(format: string): string {
  const f = format.toLowerCase();
  return f === 'jpg' || f === 'jpeg' ? 'image/jpeg' : `image/${f}`;
}

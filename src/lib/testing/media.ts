import type { CloudinaryClient, CloudinaryResource, EagerResult } from '@/server/media/cloudinary';
import type { ObjectStore } from '@/server/media/r2';

/**
 * Test-only fakes for Cloudinary and R2. The fake Cloudinary holds "uploaded" images in memory
 * and records every call; `shareBytes` lets a test decide how big each share-quality step is.
 */
export function fakeCloudinary(
  opts: { shareBytes?: (transformation: string) => number } = {},
): CloudinaryClient & {
  images: Map<string, CloudinaryResource>;
  destroyed: string[];
  generated: string[][];
  upload(r: Partial<CloudinaryResource> & { publicId: string }): CloudinaryResource;
} {
  const images = new Map<string, CloudinaryResource>();
  const destroyed: string[] = [];
  const generated: string[][] = [];
  const cloudName = 'demo-cloud';

  return {
    cloudName,
    apiKey: 'test-key',
    images,
    destroyed,
    generated,
    upload(r) {
      const image = {
        format: 'jpg',
        width: 2000,
        height: 2500,
        bytes: 3_000_000,
        etag: 'etag-1',
        ...r,
      };
      images.set(r.publicId, image);
      return image;
    },
    sign: (params) => `signed(${Object.keys(params).sort().join(',')})`,
    async getResource(publicId) {
      return images.get(publicId) ?? null;
    },
    async generate(publicId, transformations) {
      const image = images.get(publicId);
      if (!image) throw new Error(`no image ${publicId}`);
      generated.push(transformations);
      return transformations.map((t): EagerResult => {
        const isOg = t.startsWith('c_pad');
        const scale = Math.min(1, 1080 / image.width, 1920 / image.height);
        return {
          transformation: t,
          secureUrl: `https://res.cloudinary.com/${cloudName}/image/upload/${t}/${publicId}.jpg`,
          width: isOg ? 1200 : Math.round(image.width * scale),
          height: isOg ? 630 : Math.round(image.height * scale),
          bytes: isOg ? 120_000 : (opts.shareBytes?.(t) ?? 600_000),
          format: 'jpg',
        };
      });
    },
    async destroy(publicId) {
      destroyed.push(publicId);
      images.delete(publicId);
    },
  };
}

export function fakeR2(): ObjectStore & {
  objects: Map<string, { body: Uint8Array; contentType: string }>;
} {
  const objects = new Map<string, { body: Uint8Array; contentType: string }>();
  return {
    objects,
    async put(key, body, contentType) {
      objects.set(key, { body, contentType });
    },
    async delete(keys) {
      for (const k of keys) objects.delete(k);
    },
    publicUrl: (key) => `https://media.example.org/${key}`,
  };
}

/** A fetch that answers Cloudinary delivery URLs with a few bytes and records them. */
export function fakeImageFetch() {
  const requested: { url: string; accept: string | null }[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    requested.push({ url, accept: new Headers(init?.headers).get('accept') });
    return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
  }) as typeof fetch;
  return Object.assign(fn, { requested });
}

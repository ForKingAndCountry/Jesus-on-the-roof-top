/**
 * End-to-end check of image upload (Module 4) with a real image and a real Cloudinary account:
 *
 *   pnpm media:upload <image file> [cookie jar] [base url]
 *   pnpm media:upload ./photo.jpg jar.txt http://localhost:3000
 *
 * 1. POST /api/v1/admin/uploads           → signed upload parameters
 * 2. POST the file straight to Cloudinary (the file never passes through our server)
 * 3. POST /api/v1/admin/uploads/complete   → validated Asset with its rendition URLs
 *
 * The cookie jar is the one curl writes when you sign in (curl -c jar.txt ...); the signed-in
 * admin must be an editor or above with two-factor set up.
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

const [file, jarPath = 'jar.txt', base = 'http://localhost:3000'] = process.argv.slice(2);
if (!file) {
  console.error('Usage: pnpm media:upload <image file> [cookie jar] [base url]');
  process.exit(1);
}

/** Cookie header from a curl (Netscape format) cookie jar. */
async function cookieHeader(path: string) {
  const lines = (await readFile(path, 'utf8')).split(/\r?\n/);
  return lines
    .map((l) => l.replace(/^#HttpOnly_/, ''))
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split('\t'))
    .filter((f) => f.length >= 7)
    .map((f) => `${f[5]}=${f[6]}`)
    .join('; ');
}

async function api(path: string, cookie: string, body?: unknown) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${path} → ${res.status} ${JSON.stringify(json)}`);
  return json;
}

async function main() {
  const cookie = await cookieHeader(jarPath);

  console.log('1. Asking for upload parameters...');
  const params = await api('/admin/uploads', cookie);

  console.log(`2. Uploading ${basename(file!)} to Cloudinary as ${params.publicId}...`);
  const form = new FormData();
  for (const [k, v] of Object.entries(params.fields as Record<string, string>)) form.set(k, v);
  form.set('file', new Blob([await readFile(file!)]), basename(file!));
  const up = await fetch(params.uploadUrl, { method: 'POST', body: form });
  const upJson = await up.json();
  if (!up.ok) throw new Error(`Cloudinary upload → ${up.status} ${JSON.stringify(upJson)}`);

  console.log('3. Completing (checks + renditions)...');
  const asset = await api('/admin/uploads/complete', cookie, { publicId: params.publicId });
  console.log(`\nAsset ${asset.id}: ${asset.width}×${asset.height}, ${asset.bytes} bytes`);
  for (const [name, r] of Object.entries(asset.renditions as Record<string, Json>)) {
    console.log(`  ${name.padEnd(14)} ${r.width}×${r.height} ${r.bytes ?? '?'} B  ${r.url}`);
  }
}
type Json = Record<string, unknown>;

main().catch((error) => {
  console.error(`\nFailed: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});

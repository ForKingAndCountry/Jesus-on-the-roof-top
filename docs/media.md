# Images: upload, sizes and delivery (Module 4)

## How an upload works

```text
admin browser ── 1. POST /api/v1/admin/uploads ─────────────▶ our API   (signed parameters)
admin browser ── 2. POST file + fields to uploadUrl ────────▶ Cloudinary (file never touches our server)
admin browser ── 3. POST /api/v1/admin/uploads/complete ────▶ our API   (checks, sizes, Asset row)
```

1. `POST /admin/uploads` (editor+) returns `uploadUrl`, `publicId` (`rooftop/<env>/<random uuid>`),
   `expiresAt` (1 hour) and `fields`. Send **exactly** those fields plus `file` as
   `multipart/form-data` to `uploadUrl`. Cloudinary refuses anything but JPG, PNG and WebP.
2. `POST /admin/uploads/complete` `{ "publicId": "..." }` (editor+):
   - checks the original: JPG/PNG/WebP, at least **1080 px wide**, at most **10 MB**.
     If not, the image is deleted from Cloudinary and the answer is `422 IMAGE_REJECTED` with
     every reason in `details.problems`;
   - makes the sizes below and saves the Asset (`201`; calling again returns the same asset, `200`).
3. `GET /admin/assets/{id}` (any admin): the asset, the URL to use for each size, and
   `usedBy` (mobilisations that show it).
4. `DELETE /admin/assets/{id}` (editor+): `409 ASSET_IN_USE` while a mobilisation that is not a
   draft uses it. Drafts that use it simply lose the image.

## Sizes (renditions)

Never cropped, aspect ratio kept, metadata (EXIF/GPS) stripped by Cloudinary.

| Name            | Cloudinary transformation                 | Made                         |
| --------------- | ----------------------------------------- | ---------------------------- |
| `display`       | `c_limit,w_1080/f_auto,q_auto`            | requested once per format \* |
| `display_small` | `c_limit,w_640/f_auto,q_auto`             | requested once per format \* |
| `share`         | `c_limit,w_1080,h_1920/f_jpg,q_auto:good` | in advance (eager), ≤ 1.5 MB |
| `og`            | `c_pad,w_1200,h_630,b_auto/f_jpg,q_auto`  | in advance (eager)           |

If `share` is over 1.5 MB, the quality steps down (`q_80`, `q_70`, `q_60`, `q_50`); if it still
doesn't fit, the image is rejected (`SHARE_IMAGE_TOO_LARGE`).

\* `f_auto` lets Cloudinary send AVIF, WebP or JPEG depending on the browser. Cloudinary can't
make those in advance as eager transformations, so after the upload we request each size once as
AVIF, WebP and JPEG; the copies are then cached before go-live.

## Delivery switch: `MEDIA_DELIVERY`

- `cloudinary` (default): every URL is a Cloudinary URL.
- `r2`: `mirrorAssetToR2(assetId)` copies each size once to the R2 bucket as
  `rooftop/<assetId>/<size>.<ext>` with `Cache-Control: public, max-age=31536000, immutable`, and
  URLs point there. Sizes not mirrored yet fall back to Cloudinary. Module 6 calls the mirror
  before go-live. R2 can't choose a format per browser, so the display sizes are stored as WebP.
- To be able to switch to `r2` during a moment, mirror beforehand while still on `cloudinary`:
  `POST /api/v1/admin/mobilisations/{id}/mirror` (approver) copies every image of the
  mobilisation and answers `{ assets, mirrored, failed: [{ assetId, message }], delivery }`.
  Safe to repeat (already-mirrored sizes are skipped). Runbook: docs/runbook-moment.md.

Public APIs must never reference an asset before its mobilisation is live (Module 7).

## Setup

### Cloudinary (needed for uploads)

1. Sign up at cloudinary.com (free plan).
2. Console → **Settings → API Keys**: copy the cloud name, API key and API secret into
   `.env.local` (and Vercel → Project → Settings → Environment Variables):
   `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`.
3. Nothing else to configure: no upload preset is needed (uploads are signed).

Until these are set, the upload endpoints answer `503 MEDIA_NOT_CONFIGURED`.

The 10 MB limit matches Cloudinary's free plan, which refuses bigger image uploads at step 2.

### Cloudflare R2 (only for `MEDIA_DELIVERY=r2`)

1. Cloudflare dashboard → **R2** → create a bucket (e.g. `rooftop-media`).
2. Bucket → **Settings → Public access**: connect a custom domain (recommended) or enable the
   r2.dev URL. That URL is `R2_PUBLIC_BASE_URL` (no trailing slash).
3. R2 → **Manage API tokens** → create a token with _Object Read & Write_ on that bucket. Copy
   the access key ID and secret, and your account ID, into `R2_ACCESS_KEY_ID`,
   `R2_SECRET_ACCESS_KEY`, `R2_ACCOUNT_ID`; set `R2_BUCKET`.

## End-to-end check with a real image

```bash
pnpm dev
# sign in as an editor+ with two-factor set up, saving the cookie (see Module 2 notes):
curl -c jar.txt -X POST http://localhost:3000/api/v1/admin/auth/sign-in/email \
  -H "content-type: application/json" -d '{"email":"you@example.org","password":"..."}'
curl -b jar.txt -c jar.txt -X POST http://localhost:3000/api/v1/admin/auth/two-factor/verify-totp \
  -H "content-type: application/json" -d '{"code":"123456"}'

pnpm media:upload ./photo.jpg jar.txt
```

The script prints the asset and the URL of each size; open them to check. Try a 800 px wide
image or a GIF to see the 422 answer (and the file disappear from Cloudinary's Media Library).

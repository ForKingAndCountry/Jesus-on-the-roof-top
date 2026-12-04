# Platforms and settings (Module 8)

The share buttons and the site-wide settings are data, managed from the admin by **super admins**
(`platforms.manage`, `settings.manage`). Every change is audit-logged and purges the public cache.

## Share methods (`src/server/platforms/methods.ts`)

A platform's `methods` is an ordered list, best first. The share page uses the first method the
visitor's device supports.

| Method          | Config                 | What the share page does                                                |
| --------------- | ---------------------- | ----------------------------------------------------------------------- |
| `native-file`   | `{}`                   | Phone share sheet with the image file (+ caption where supported)       |
| `web-intent`    | `{ urlTemplate }`      | Opens the URL with `{caption}` and `{url}` replaced (URL-encoded)       |
| `download-open` | `{ appUrl?, hintKey }` | Downloads the image, copies the caption, opens `appUrl`, shows the hint |

Rules (each failure is a 400 with the field path, e.g. `methods.1.config.urlTemplate`):

- `urlTemplate`: a full `https://` URL using only `{caption}` and/or `{url}` (at least one).
  WhatsApp: `https://wa.me/?text={caption}%20{url}`; Facebook:
  `https://www.facebook.com/sharer/sharer.php?u={url}`.
- `appUrl`: an app link such as `instagram://app` or `snssdk1233://`, or `https://…`. Never
  `javascript:`, `data:`, `file:`, `http:` and similar.
- `hintKey`: a translation key such as `share.hint.instagram` (the text lives in the frontend).
- 1 to 10 methods; unknown method ids or extra config fields are rejected.

Adding a new kind of method = one entry in the registry plus the frontend code that performs it.
If a method is ever removed from the registry, stored entries using it are skipped by the public
endpoint (a platform left with none is hidden) rather than breaking the buttons.

## Endpoints

| Endpoint                              | Who         | Notes                                                                        |
| ------------------------------------- | ----------- | ---------------------------------------------------------------------------- |
| `GET /api/v1/admin/platforms`         | super admin | All platforms, enabled or not, in order                                      |
| `POST /api/v1/admin/platforms`        | super admin | `{ key, label, methods, enabled?, position?, hintKey? }`; **off by default** |
| `PATCH /api/v1/admin/platforms/{key}` | super admin | Any of `label, enabled, position, methods, hintKey`; the key never changes   |
| `GET /api/v1/platforms`               | public      | Enabled platforms: `{ platforms: [{ key, label, hintKey, methods }] }`       |
| `GET /api/v1/admin/settings`          | super admin | All settings                                                                 |
| `PATCH /api/v1/admin/settings`        | super admin | Any subset of the keys below                                                 |
| `GET /api/v1/site`                    | public      | `{ siteNotice, defaultLocale }` only                                         |

**Positions** are always 1..n. Setting `position: 1` puts that platform first and shifts the
others down; a position past the end puts it last. Resending unchanged values writes nothing and
logs nothing. Keys are permanent because statistics (Module 9/10) are recorded per key; to retire
a platform, switch it off.

## Settings (`src/server/settings/schemas.ts`)

| Key                  | Type / rule                                                    | Default | Public      |
| -------------------- | -------------------------------------------------------------- | ------- | ----------- |
| `approvalRequired`   | boolean                                                        | `true`  | no          |
| `shareWindowMinutes` | whole minutes, 1 to 10080 (7 days)                             | `60`    | via content |
| `captionFooter`      | text ≤ 300, appended to public captions after a blank line     | `""`    | via content |
| `siteNotice`         | `{ text (1–280), level: info \| warning \| urgent }` or `null` | `null`  | yes         |
| `defaultLocale`      | locale such as `en`, `fr`, `pt-BR`                             | `"en"`  | yes         |

A stored value that doesn't validate (e.g. edited by hand in the database) falls back to its
default, with a warning in the logs, so it can never break publishing.

## Caching

| Response                | Data cache (tag, fallback) | CDN (`Cache-Control`)                               |
| ----------------------- | -------------------------- | --------------------------------------------------- |
| `GET /api/v1/platforms` | `platforms`, 300 s         | `s-maxage=240, stale-while-revalidate=60` (≤ 300 s) |
| `GET /api/v1/site`      | `site`, 60 s               | `s-maxage=30, stale-while-revalidate=30` (≤ 60 s)   |

- Any platform change purges `platforms`: the data cache is fresh on the next request. A copy
  already at the CDN can live up to 300 s, so **a switched-off button disappears within 300 s
  at the latest, normally at once.**
- Any settings change except `approvalRequired` alone purges `site`. That one cached entry is
  what `/site`, `/current` and the slug endpoints read for the notice, default locale, caption
  footer and share window, so all of them update together (CDN: within 60 s).

## Try it

```bash
# (signed in as a super admin: see the Module 2 curl sign-in steps, cookies in jar.txt)
curl -s -b jar.txt -H "origin: http://localhost:3000" http://localhost:3000/api/v1/admin/platforms
curl -s -b jar.txt -H "origin: http://localhost:3000" -H "content-type: application/json" \
  -X PATCH http://localhost:3000/api/v1/admin/platforms/tiktok -d '{"enabled":false}'
curl -s http://localhost:3000/api/v1/platforms
curl -s -b jar.txt -H "origin: http://localhost:3000" -H "content-type: application/json" \
  -X PATCH http://localhost:3000/api/v1/admin/settings \
  -d '{"siteNotice":{"text":"Join us at 6pm","level":"info"}}'
curl -s http://localhost:3000/api/v1/site
```

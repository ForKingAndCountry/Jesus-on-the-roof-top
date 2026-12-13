# Deployment guide

How to run the backend on Vercel with Neon, Upstash, Cloudinary, R2, Resend and Sentry, with a
**staging** (Vercel preview) and a **production** environment. Do the steps in order the first
time; afterwards a deploy is just a push to `main`.

## 0. Before the first push

- Check no secret is in git: `git log --all --oneline -- .env.local "other prompts for external platforms connection"`
  must print nothing (the credentials file was removed from history on 2026-12-05). Keys that
  were ever shared outside this machine should be rotated anyway.
- Make the GitHub repository private.

## 1. Neon (database)

1. Neon console → your project → **Branches**: keep `main` as the **production** branch. Create a
   `staging` branch from it (and keep using the dev branch for local work).
2. Note the **region** of the project (Settings → General, e.g. `aws-us-east-1`). The Vercel
   functions must run next to it (step 2.3).
3. For each of production and staging, copy two connection strings (Connection details):
   - **Pooled** (host contains `-pooler`) → `DATABASE_URL`
   - **Direct** → `DIRECT_URL` (migrations only). Add `?sslmode=require&connect_timeout=30`.
4. Apply migrations and seed once per branch from your machine (with that branch's URLs in
   `.env.local`, or exported in the shell):
   ```bash
   pnpm db:deploy
   SEED_ADMIN_EMAIL=… SEED_ADMIN_PASSWORD=… pnpm db:seed   # creates the first super admin
   ```
   Sign in as that admin and set up 2FA straight away, then invite the team (docs/admin-users.md).
5. Optional but recommended: a read-only role for backups (step 9). Run it in the SQL editor as
   the owner role that runs the migrations, so the default privileges cover future tables:
   ```sql
   CREATE ROLE backup_reader LOGIN PASSWORD '<long random>';
   GRANT CONNECT ON DATABASE neondb TO backup_reader;
   GRANT USAGE ON SCHEMA public TO backup_reader;
   GRANT SELECT ON ALL TABLES IN SCHEMA public TO backup_reader;
   GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO backup_reader;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO backup_reader;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO backup_reader;
   ```

## 2. Vercel project

1. Import the GitHub repository (framework: Next.js; install `pnpm install`; build `pnpm build`;
   Node version from `.nvmrc`).
2. **Production branch:** `main`. Every other branch / pull request gets a preview deployment =
   **staging**.
3. **Function region** (Settings → Functions): the Vercel region next to Neon:

   | Neon region        | Vercel region |
   | ------------------ | ------------- |
   | aws-us-east-1      | `iad1`        |
   | aws-us-east-2      | `cle1`        |
   | aws-us-west-2      | `pdx1`        |
   | aws-eu-central-1   | `fra1`        |
   | aws-eu-west-2      | `lhr1`        |
   | aws-ap-southeast-1 | `sin1`        |

   Every API call makes several database round trips; across an ocean each one costs ~100 ms.

4. **Environment variables** (Settings → Environment Variables). "Prod" = Production, "Stg" =
   Preview. Never reuse production secrets in preview.

   | Variable                                                                                       | Prod                                           | Stg                                                                               | Notes                                                 |
   | ---------------------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------- |
   | `APP_BASE_URL`                                                                                 | `https://<admin/API domain>`                   | the staging URL (a fixed preview alias, step 10)                                  | links in emails, CORS for the admin, QStash callbacks |
   | `PUBLIC_SITE_URL`                                                                              | `https://<share site domain>`                  | staging share URL                                                                 | canonical links and og:url (D61)                      |
   | `DATABASE_URL` / `DIRECT_URL`                                                                  | production branch                              | staging branch                                                                    | step 1.3                                              |
   | `BETTER_AUTH_SECRET`                                                                           | `openssl rand -base64 32`                      | a different one                                                                   | changing it signs everyone out                        |
   | `BETTER_AUTH_URL`                                                                              | same as `APP_BASE_URL`                         | same as `APP_BASE_URL`                                                            |                                                       |
   | `UPSTASH_REDIS_REST_URL` / `_TOKEN`                                                            | production database                            | a separate database                                                               | step 3                                                |
   | `QSTASH_URL`, `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY`          | ✓                                              | ✓                                                                                 | step 4                                                |
   | `CLOUDINARY_CLOUD_NAME`, `_API_KEY`, `_API_SECRET`                                             | ✓                                              | ✓ (same account is fine: uploads go to `rooftop/production` vs `rooftop/preview`) | step 5                                                |
   | `MEDIA_DELIVERY`                                                                               | `cloudinary` (switch to `r2` for a big moment) | `cloudinary`                                                                      | runbook                                               |
   | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_BASE_URL` | ✓                                              | optional                                                                          | step 6                                                |
   | `RESEND_API_KEY`, `EMAIL_FROM`                                                                 | ✓                                              | ✓ (or leave blank: invites then answer `emailSent: false`)                        | step 7                                                |
   | `SENTRY_DSN`                                                                                   | ✓                                              | ✓ (same project; environment is tagged)                                           | step 8                                                |
   | `LOAD_TEST_TOKEN`                                                                              | **never**                                      | only while load testing                                                           | ignored in production anyway                          |
   | `SEED_ADMIN_*`                                                                                 | not needed                                     | not needed                                                                        | only for `pnpm db:seed` from your machine             |

   A missing required variable stops the server at start-up with a list of what is missing.

## 3. Upstash Redis

Create **two** databases (production, staging) in the region closest to the Vercel function
region, with **eviction off**. Copy the REST URL and token. For a big moment switch production to
pay-as-you-go (budget in docs/events.md).

## 4. Upstash QStash

1. Console → QStash: copy the token and both signing keys; if you pick a regional QStash
   endpoint, set `QSTASH_URL` to it.
2. After the first production deploy, create the 5-minute reconcile schedule (run from your
   machine with production values):
   ```bash
   APP_BASE_URL=https://<production domain> QSTASH_TOKEN=… pnpm qstash:setup
   ```
   Repeat with the staging URL and staging token for staging. The schedule appears under
   QStash → Schedules (`rooftop-reconcile`).

## 5. Cloudinary

Settings → API Keys: cloud name, key, secret. Settings → Security: keep "Strict transformations"
**on** (only the named renditions we request are generated) and allow unsigned uploads **off**
(every upload is signed by `/admin/uploads`). Details in docs/media.md.

## 6. Cloudflare R2 (image delivery at scale; private backups)

1. Create a **public media bucket** (e.g. `rooftop-media`) and connect a **custom domain**
   (Bucket → Settings → Custom Domains, e.g. `media.<your domain>`); set `R2_PUBLIC_BASE_URL` to
   `https://media.<your domain>`. Create an API token with Object Read & Write on that bucket.
2. Create a separate **private backup bucket** (e.g. `rooftop-backups`, no public access) and a
   token limited to it (step 9). Add a lifecycle rule to delete objects after 90 days.

## 7. Resend (email)

Domains → Add domain (e.g. `mail.<your domain>`), add the DNS records it shows (SPF, DKIM,
and the recommended DMARC), wait for "Verified". Create an API key with sending access only.
`EMAIL_FROM=Jesus on the Rooftop <no-reply@mail.<your domain>>`.

## 8. Sentry

Create a Next.js project, copy the DSN into `SENTRY_DSN`. We send errors only (no performance
tracing), with no bodies, cookies or query strings. Set an alert: "a new issue is created" →
email/Slack. Each event is tagged with `requestId`, which matches the `requestId` in the JSON logs
(Vercel → Logs, search for it).

## 9. Backups (GitHub Actions)

Repository → Settings → Secrets and variables → Actions: add `BACKUP_DATABASE_URL` (direct URL
of the `backup_reader` role), `BACKUP_PASSPHRASE` (long random; **store a copy offline**),
`R2_ACCOUNT_ID`, `R2_BACKUP_BUCKET`, `R2_BACKUP_ACCESS_KEY_ID`, `R2_BACKUP_SECRET_ACCESS_KEY`.
Run "Weekly database backup" once by hand (Actions → Run workflow) and check the file appears in
the bucket. Restore steps: docs/backups.md.

## 10. Domains

- Vercel → Domains: add the production domain (e.g. `api.<your domain>` or the main domain),
  then the DNS record Vercel shows. HTTPS is automatic. HSTS is sent on every response.
- Staging: add a fixed alias for the preview branch (e.g. `staging.<your domain>` → branch
  `staging`) so `APP_BASE_URL` and the QStash schedule have a stable address.

## 11. First production deploy: acceptance check

```bash
# Sign in to the admin as a super admin (with 2FA), copy the Cookie header from the browser's
# developer tools, then:
SMOKE_COOKIE='…' pnpm smoke https://<production domain> --yes-production
```

It creates a campaign, uploads an image, creates, submits and approves a mobilisation that goes
live 3 minutes later, checks it appears publicly on time, sends events, waits for them in the
stats, unpublishes it and archives the campaign (all named `smoke-<time>`). Every step prints;
any failure stops with the request id to look up in the logs and Sentry.

Also check in the dashboards: QStash shows the go-live job delivered; Vercel logs show JSON
lines; Sentry received nothing unexpected.

## Everyday deploys

- Push to a branch → preview (staging) → test → merge to `main` → production.
- **Migrations:** run `pnpm db:deploy` against staging, then production, **before** merging code
  that needs them (all migrations so far only add things, so old code keeps working).
- CI (GitHub Actions) runs format, lint, typecheck, unit tests and the build on every push.
  Integration tests need real services and run locally: `pnpm test` with `.env.local`.
- Code freeze 48 hours before a moment (docs/runbook-moment.md).

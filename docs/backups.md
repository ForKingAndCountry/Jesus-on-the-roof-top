# Backups and restore

Two independent layers:

| Layer                                            | What                                                                  | Kept                                                                                                                            | Use it for                                                                               |
| ------------------------------------------------ | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Neon history** (point-in-time restore)         | Neon keeps the database's change history for a window set by the plan | the plan's history window: check the project's Settings → Storage / plan page; on free plans it is short (hours to about a day) | "we deleted something an hour ago", a bad migration, a broken deploy that wrote bad data |
| **Weekly dump** (`.github/workflows/backup.yml`) | `pg_dump` → gpg (AES-256, passphrase) → private R2 bucket             | until the bucket's lifecycle rule deletes it (90 days suggested in docs/deploy.md)                                              | anything older than the Neon window; Neon project lost or deleted; moving providers      |

Neither layer covers Redis. Events still queued in Redis (normally less than a minute's worth)
or counters not yet flushed are lost only if Redis itself is lost; a database restore does not
touch Redis, and queued events are saved into whichever database the app points at.

**Before relying on it:** check the history window on the Neon plan, run the backup workflow
once by hand, and do the restore drill below once. A backup that was never restored is a guess.

## A. Restore from Neon history (recent mistakes)

1. Neon console → project → **Branches** → `main` (production) → **Restore** (point in time),
   or create a **new branch from a point in time** just before the mistake. Prefer the new
   branch: it leaves production untouched while you look.
2. Open the new branch in the SQL editor and check the data you need is there.
3. Either:
   - **copy back** only the rows you need (small mistakes: export from the branch, insert into
     `main`), or
   - **switch over:** put the branch's pooled and direct connection strings in Vercel
     (`DATABASE_URL`, `DIRECT_URL`, Production) and redeploy; later make it the default branch in
     Neon. Everything written to the old branch after the restore point is not on the new one.
4. Cached public answers can show pre-restore data until their cache time runs out. Any
   status change of a mobilisation (publish now, unpublish, go-live) purges its entries at
   once; for a full purge use Vercel's cache purge for the project.

## B. Restore from a weekly dump

Needs: the R2 backup token, `BACKUP_PASSPHRASE` (the offline copy), PostgreSQL 18 client tools
(`pg_restore` no older than the dump), the AWS CLI.

```bash
# 1. Find and download the dump (R2 is S3-compatible).
export AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=… AWS_DEFAULT_REGION=auto
R2=https://<account id>.r2.cloudflarestorage.com
aws s3 ls s3://<backup bucket>/neon/ --endpoint-url $R2
aws s3 cp s3://<backup bucket>/neon/rooftop-<stamp>.dump.gpg . --endpoint-url $R2

# 2. Decrypt (asks for the passphrase).
gpg --output rooftop.dump --decrypt rooftop-<stamp>.dump.gpg
pg_restore --list rooftop.dump | head      # readable? lists tables?

# 3. Restore into a NEW, empty target, never straight over production.
#    Neon: create a branch (or a new project in the same region), then empty its schema:
psql "$TARGET_DIRECT_URL" -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
pg_restore --no-owner --no-privileges --single-transaction --exit-on-error \
  --dbname="$TARGET_DIRECT_URL" rooftop.dump

# 4. Check it.
psql "$TARGET_DIRECT_URL" -c 'SELECT count(*) FROM mobilisations;' \
  -c 'SELECT max(created_at) FROM audit_logs;' \
  -c 'SELECT migration_name FROM _prisma_migrations ORDER BY finished_at DESC LIMIT 1;'
```

5. If the code has migrations newer than the dump, run `pnpm db:deploy` against the target.
6. Switch over as in A.3 (Vercel env vars → redeploy). Delete the decrypted `rooftop.dump`
   from your machine afterwards; it contains every admin's email and the audit log.

Data newer than the dump (up to a week) is gone unless Neon history still has it: try A first.

## Restore drill (once now, then every few months)

1. Run "Weekly database backup" by hand (Actions → Run workflow); it must end green and the
   summary must show the file name and size.
2. Do B.1–B.4 into a throwaway Neon branch. Compare `count(*)` of a few tables with production.
3. Point a local `.env.local` at the branch, `pnpm dev`, sign in, open a mobilisation.
4. Delete the branch and the decrypted file. Note the date and how long it took in PROGRESS.md.

## What is not backed up

- **Images:** originals and sizes live in Cloudinary (and R2 copies when mirrored). Cloudinary
  keeps them while the account exists; deleting an asset there deletes it for good.
- **Redis:** counters and the event queue (see above). Rate-limit and cache keys rebuild
  themselves.
- **Secrets:** keep them in a password manager (Vercel env vars are not a backup).

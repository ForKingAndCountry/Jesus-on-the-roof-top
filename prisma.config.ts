import { config as loadEnv } from 'dotenv';
import { defineConfig } from 'prisma/config';

// Prisma 7 does not load .env files itself. Local secrets live in .env.local (git-ignored).
loadEnv({ path: ['.env.local', '.env'], quiet: true });

/**
 * Migrations use the DIRECT (non-pooled) Neon connection: Prisma Migrate needs session
 * features that the pooler doesn't provide. The app itself uses the pooled DATABASE_URL
 * through the Neon driver adapter (src/lib/db.ts).
 *
 * `datasource.url` is only read by commands that talk to the database (migrate, studio);
 * `prisma generate` works without it, so CI can type-check with no database.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: process.env.DIRECT_URL ?? '',
  },
});

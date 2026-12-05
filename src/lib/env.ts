import { z } from 'zod';

/**
 * Every environment variable the app uses, validated with Zod.
 *
 * Variables that later modules need are optional for now; each one notes the
 * module that will make it required. When a module starts depending on a
 * variable, move it from `optional()` to required here and in .env.example.
 *
 * Empty strings are treated as "not set", so a blank line in .env such as
 * `SENTRY_DSN=` behaves like a missing variable.
 */

const emptyToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

/** Required: blank counts as missing. */
const req = <T extends z.ZodType>(schema: T) => z.preprocess(emptyToUndefined, schema);
/** Optional: blank counts as unset. `.optional()` must sit inside preprocess, or Zod checks the raw "". */
const opt = <T extends z.ZodType>(schema: T) => z.preprocess(emptyToUndefined, schema.optional());

const str = () => z.string().min(1);
const url = () => z.url();

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  // --- App (required now) ---
  APP_BASE_URL: req(url()),
  /** The public share site (canonical links, og:url). Defaults to APP_BASE_URL (Module 7). */
  PUBLIC_SITE_URL: opt(url()),

  // --- Database: Neon (required from Module 1) ---
  /** Pooled connection string, used by the app at runtime. */
  DATABASE_URL: req(url()),
  /** Direct connection string, used only by Prisma Migrate (read in prisma.config.ts). */
  DIRECT_URL: opt(url()),

  // --- Admin auth: Better Auth (required from Module 2) ---
  BETTER_AUTH_SECRET: req(z.string().min(32)),
  BETTER_AUTH_URL: req(url()),
  SEED_ADMIN_EMAIL: opt(z.email()),
  SEED_ADMIN_PASSWORD: opt(z.string().min(12)),

  // --- Upstash Redis (required from Module 2: sign-in lockout; Module 9: events) ---
  UPSTASH_REDIS_REST_URL: req(url()),
  UPSTASH_REDIS_REST_TOKEN: req(str()),

  /** Lets a k6 load test past the event rate limit; ignored in production (Module 9). */
  LOAD_TEST_TOKEN: opt(z.string().min(16)),

  // --- Upstash QStash (Module 6) ---
  /** Regional QStash endpoint, e.g. https://qstash-eu-central-1.upstash.io (default: US). */
  QSTASH_URL: opt(url()),
  QSTASH_TOKEN: opt(str()),
  QSTASH_CURRENT_SIGNING_KEY: opt(str()),
  QSTASH_NEXT_SIGNING_KEY: opt(str()),

  // --- Cloudinary (Module 4) ---
  CLOUDINARY_CLOUD_NAME: opt(str()),
  CLOUDINARY_API_KEY: opt(str()),
  CLOUDINARY_API_SECRET: opt(str()),

  // --- Image delivery switch + Cloudflare R2 (Module 4) ---
  MEDIA_DELIVERY: req(z.enum(['cloudinary', 'r2']).default('cloudinary')),
  R2_ACCOUNT_ID: opt(str()),
  R2_ACCESS_KEY_ID: opt(str()),
  R2_SECRET_ACCESS_KEY: opt(str()),
  R2_BUCKET: opt(str()),
  R2_PUBLIC_BASE_URL: opt(url()),

  // --- Resend email (Module 11) ---
  RESEND_API_KEY: opt(str()),
  EMAIL_FROM: opt(str()),

  // --- Monitoring: Sentry (Module 12) ---
  SENTRY_DSN: opt(url()),

  // --- Set automatically by Vercel; used for the health endpoint version ---
  VERCEL_GIT_COMMIT_SHA: opt(str()),
  /** Set by Vercel. Used for the Cloudinary folder (rooftop/<env>), so test uploads stay apart. */
  VERCEL_ENV: opt(z.enum(['production', 'preview', 'development'])),
});

export type Env = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  constructor(public readonly problems: string[]) {
    super(
      [
        'Invalid or missing environment variables:',
        ...problems.map((p) => `  - ${p}`),
        'Copy .env.example to .env.local and fill in the values.',
      ].join('\n'),
    );
    this.name = 'EnvValidationError';
  }
}

/** Parse an env source (process.env by default). Throws EnvValidationError listing every problem. */
export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const name = issue.path.join('.') || '(root)';
      const missing = source[name] === undefined || source[name]?.trim() === '';
      return missing ? `${name} is required but not set` : `${name}: ${issue.message}`;
    });
    throw new EnvValidationError(problems);
  }
  return result.data;
}

let cached: Env | undefined;

/** Validated env, parsed once per process. */
export function getEnv(): Env {
  cached ??= parseEnv();
  return cached;
}

/**
 * Runs once when the Next.js server starts (dev, `next start`, and each Vercel cold start).
 * Validating env here means a missing variable fails loudly at startup, not on the first request.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { getEnv, EnvValidationError } = await import('./lib/env');
    try {
      getEnv();
    } catch (error) {
      if (error instanceof EnvValidationError) {
        console.error(`\n${error.message}\n`);
        process.exit(1);
      }
      throw error;
    }
  }
}

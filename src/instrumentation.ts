import type { Instrumentation } from 'next';

/**
 * Runs once when the Next.js server starts (dev, `next start`, and each Vercel cold start).
 * - Validates env, so a missing variable fails loudly at startup, not on the first request.
 * - Starts Sentry when SENTRY_DSN is set (src/lib/monitoring.ts).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { getEnv, EnvValidationError } = await import('./lib/env');
    let env;
    try {
      env = getEnv();
    } catch (error) {
      if (error instanceof EnvValidationError) {
        console.error(`\n${error.message}\n`);
        process.exit(1);
      }
      throw error;
    }
    const { initMonitoring } = await import('./lib/monitoring');
    await initMonitoring(env);
  }
}

/**
 * Errors Next.js catches itself: anything thrown outside withErrorHandling (e.g. inside Better
 * Auth's catch-all handler). Our own handlers report their errors directly.
 */
export const onRequestError: Instrumentation.onRequestError = async (error, request) => {
  const { reportError } = await import('./lib/monitoring');
  reportError(error, { scope: 'next', extra: { path: request.path, method: request.method } });
};

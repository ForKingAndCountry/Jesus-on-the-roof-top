import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from 'better-auth/api';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { getDb } from '@/lib/db';
import { getEnv } from '@/lib/env';
import { getRedis } from '@/lib/redis';
import { recordAudit } from '@/server/audit/service';
import { createLockout } from './lockout';
import { createRedisRateLimitStorage } from './rate-limit-storage';
import { IDLE_TIMEOUT_SECONDS, isPastMaxAge } from './session-policy';
import { log } from '@/lib/log';

/**
 * Better Auth for admin sign-in: email + password, then a 6-digit authenticator code (TOTP).
 * Mounted at /api/v1/admin/auth/* (src/app/api/v1/admin/auth/[...all]/route.ts).
 *
 * Endpoints the admin UI uses (all POST unless noted, JSON bodies):
 *   /sign-in/email               { email, password } → session, or { twoFactorRedirect: true }
 *   /two-factor/verify-totp      { code }            → completes sign-in (when 2FA is set up)
 *   /two-factor/enable           { password }        → { totpURI, backupCodes } (first-time setup)
 *   /two-factor/verify-totp      { code }            → confirms setup, turns 2FA on
 *   /two-factor/verify-backup-code { code }          → sign in with a backup code
 *   /sign-out
 *   GET /get-session
 *
 * Policy (docs/permissions.md): sign-up disabled; 2FA mandatory (enforced by requireAdmin);
 * 30-minute idle timeout (sliding session expiry); 8-hour hard limit from sign-in;
 * 5 failed passwords → 15-minute lock; 5 failed codes → 15-minute lock; "trust this device"
 * disabled, so every sign-in needs a code.
 */

export const AUTH_BASE_PATH = '/api/v1/admin/auth';

/** Better Auth endpoints that need a signed-in session and must respect the 8-hour limit. */
const SESSION_PATHS = [
  '/get-session',
  '/list-sessions',
  '/two-factor/enable',
  '/two-factor/disable',
  '/two-factor/get-totp-uri',
  '/two-factor/generate-backup-codes',
  '/change-password',
];

/**
 * Endpoints we don't offer. Admins are created by seed or invitation; password reset and
 * invitation acceptance are our own routes (/admin/auth/request-password-reset, reset-password,
 * accept-invite; src/server/users), which keep only a hash of each token.
 */
const DISABLED_PATHS = [
  '/sign-up/email',
  '/update-user',
  '/change-email',
  '/delete-user',
  '/request-password-reset',
  '/reset-password',
  '/send-verification-email',
  '/verify-email',
  '/two-factor/send-otp',
  '/two-factor/verify-otp',
  '/sign-in/social',
  '/link-social',
];

function readHeaders(ctx: { headers?: Headers; request?: Request } | null | undefined) {
  return ctx?.headers ?? ctx?.request?.headers ?? null;
}

function ipFrom(headers: Headers | null) {
  const forwarded = headers?.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || headers?.get('x-real-ip') || null;
}

function createAuth() {
  const env = getEnv();
  const db = getDb();
  const redis = getRedis();
  const lockout = createLockout(redis);

  return betterAuth({
    appName: 'Jesus on the Rooftop',
    baseURL: env.BETTER_AUTH_URL,
    basePath: AUTH_BASE_PATH,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.APP_BASE_URL],
    telemetry: { enabled: false },

    database: prismaAdapter(db, { provider: 'postgresql' }),
    user: { modelName: 'admin' },
    account: { modelName: 'adminAccount' },
    verification: { modelName: 'verification' },
    session: {
      modelName: 'adminSession',
      // Sliding expiry = idle timeout: a session dies 30 minutes after its last use.
      expiresIn: IDLE_TIMEOUT_SECONDS,
      // Extend the expiry at most once a minute (one small write per active admin per minute).
      updateAge: 60,
    },

    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      autoSignIn: false,
      minPasswordLength: 12,
      maxPasswordLength: 128,
    },

    advanced: {
      // Let Prisma generate UUIDv7 ids, like every other table.
      database: { generateId: false },
      ipAddress: { ipAddressHeaders: ['x-forwarded-for', 'x-real-ip'] },
    },

    // Shared across all serverless instances via Upstash (in-memory limits would reset per instance).
    rateLimit: {
      enabled: true,
      window: 60,
      max: 100,
      customStorage: createRedisRateLimitStorage(redis),
      customRules: {
        '/sign-in/email': { window: 60, max: 10 },
        '/two-factor/verify-totp': { window: 60, max: 10 },
        '/two-factor/verify-backup-code': { window: 60, max: 10 },
        '/two-factor/enable': { window: 60, max: 5 },
      },
    },

    disabledPaths: DISABLED_PATHS,

    plugins: [
      twoFactor({
        issuer: 'Jesus on the Rooftop',
        schema: { twoFactor: { modelName: 'adminTwoFactor' } },
        // Wrong authenticator codes: same rule as passwords.
        accountLockout: { enabled: true, maxFailedAttempts: 5, durationSeconds: 15 * 60 },
      }),
    ],

    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // 1. Locked account: refuse before even checking the password.
        if (ctx.path === '/sign-in/email' && typeof ctx.body?.email === 'string') {
          const status = await lockout
            .status(ctx.body.email)
            .catch(() => ({ locked: false as const }));
          if (status.locked) {
            throw new APIError('TOO_MANY_REQUESTS', {
              code: 'ACCOUNT_LOCKED',
              message: `Too many failed sign-ins. Try again in ${Math.ceil(status.retryAfterSeconds / 60)} minutes.`,
            });
          }
        }

        // 2. Never remember a device: every sign-in needs an authenticator code.
        if (ctx.path.startsWith('/two-factor/verify') && ctx.body?.trustDevice) {
          return { context: { body: { ...ctx.body, trustDevice: false } } };
        }

        // 3. 8-hour hard limit on Better Auth's own session endpoints.
        if (SESSION_PATHS.includes(ctx.path)) {
          const current = await getSessionFromCtx(ctx);
          if (current && isPastMaxAge(current.session.createdAt)) {
            await db.adminSession.deleteMany({ where: { id: current.session.id } });
            throw new APIError('UNAUTHORIZED', {
              code: 'SESSION_EXPIRED',
              message: 'Your session has ended. Please sign in again.',
            });
          }
        }
      }),

      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-in/email' || typeof ctx.body?.email !== 'string') return;
        const email = ctx.body.email;
        const returned = ctx.context.returned;
        try {
          if (isAPIError(returned)) {
            if (returned.statusCode !== 401) return; // only wrong email/password counts
            const lockedNow = await lockout.recordFailure(email);
            if (lockedNow) {
              const admin = await db.admin.findUnique({
                where: { email: email.trim().toLowerCase() },
              });
              if (admin) {
                await recordAudit({
                  adminId: admin.id,
                  action: 'auth.locked',
                  entityType: 'admin',
                  entityId: admin.id,
                  ip: ipFrom(readHeaders(ctx)),
                });
              }
            }
          } else {
            await lockout.recordSuccess(email);
          }
        } catch (error) {
          // Redis unavailable: sign-in still works, lockout counting is skipped.
          log.error('[auth] lockout bookkeeping failed', error);
        }
      }),
    },

    databaseHooks: {
      session: {
        create: {
          // Runs after the password (and, if enabled, the code) is verified.
          before: async (session) => {
            const admin = await db.admin.findUnique({ where: { id: session.userId } });
            if (!admin || admin.status !== 'active') {
              throw new APIError('FORBIDDEN', {
                code: 'ACCOUNT_INACTIVE',
                message: 'This admin account is not active.',
              });
            }
          },
          after: async (session, ctx) => {
            await db.admin.update({
              where: { id: session.userId },
              data: { lastLoginAt: new Date() },
            });
            await recordAudit({
              adminId: session.userId,
              action: 'auth.sign_in',
              entityType: 'admin',
              entityId: session.userId,
              ip: ipFrom(readHeaders(ctx)),
            });
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

const globalForAuth = globalThis as unknown as { __auth?: Auth };

/** The Better Auth instance, created on first use (importing this file needs no env). */
export function getAuth(): Auth {
  globalForAuth.__auth ??= createAuth();
  return globalForAuth.__auth;
}

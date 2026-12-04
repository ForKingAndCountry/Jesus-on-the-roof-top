import type { AdminRole } from '@/generated/prisma/enums';
import { getDb } from '@/lib/db';
import { AppError, forbidden, unauthorized } from '@/lib/errors';
import { clientIp } from '@/lib/request';
import { getAuth } from './auth';
import { can, hasAnyRole, type Permission, type RoleGrant, type Scope } from './permissions';
import { isPastMaxAge } from './session-policy';

export type AdminContext = {
  id: string;
  email: string;
  name: string;
  twoFactorEnabled: boolean;
  roles: RoleGrant[];
  sessionId: string;
  /** Client IP for audit entries. */
  ip: string | null;
};

export type RequireAdminOptions = {
  /** Allowed if the admin has ANY of these roles (roles include lower ones; super_admin passes all). */
  roles?: AdminRole[];
  /** Alternative to `roles`: a named permission from the role matrix. */
  permission?: Permission;
  /** For region/campaign-scoped checks later; omit for global actions. */
  scope?: Scope;
  /** Only for /admin/me: lets an admin without 2FA see that setup is required. */
  allowWithoutTwoFactor?: boolean;
};

/** Everything requireAdmin needs from the outside world; replaceable in tests. */
export type GuardDeps = {
  getSession(
    headers: Headers,
  ): Promise<{ sessionId: string; createdAt: Date; userId: string } | null>;
  loadAdmin(userId: string): Promise<{
    id: string;
    email: string;
    name: string;
    status: 'invited' | 'active' | 'deactivated';
    twoFactorEnabled: boolean;
    roles: RoleGrant[];
  } | null>;
  revokeSession(sessionId: string): Promise<void>;
  now(): Date;
};

const defaultDeps: GuardDeps = {
  async getSession(headers) {
    const result = await getAuth().api.getSession({ headers });
    if (!result) return null;
    return {
      sessionId: result.session.id,
      createdAt: new Date(result.session.createdAt),
      userId: result.session.userId,
    };
  },
  async loadAdmin(userId) {
    return getDb().admin.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
        twoFactorEnabled: true,
        roles: { select: { role: true, scopeType: true, scopeId: true } },
      },
    });
  },
  async revokeSession(sessionId) {
    await getDb().adminSession.deleteMany({ where: { id: sessionId } });
  },
  now: () => new Date(),
};

/**
 * Call at the top of every admin route handler. Returns the signed-in admin or throws:
 *   401 UNAUTHORIZED                 not signed in, or session idle > 30 min (Better Auth expiry)
 *   401 SESSION_EXPIRED              signed in more than 8 hours ago
 *   401 ACCOUNT_INACTIVE             admin deactivated (all their sessions stop working at once)
 *   403 TWO_FACTOR_SETUP_REQUIRED    signed in but has not set up the authenticator app
 *   403 FORBIDDEN                    lacks the role / permission
 */
export async function requireAdmin(
  req: Request,
  options: RequireAdminOptions = {},
  deps: GuardDeps = defaultDeps,
): Promise<AdminContext> {
  const session = await deps.getSession(req.headers);
  if (!session) throw unauthorized();

  if (isPastMaxAge(session.createdAt, deps.now())) {
    await deps.revokeSession(session.sessionId);
    throw new AppError('SESSION_EXPIRED', 'Your session has ended. Please sign in again.', 401);
  }

  const admin = await deps.loadAdmin(session.userId);
  if (!admin || admin.status !== 'active') {
    await deps.revokeSession(session.sessionId);
    throw new AppError('ACCOUNT_INACTIVE', 'This admin account is not active.', 401);
  }

  if (!admin.twoFactorEnabled && !options.allowWithoutTwoFactor) {
    throw new AppError(
      'TWO_FACTOR_SETUP_REQUIRED',
      'Set up your authenticator app before using the admin.',
      403,
    );
  }

  if (options.roles && !hasAnyRole(admin.roles, options.roles, options.scope)) throw forbidden();
  if (options.permission && !can(admin.roles, options.permission, options.scope)) throw forbidden();

  return {
    id: admin.id,
    email: admin.email,
    name: admin.name,
    twoFactorEnabled: admin.twoFactorEnabled,
    roles: admin.roles,
    sessionId: session.sessionId,
    ip: clientIp(req.headers),
  };
}

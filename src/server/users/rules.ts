import type { RoleGrant } from '@/lib/auth/permissions';
import { AppError, conflict } from '@/lib/errors';

/** Pure rules for admin management (unit-tested in rules.test.ts). */

export const isSuperAdmin = (roles: readonly RoleGrant[]) =>
  roles.some((r) => r.role === 'super_admin' && r.scopeType === 'global');

/** Same grant listed twice → once. Order kept. */
export function dedupeRoles<T extends RoleGrant>(roles: readonly T[]): T[] {
  const seen = new Set<string>();
  return roles.filter((r) => {
    const key = `${r.role}|${r.scopeType}|${r.scopeId ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Admins can't change their own roles or deactivate themselves. */
export function assertNotSelf(actorId: string, targetId: string, what: 'roles' | 'deactivate') {
  if (actorId !== targetId) return;
  throw what === 'roles'
    ? new AppError('CANNOT_CHANGE_OWN_ROLES', 'You cannot change your own roles.', 403)
    : new AppError('CANNOT_DEACTIVATE_SELF', 'You cannot deactivate your own account.', 403);
}

/**
 * The last active super admin must stay: an action that would leave no active, global
 * super_admin is refused. `othersActive` = active super admins other than the target.
 */
export function assertKeepsASuperAdmin(opts: {
  targetIsActiveSuperAdmin: boolean;
  remainsSuperAdmin: boolean;
  othersActive: number;
}) {
  if (opts.targetIsActiveSuperAdmin && !opts.remainsSuperAdmin && opts.othersActive === 0) {
    throw conflict(
      'LAST_SUPER_ADMIN',
      'This is the last active super admin. Make someone else super admin first.',
    );
  }
}

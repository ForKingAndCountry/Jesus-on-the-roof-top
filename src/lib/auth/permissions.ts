import type { AdminRole, ScopeType } from '@/generated/prisma/enums';

/**
 * The role matrix: the single source of truth for who may do what.
 * docs/permissions.md is the human-readable copy; keep them in step.
 *
 * Roles are cumulative: each role includes everything the roles below it can do.
 *   analyst < editor < approver < super_admin
 */
export const ROLE_INCLUDES: Record<AdminRole, readonly AdminRole[]> = {
  analyst: ['analyst'],
  editor: ['editor', 'analyst'],
  approver: ['approver', 'editor', 'analyst'],
  super_admin: ['super_admin', 'approver', 'editor', 'analyst'],
};

/** Every admin action, mapped to the lowest role that may perform it. */
export const PERMISSIONS = {
  // Read access (all admins)
  'admin.read': 'analyst', // admin screens, lists, previews, campaigns, mobilisations
  'stats.read': 'analyst',

  // Content (editor+)
  'campaign.write': 'editor',
  'mobilisation.write': 'editor',
  'mobilisation.submit': 'editor',
  'upload.write': 'editor',

  // Approval and publishing (approver+)
  'campaign.archive': 'approver',
  'mobilisation.approve': 'approver', // approve / return with comment
  'mobilisation.publish': 'approver', // publish now / unpublish
  'mobilisation.editLive': 'approver',

  // Platform administration (super_admin only)
  'mobilisation.delete': 'super_admin', // drafts only (rule enforced in Module 5)
  'users.manage': 'super_admin',
  'platforms.manage': 'super_admin',
  'settings.manage': 'super_admin',
  'audit.read': 'super_admin',
} as const satisfies Record<string, AdminRole>;

export type Permission = keyof typeof PERMISSIONS;

/** A role assignment as stored: role + scope (only "global" is used in Phase 1). */
export type RoleGrant = { role: AdminRole; scopeType: ScopeType; scopeId: string | null };

/** What a check is about. Omit for global actions; later modules pass a region or campaign. */
export type Scope = { type: Exclude<ScopeType, 'global'>; id: string };

/** Does this single grant cover the scope? Global grants cover everything. */
function grantCoversScope(grant: RoleGrant, scope?: Scope): boolean {
  if (grant.scopeType === 'global') return true;
  if (!scope) return false; // a scoped grant never satisfies a global action
  return grant.scopeType === scope.type && grant.scopeId === scope.id;
}

/** True if any grant (with role inheritance) includes one of `roles` for the scope. */
export function hasAnyRole(
  grants: readonly RoleGrant[],
  roles: readonly AdminRole[],
  scope?: Scope,
) {
  return grants.some(
    (g) => grantCoversScope(g, scope) && ROLE_INCLUDES[g.role].some((r) => roles.includes(r)),
  );
}

/** True if the grants allow the permission (super_admin passes everything). */
export function can(grants: readonly RoleGrant[], permission: Permission, scope?: Scope) {
  return hasAnyRole(grants, [PERMISSIONS[permission]], scope);
}

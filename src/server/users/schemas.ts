import { z } from 'zod';
import { paginationQuery } from '@/lib/pagination';

/**
 * A role, global (`"editor"`) or scoped to a region or campaign
 * (`{ "role": "editor", "scopeType": "campaign", "scopeId": "<id>" }`).
 * super_admin is always global.
 */
const role = z.enum(['super_admin', 'approver', 'editor', 'analyst']);

export const roleInput = z.union([
  role.transform((r) => ({ role: r, scopeType: 'global' as const, scopeId: null })),
  z
    .object({
      role,
      scopeType: z.enum(['global', 'region', 'campaign']).default('global'),
      scopeId: z.string().trim().min(1).max(64).nullish(),
    })
    .transform((g) => ({ role: g.role, scopeType: g.scopeType, scopeId: g.scopeId ?? null }))
    .refine((g) => (g.scopeType === 'global') === (g.scopeId === null), {
      message:
        'scopeId is required for region and campaign roles, and not allowed for global ones.',
      path: ['scopeId'],
    })
    .refine((g) => g.role !== 'super_admin' || g.scopeType === 'global', {
      message: 'super_admin is always global.',
      path: ['scopeType'],
    }),
]);
export type RoleInput = z.output<typeof roleInput>;

export const rolesList = z.array(roleInput).min(1, 'Give at least one role.').max(20);

const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Enter a valid email address.').max(254));

/** Same limits as Better Auth (src/lib/auth/auth.ts). */
const password = z
  .string()
  .min(12, 'Use at least 12 characters.')
  .max(128, 'Use at most 128 characters.');

/** Tokens are 32 random bytes, base64url (43 characters). */
const token = z.string().trim().min(20).max(200);

export const inviteBody = z.object({
  email,
  name: z.string().trim().min(1).max(100),
  roles: rolesList,
});
export const rolesBody = z.object({ roles: rolesList });
export const acceptInviteBody = z.object({ token, password });
export const requestResetBody = z.object({ email });
export const resetPasswordBody = z.object({ token, password });

export const usersQuery = paginationQuery.extend({
  status: z.enum(['invited', 'active', 'deactivated']).optional(),
});
export type UsersQuery = z.infer<typeof usersQuery>;

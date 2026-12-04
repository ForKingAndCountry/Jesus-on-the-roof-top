import type { MobilisationStatus } from '@/generated/prisma/enums';
import { AppError } from '@/lib/errors';
import { can, type Permission, type RoleGrant } from '@/lib/auth/permissions';

/**
 * The mobilisation state machine: the ONE place that decides what can happen in each status,
 * what status it leads to, and which permission it needs. Every endpoint goes through plan().
 *
 *   draft ──submit──▶ in_review ──approve──▶ scheduled ──(Module 6: go-live)──▶ live ──▶ ended
 *     ▲                  │                       │                               │
 *     └─────return───────┘                       └──edit──▶ in_review            └─(unpublish)─▶ unpublished
 *
 * - approvalRequired = false: submit goes straight to scheduled; editing a scheduled one keeps it
 *   scheduled (and reschedules).
 * - publish now (Module 6): scheduled → live at once; unpublish: scheduled/live → unpublished.
 * - live: only approvers+ may edit (mobilisation.editLive); stays live.
 * - ended / unpublished: read-only; can be duplicated into a new draft.
 * - delete: drafts only.
 */
export type LifecycleAction =
  'edit' | 'submit' | 'approve' | 'return' | 'publishNow' | 'unpublish' | 'delete' | 'duplicate';

export const LIFECYCLE_ACTIONS: readonly LifecycleAction[] = [
  'edit',
  'submit',
  'approve',
  'return',
  'publishNow',
  'unpublish',
  'delete',
  'duplicate',
];

export type Plan = {
  /** Status after the action (for delete: the status it is deleted from; duplicate: the copy's). */
  to: MobilisationStatus;
  permission: Permission;
  /** The mobilisation (re)enters "scheduled": run the overlap check and onScheduled(). */
  schedules: boolean;
  /** It leaves "scheduled": pending go-live jobs must be cancelled (onUnscheduled). */
  unschedules: boolean;
};

type Rule = (ctx: { approvalRequired: boolean }) => Omit<Plan, 'unschedules'> & {
  unschedules?: boolean;
};

const RULES: Record<MobilisationStatus, Partial<Record<LifecycleAction, Rule>>> = {
  draft: {
    edit: () => ({ to: 'draft', permission: 'mobilisation.write', schedules: false }),
    submit: ({ approvalRequired }) => ({
      to: approvalRequired ? 'in_review' : 'scheduled',
      permission: 'mobilisation.submit',
      schedules: !approvalRequired,
    }),
    delete: () => ({ to: 'draft', permission: 'mobilisation.delete', schedules: false }),
    duplicate: () => ({ to: 'draft', permission: 'mobilisation.write', schedules: false }),
  },
  in_review: {
    edit: () => ({ to: 'in_review', permission: 'mobilisation.write', schedules: false }),
    approve: () => ({ to: 'scheduled', permission: 'mobilisation.approve', schedules: true }),
    return: () => ({ to: 'draft', permission: 'mobilisation.approve', schedules: false }),
    duplicate: () => ({ to: 'draft', permission: 'mobilisation.write', schedules: false }),
  },
  scheduled: {
    edit: ({ approvalRequired }) =>
      approvalRequired
        ? { to: 'in_review', permission: 'mobilisation.write', schedules: false, unschedules: true }
        : { to: 'scheduled', permission: 'mobilisation.write', schedules: true },
    publishNow: () => ({
      to: 'live',
      permission: 'mobilisation.publish',
      schedules: false,
      unschedules: true,
    }),
    unpublish: () => ({
      to: 'unpublished',
      permission: 'mobilisation.publish',
      schedules: false,
      unschedules: true,
    }),
    duplicate: () => ({ to: 'draft', permission: 'mobilisation.write', schedules: false }),
  },
  live: {
    edit: () => ({ to: 'live', permission: 'mobilisation.editLive', schedules: false }),
    unpublish: () => ({
      to: 'unpublished',
      permission: 'mobilisation.publish',
      schedules: false,
      unschedules: true,
    }),
    duplicate: () => ({ to: 'draft', permission: 'mobilisation.write', schedules: false }),
  },
  ended: {
    duplicate: () => ({ to: 'draft', permission: 'mobilisation.write', schedules: false }),
  },
  unpublished: {
    duplicate: () => ({ to: 'draft', permission: 'mobilisation.write', schedules: false }),
  },
};

const WHY_NOT: Partial<Record<LifecycleAction, string>> = {
  edit: 'Ended and unpublished mobilisations are read-only. Duplicate it to make a new draft.',
  submit: 'Only drafts can be submitted for review.',
  approve: 'Only mobilisations waiting for review can be approved.',
  return: 'Only mobilisations waiting for review can be returned.',
  publishNow: 'Only approved (scheduled) mobilisations can be published now.',
  unpublish: 'Only scheduled or live mobilisations can be unpublished.',
  delete: 'Only drafts can be deleted.',
};

/** What `action` does from `status`, or 409 INVALID_TRANSITION if it isn't allowed. */
export function plan(
  status: MobilisationStatus,
  action: LifecycleAction,
  ctx: { approvalRequired: boolean },
): Plan {
  const rule = RULES[status][action];
  if (!rule) {
    throw new AppError(
      'INVALID_TRANSITION',
      WHY_NOT[action] ?? `Can't ${action} a ${status} mobilisation.`,
      409,
      { status, action },
    );
  }
  const p = rule(ctx);
  return { ...p, unschedules: p.unschedules ?? false };
}

/** plan() + the permission check for this admin (403 FORBIDDEN if the role is too low). */
export function authorize(
  status: MobilisationStatus,
  action: LifecycleAction,
  ctx: { approvalRequired: boolean; roles: readonly RoleGrant[] },
): Plan {
  const p = plan(status, action, ctx);
  if (!can(ctx.roles, p.permission)) {
    throw new AppError(
      'FORBIDDEN',
      status === 'live' && action === 'edit'
        ? 'Only approvers can edit a live mobilisation.'
        : 'You do not have permission to do this.',
      403,
      { status, action, requires: p.permission },
    );
  }
  return p;
}

/** Which actions this admin can take now (for the admin UI's buttons). */
export function allowedActions(
  status: MobilisationStatus,
  ctx: { approvalRequired: boolean; roles: readonly RoleGrant[] },
): Record<LifecycleAction, boolean> {
  return Object.fromEntries(
    LIFECYCLE_ACTIONS.map((a) => {
      try {
        authorize(status, a, ctx);
        return [a, true];
      } catch {
        return [a, false];
      }
    }),
  ) as Record<LifecycleAction, boolean>;
}

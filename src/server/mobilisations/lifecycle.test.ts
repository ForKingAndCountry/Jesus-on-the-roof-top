import { describe, expect, it } from 'vitest';
import type { AdminRole, MobilisationStatus } from '@/generated/prisma/enums';
import type { RoleGrant } from '@/lib/auth/permissions';
import { allowedActions, authorize, plan, type LifecycleAction } from './lifecycle';

const STATUSES: MobilisationStatus[] = [
  'draft',
  'in_review',
  'scheduled',
  'live',
  'ended',
  'unpublished',
];
const ROLES: AdminRole[] = ['analyst', 'editor', 'approver', 'super_admin'];
const grants = (role: AdminRole): RoleGrant[] => [{ role, scopeType: 'global', scopeId: null }];

/**
 * The whole rule book, written out by hand (approval ON). For each status and action: the
 * resulting status and the lowest role allowed, or null if the action is never allowed.
 */
const BOOK: Record<
  MobilisationStatus,
  Partial<Record<LifecycleAction, [MobilisationStatus, AdminRole]>>
> = {
  draft: {
    edit: ['draft', 'editor'],
    submit: ['in_review', 'editor'],
    delete: ['draft', 'super_admin'],
    duplicate: ['draft', 'editor'],
  },
  in_review: {
    edit: ['in_review', 'editor'],
    approve: ['scheduled', 'approver'],
    return: ['draft', 'approver'],
    duplicate: ['draft', 'editor'],
  },
  scheduled: {
    edit: ['in_review', 'editor'],
    publishNow: ['live', 'approver'],
    unpublish: ['unpublished', 'approver'],
    duplicate: ['draft', 'editor'],
  },
  live: {
    edit: ['live', 'approver'],
    unpublish: ['unpublished', 'approver'],
    duplicate: ['draft', 'editor'],
  },
  ended: { duplicate: ['draft', 'editor'] },
  unpublished: { duplicate: ['draft', 'editor'] },
};

const ACTIONS: LifecycleAction[] = [
  'edit',
  'submit',
  'approve',
  'return',
  'publishNow',
  'unpublish',
  'delete',
  'duplicate',
];
const rank = (r: AdminRole) => ROLES.indexOf(r);

describe('state machine: every status × action × role (approval on)', () => {
  for (const status of STATUSES) {
    for (const action of ACTIONS) {
      const rule = BOOK[status][action];
      for (const role of ROLES) {
        const allowed = rule !== undefined && rank(role) >= rank(rule[1]);
        it(`${role} ${allowed ? 'CAN' : 'cannot'} ${action} a ${status} mobilisation`, () => {
          const run = () =>
            authorize(status, action, { approvalRequired: true, roles: grants(role) });
          if (allowed) {
            expect(run().to).toBe(rule![0]);
          } else {
            expect(run).toThrowError(expect.objectContaining({ status: rule ? 403 : 409 }));
          }
        });
      }
    }
  }
});

describe('forbidden transitions say why', () => {
  it('409 INVALID_TRANSITION with the status and action', () => {
    expect(() => plan('ended', 'edit', { approvalRequired: true })).toThrowError(
      expect.objectContaining({
        code: 'INVALID_TRANSITION',
        details: { status: 'ended', action: 'edit' },
        message: expect.stringContaining('Duplicate it'),
      }),
    );
    expect(() => plan('scheduled', 'delete', { approvalRequired: true })).toThrowError(
      expect.objectContaining({ message: 'Only drafts can be deleted.' }),
    );
  });

  it('an editor editing a live mobilisation is told approvers are needed', () => {
    expect(() =>
      authorize('live', 'edit', { approvalRequired: true, roles: grants('editor') }),
    ).toThrowError(
      expect.objectContaining({
        code: 'FORBIDDEN',
        message: 'Only approvers can edit a live mobilisation.',
        details: expect.objectContaining({ requires: 'mobilisation.editLive' }),
      }),
    );
  });
});

describe('scheduling side effects', () => {
  it('approve schedules; editing a scheduled one unschedules and goes back to review', () => {
    expect(plan('in_review', 'approve', { approvalRequired: true })).toMatchObject({
      to: 'scheduled',
      schedules: true,
      unschedules: false,
    });
    expect(plan('scheduled', 'edit', { approvalRequired: true })).toMatchObject({
      to: 'in_review',
      schedules: false,
      unschedules: true,
    });
  });

  it('approval off: submit goes straight to scheduled; edits keep it scheduled (reschedule)', () => {
    expect(plan('draft', 'submit', { approvalRequired: false })).toMatchObject({
      to: 'scheduled',
      schedules: true,
    });
    expect(plan('scheduled', 'edit', { approvalRequired: false })).toMatchObject({
      to: 'scheduled',
      schedules: true,
      unschedules: false,
    });
    // Everything else is the same as with approval on.
    expect(plan('in_review', 'approve', { approvalRequired: false }).to).toBe('scheduled');
    expect(plan('live', 'edit', { approvalRequired: false }).to).toBe('live');
  });

  it('only these actions touch the schedule', () => {
    for (const status of STATUSES) {
      for (const action of ACTIONS) {
        if (!BOOK[status][action]) continue;
        const p = plan(status, action, { approvalRequired: true });
        const schedules = status === 'in_review' && action === 'approve';
        // Leaving "scheduled" (edit back to review, publish now, unpublish) or live (unpublish)
        // cancels pending jobs.
        const unschedules =
          (status === 'scheduled' && ['edit', 'publishNow', 'unpublish'].includes(action)) ||
          (status === 'live' && action === 'unpublish');
        expect([p.schedules, p.unschedules]).toEqual([schedules, unschedules]);
      }
    }
  });
});

describe('allowedActions (admin UI buttons)', () => {
  it('lists what each role can do now', () => {
    expect(
      allowedActions('in_review', { approvalRequired: true, roles: grants('editor') }),
    ).toEqual({
      edit: true,
      submit: false,
      approve: false,
      return: false,
      publishNow: false,
      unpublish: false,
      delete: false,
      duplicate: true,
    });
    expect(
      allowedActions('in_review', { approvalRequired: true, roles: grants('approver') }),
    ).toMatchObject({ approve: true, return: true });
    expect(allowedActions('draft', { approvalRequired: true, roles: grants('analyst') })).toEqual(
      Object.fromEntries(ACTIONS.map((a) => [a, false])),
    );
  });
});

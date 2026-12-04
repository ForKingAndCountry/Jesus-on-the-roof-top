import { describe, expect, it } from 'vitest';
import type { AdminRole } from '@/generated/prisma/enums';
import { can, hasAnyRole, PERMISSIONS, type Permission, type RoleGrant } from './permissions';

const global = (role: AdminRole): RoleGrant => ({ role, scopeType: 'global', scopeId: null });
const ROLES: AdminRole[] = ['analyst', 'editor', 'approver', 'super_admin'];

/**
 * Expected matrix (docs/permissions.md). true = allowed.
 * Columns: analyst, editor, approver, super_admin
 */
const MATRIX: Record<Permission, [boolean, boolean, boolean, boolean]> = {
  'admin.read': [true, true, true, true],
  'stats.read': [true, true, true, true],
  'campaign.write': [false, true, true, true],
  'mobilisation.write': [false, true, true, true],
  'mobilisation.submit': [false, true, true, true],
  'upload.write': [false, true, true, true],
  'campaign.archive': [false, false, true, true],
  'mobilisation.approve': [false, false, true, true],
  'mobilisation.publish': [false, false, true, true],
  'mobilisation.editLive': [false, false, true, true],
  'mobilisation.delete': [false, false, false, true],
  'users.manage': [false, false, false, true],
  'platforms.manage': [false, false, false, true],
  'settings.manage': [false, false, false, true],
  'audit.read': [false, false, false, true],
};

describe('role matrix', () => {
  it('covers every permission in the code constant', () => {
    expect(Object.keys(MATRIX).sort()).toEqual(Object.keys(PERMISSIONS).sort());
  });

  for (const [permission, expected] of Object.entries(MATRIX) as [Permission, boolean[]][]) {
    ROLES.forEach((role, i) => {
      it(`${role} ${expected[i] ? 'can' : 'cannot'} ${permission}`, () => {
        expect(can([global(role)], permission)).toBe(expected[i]);
      });
    });
  }

  it('an admin with no roles can do nothing', () => {
    for (const p of Object.keys(PERMISSIONS) as Permission[]) expect(can([], p)).toBe(false);
  });

  it('several roles combine (editor + analyst behaves as editor)', () => {
    expect(can([global('analyst'), global('editor')], 'campaign.write')).toBe(true);
    expect(can([global('analyst'), global('editor')], 'mobilisation.approve')).toBe(false);
  });
});

describe('scopes (only global used in Phase 1)', () => {
  const ngEditor: RoleGrant = { role: 'editor', scopeType: 'region', scopeId: 'NG' };

  it('a global grant satisfies a scoped check', () => {
    expect(can([global('editor')], 'campaign.write', { type: 'region', id: 'NG' })).toBe(true);
  });

  it('a scoped grant satisfies only its own scope', () => {
    expect(can([ngEditor], 'campaign.write', { type: 'region', id: 'NG' })).toBe(true);
    expect(can([ngEditor], 'campaign.write', { type: 'region', id: 'GH' })).toBe(false);
    expect(can([ngEditor], 'campaign.write', { type: 'campaign', id: 'NG' })).toBe(false);
  });

  it('a scoped grant never satisfies a global action', () => {
    expect(can([ngEditor], 'campaign.write')).toBe(false);
  });

  it('hasAnyRole accepts a list (any match passes, with inheritance)', () => {
    expect(hasAnyRole([global('approver')], ['editor'])).toBe(true);
    expect(hasAnyRole([global('analyst')], ['editor', 'approver'])).toBe(false);
  });
});

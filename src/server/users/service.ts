import { hashPassword } from 'better-auth/crypto';
import { Prisma } from '@/generated/prisma/client';
import { createLockout } from '@/lib/auth/lockout';
import type { RoleGrant } from '@/lib/auth/permissions';
import { getDb, TRANSACTION_OPTIONS } from '@/lib/db';
import { getMailer, type Mailer } from '@/lib/email';
import { getEnv } from '@/lib/env';
import { AppError, conflict, notFound, validation } from '@/lib/errors';
import { toPage, type Page } from '@/lib/pagination';
import { getRedis } from '@/lib/redis';
import { recordAudit } from '@/server/audit/service';
import { inviteEmail, resetEmail } from './emails';
import { assertKeepsASuperAdmin, assertNotSelf, dedupeRoles, isSuperAdmin } from './rules';
import type { RoleInput, UsersQuery } from './schemas';
import {
  INVITE_TTL_MS,
  newToken,
  RESET_TTL_MS,
  tokenIdentifier,
  tokenLink,
  type TokenPurpose,
} from './tokens';
import { log } from '@/lib/log';

/**
 * Admin user management (Module 11): invitations, roles, deactivation, password reset.
 * Rules: super_admin only (checked by the routes); nobody changes their own roles or
 * deactivates themselves; the last active super admin can't lose the role or be deactivated
 * (checked under a transaction-wide lock so two requests can't both pass); everything audited.
 */

export type Actor = { id: string; name: string; ip: string | null };

export type UsersDeps = {
  mailer: () => Mailer;
  now: () => Date;
  hashPassword: (password: string) => Promise<string>;
  /** Base URL of the admin app (links in emails). */
  appUrl: () => string;
  /** Clears the sign-in lockout after a password reset. Never throws. */
  unlock: (email: string) => Promise<void>;
};

export const defaultUsersDeps: UsersDeps = {
  mailer: getMailer,
  now: () => new Date(),
  hashPassword,
  appUrl: () => getEnv().APP_BASE_URL,
  unlock: async (email) => {
    try {
      await createLockout(getRedis()).unlock(email);
    } catch (error) {
      log.error('[users] could not clear the sign-in lockout', error);
    }
  },
};

type Tx = Prisma.TransactionClient;

// ───────────────────────────── reading ─────────────────────────────

const adminSelect = {
  id: true,
  email: true,
  name: true,
  status: true,
  twoFactorEnabled: true,
  lastLoginAt: true,
  createdAt: true,
  roles: {
    select: { role: true, scopeType: true, scopeId: true },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.AdminSelect;

type AdminRow = Prisma.AdminGetPayload<{ select: typeof adminSelect }>;

export type AdminUser = {
  id: string;
  email: string;
  name: string;
  status: 'invited' | 'active' | 'deactivated';
  roles: RoleGrant[];
  twoFactorEnabled: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  /** Only for invited admins: when the current invitation link stops working. */
  invitation: { expiresAt: string; expired: boolean } | null;
};

function toUser(a: AdminRow, inviteExpiry: Date | undefined, now: Date): AdminUser {
  return {
    id: a.id,
    email: a.email,
    name: a.name,
    status: a.status,
    roles: a.roles,
    twoFactorEnabled: a.twoFactorEnabled,
    lastLoginAt: a.lastLoginAt?.toISOString() ?? null,
    createdAt: a.createdAt.toISOString(),
    invitation:
      a.status === 'invited' && inviteExpiry
        ? { expiresAt: inviteExpiry.toISOString(), expired: inviteExpiry <= now }
        : null,
  };
}

/** Latest invitation expiry per invited admin. */
async function inviteExpiries(ids: string[], db: Pick<Tx, 'verification'> = getDb()) {
  if (!ids.length) return new Map<string, Date>();
  const rows = await db.verification.findMany({
    where: { identifier: { startsWith: 'admin-invite:' }, value: { in: ids } },
    select: { value: true, expiresAt: true },
  });
  const map = new Map<string, Date>();
  for (const r of rows) {
    const prev = map.get(r.value);
    if (!prev || r.expiresAt > prev) map.set(r.value, r.expiresAt);
  }
  return map;
}

async function loadUser(id: string, now: Date, db: Tx | ReturnType<typeof getDb> = getDb()) {
  const a = await db.admin.findUnique({ where: { id }, select: adminSelect });
  if (!a) return null;
  return toUser(a, (await inviteExpiries([a.id], db)).get(a.id), now);
}

export async function listUsers(
  q: UsersQuery,
  deps: Pick<UsersDeps, 'now'> = defaultUsersDeps,
): Promise<Page<AdminUser>> {
  const rows = await getDb().admin.findMany({
    where: { status: q.status, ...(q.cursor ? { id: { lt: q.cursor } } : {}) },
    orderBy: { id: 'desc' },
    take: q.limit + 1,
    select: adminSelect,
  });
  const page = toPage(rows, q.limit);
  const invites = await inviteExpiries(
    page.items.filter((a) => a.status === 'invited').map((a) => a.id),
  );
  const now = deps.now();
  return { ...page, items: page.items.map((a) => toUser(a, invites.get(a.id), now)) };
}

// ───────────────────────────── helpers ─────────────────────────────

/** Serialises every change that could affect "is there still a super admin?". */
async function lockAdmins(tx: Tx) {
  await tx.$queryRaw`select 1 from pg_advisory_xact_lock(hashtext('admin-roles'))`;
}

const otherActiveSuperAdmins = (tx: Tx, excludeId: string) =>
  tx.admin.count({
    where: {
      id: { not: excludeId },
      status: 'active',
      roles: { some: { role: 'super_admin', scopeType: 'global' } },
    },
  });

/** Region and campaign scopes must point at things that exist. */
async function assertScopesExist(roles: readonly RoleInput[], tx: Tx) {
  const ids = (type: 'region' | 'campaign') => [
    ...new Set(roles.filter((r) => r.scopeType === type).map((r) => r.scopeId!)),
  ];
  const regionIds = ids('region');
  const campaignIds = ids('campaign');
  const [regions, campaigns] = await Promise.all([
    regionIds.length
      ? tx.region.findMany({ where: { id: { in: regionIds } }, select: { id: true } })
      : [],
    campaignIds.length
      ? tx.campaign.findMany({ where: { id: { in: campaignIds } }, select: { id: true } })
      : [],
  ]);
  const found = new Set([...regions, ...campaigns].map((x) => x.id));
  const missing = [...regionIds, ...campaignIds].filter((id) => !found.has(id));
  if (missing.length) {
    throw validation(
      'A role points at a region or campaign that does not exist.',
      missing.map((id) => ({
        path: 'roles',
        code: 'unknown_scope',
        message: `Unknown scope ${id}.`,
      })),
    );
  }
}

const roleLabel = (r: RoleGrant) =>
  r.scopeType === 'global' ? r.role : `${r.role} (${r.scopeType})`;

async function issueToken(tx: Tx, purpose: TokenPurpose, adminId: string, now: Date) {
  // One live link per admin and purpose: a new one replaces the old.
  await tx.verification.deleteMany({
    where: { identifier: { startsWith: `${purpose}:` }, value: adminId },
  });
  const { token, identifier } = newToken(purpose);
  const expiresAt = new Date(
    now.getTime() + (purpose === 'admin-invite' ? INVITE_TTL_MS : RESET_TTL_MS),
  );
  await tx.verification.create({ data: { identifier, value: adminId, expiresAt } });
  return { token, expiresAt };
}

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

// ───────────────────────────── invitations ─────────────────────────────

export async function inviteUser(
  actor: Actor,
  body: { email: string; name: string; roles: RoleInput[] },
  deps: UsersDeps = defaultUsersDeps,
): Promise<AdminUser & { emailSent: boolean }> {
  const db = getDb();
  const roles = dedupeRoles(body.roles);
  const existing = await db.admin.findUnique({
    where: { email: body.email },
    select: { status: true },
  });
  if (existing) throw alreadyExists(existing.status);

  const now = deps.now();
  let result: { adminId: string; token: string; expiresAt: Date };
  try {
    result = await db.$transaction(async (tx) => {
      await assertScopesExist(roles, tx);
      const admin = await tx.admin.create({
        data: { email: body.email, name: body.name, status: 'invited', roles: { create: roles } },
      });
      const { token, expiresAt } = await issueToken(tx, 'admin-invite', admin.id, now);
      await recordAudit(
        {
          adminId: actor.id,
          action: 'admin.invite',
          entityType: 'admin',
          entityId: admin.id,
          after: { email: body.email, name: body.name, roles },
          ip: actor.ip,
        },
        tx,
      );
      return { adminId: admin.id, token, expiresAt };
    }, TRANSACTION_OPTIONS);
  } catch (error) {
    if (isUniqueViolation(error)) throw alreadyExists('invited');
    throw error;
  }

  const emailSent = await sendInvite(body, roles, actor, result, deps).then(
    () => true,
    (error: unknown) => {
      log.error('[users] invitation email failed; use resend', error);
      return false;
    },
  );
  return { ...(await loadUser(result.adminId, now))!, emailSent };
}

function alreadyExists(status: string) {
  return status === 'invited'
    ? conflict('INVITE_PENDING', 'This person already has a pending invitation. Resend it instead.')
    : conflict('ADMIN_EXISTS', 'An admin with this email already exists.');
}

function sendInvite(
  to: { email: string; name: string },
  roles: RoleGrant[],
  actor: Actor,
  t: { token: string; expiresAt: Date },
  deps: UsersDeps,
) {
  return deps.mailer().send(
    inviteEmail({
      to: to.email,
      name: to.name,
      invitedBy: actor.name,
      roles: roles.map(roleLabel),
      link: tokenLink(deps.appUrl(), 'accept-invite', t.token),
      expiresAt: t.expiresAt,
    }),
  );
}

async function loadInvited(tx: Tx, id: string) {
  const admin = await tx.admin.findUnique({ where: { id }, select: adminSelect });
  if (!admin) throw notFound('Invitation');
  if (admin.status !== 'invited') {
    throw conflict('NOT_INVITED', 'This admin has already accepted their invitation.');
  }
  return admin;
}

/** New link (the old one stops working), new 72 hours. */
export async function resendInvite(actor: Actor, id: string, deps: UsersDeps = defaultUsersDeps) {
  const now = deps.now();
  const { admin, token, expiresAt } = await getDb().$transaction(async (tx) => {
    const admin = await loadInvited(tx, id);
    const issued = await issueToken(tx, 'admin-invite', id, now);
    await recordAudit(
      {
        adminId: actor.id,
        action: 'admin.invite_resend',
        entityType: 'admin',
        entityId: id,
        ip: actor.ip,
      },
      tx,
    );
    return { admin, ...issued };
  }, TRANSACTION_OPTIONS);
  try {
    await sendInvite(admin, admin.roles, actor, { token, expiresAt }, deps);
  } catch (error) {
    log.error('[users] invitation email failed', error);
    if (error instanceof AppError) throw error;
    throw new AppError('EMAIL_FAILED', 'The invitation email could not be sent. Try again.', 502);
  }
  return (await loadUser(id, now))!;
}

/** Withdraw a pending invitation: the invited admin and their link are deleted. */
export async function deleteInvite(actor: Actor, id: string) {
  await getDb().$transaction(async (tx) => {
    const admin = await loadInvited(tx, id);
    await tx.verification.deleteMany({
      where: { identifier: { startsWith: 'admin-invite:' }, value: id },
    });
    await tx.admin.delete({ where: { id } });
    await recordAudit(
      {
        adminId: actor.id,
        action: 'admin.invite_delete',
        entityType: 'admin',
        entityId: id,
        before: { email: admin.email, name: admin.name, roles: admin.roles },
        ip: actor.ip,
      },
      tx,
    );
  }, TRANSACTION_OPTIONS);
}

// ───────────────────────────── roles and status ─────────────────────────────

export async function setRoles(
  actor: Actor,
  id: string,
  body: { roles: RoleInput[] },
  deps: Pick<UsersDeps, 'now'> = defaultUsersDeps,
) {
  assertNotSelf(actor.id, id, 'roles');
  const roles = dedupeRoles(body.roles);
  return getDb().$transaction(async (tx) => {
    await lockAdmins(tx);
    const admin = await tx.admin.findUnique({ where: { id }, select: adminSelect });
    if (!admin) throw notFound('Admin');
    await assertScopesExist(roles, tx);
    assertKeepsASuperAdmin({
      targetIsActiveSuperAdmin: admin.status === 'active' && isSuperAdmin(admin.roles),
      remainsSuperAdmin: isSuperAdmin(roles),
      othersActive: await otherActiveSuperAdmins(tx, id),
    });
    await tx.roleAssignment.deleteMany({ where: { adminId: id } });
    await tx.roleAssignment.createMany({ data: roles.map((r) => ({ ...r, adminId: id })) });
    await recordAudit(
      {
        adminId: actor.id,
        action: 'admin.roles_update',
        entityType: 'admin',
        entityId: id,
        before: { roles: admin.roles },
        after: { roles },
        ip: actor.ip,
      },
      tx,
    );
    // Takes effect on the admin's next request: requireAdmin reads roles every time.
    return (await loadUser(id, deps.now(), tx))!;
  }, TRANSACTION_OPTIONS);
}

/** Deactivate: signed out everywhere at once (sessions deleted), reset links cancelled. */
export async function deactivateUser(
  actor: Actor,
  id: string,
  deps: Pick<UsersDeps, 'now'> = defaultUsersDeps,
) {
  assertNotSelf(actor.id, id, 'deactivate');
  return getDb().$transaction(async (tx) => {
    await lockAdmins(tx);
    const admin = await tx.admin.findUnique({ where: { id }, select: adminSelect });
    if (!admin) throw notFound('Admin');
    if (admin.status !== 'active') {
      throw conflict(
        'NOT_ACTIVE',
        admin.status === 'invited'
          ? 'This admin has not accepted their invitation; delete the invitation instead.'
          : 'This admin is already deactivated.',
      );
    }
    assertKeepsASuperAdmin({
      targetIsActiveSuperAdmin: isSuperAdmin(admin.roles),
      remainsSuperAdmin: false,
      othersActive: await otherActiveSuperAdmins(tx, id),
    });
    await tx.admin.update({ where: { id }, data: { status: 'deactivated' } });
    const sessions = await tx.adminSession.deleteMany({ where: { userId: id } });
    await tx.verification.deleteMany({
      where: { identifier: { startsWith: 'admin-reset:' }, value: id },
    });
    await recordAudit(
      {
        adminId: actor.id,
        action: 'admin.deactivate',
        entityType: 'admin',
        entityId: id,
        before: { status: 'active' },
        after: { status: 'deactivated', sessionsRevoked: sessions.count },
        ip: actor.ip,
      },
      tx,
    );
    return (await loadUser(id, deps.now(), tx))!;
  }, TRANSACTION_OPTIONS);
}

/** Lift a sign-in lockout (5 wrong passwords → 15 minutes) for a colleague. */
export async function unlockUser(
  actor: Actor,
  id: string,
  deps: Pick<UsersDeps, 'unlock'> = defaultUsersDeps,
) {
  const admin = await getDb().admin.findUnique({ where: { id }, select: { email: true } });
  if (!admin) throw notFound('Admin');
  await deps.unlock(admin.email);
  await recordAudit({
    adminId: actor.id,
    action: 'admin.unlock',
    entityType: 'admin',
    entityId: id,
    ip: actor.ip,
  });
}

/** Reactivate: same password and authenticator as before. */
export async function reactivateUser(
  actor: Actor,
  id: string,
  deps: Pick<UsersDeps, 'now'> = defaultUsersDeps,
) {
  return getDb().$transaction(async (tx) => {
    const admin = await tx.admin.findUnique({ where: { id }, select: { status: true } });
    if (!admin) throw notFound('Admin');
    if (admin.status !== 'deactivated') {
      throw conflict('NOT_DEACTIVATED', 'This admin is not deactivated.');
    }
    await tx.admin.update({ where: { id }, data: { status: 'active' } });
    await recordAudit(
      {
        adminId: actor.id,
        action: 'admin.reactivate',
        entityType: 'admin',
        entityId: id,
        before: { status: 'deactivated' },
        after: { status: 'active' },
        ip: actor.ip,
      },
      tx,
    );
    return (await loadUser(id, deps.now(), tx))!;
  }, TRANSACTION_OPTIONS);
}

// ───────────────────────────── public: tokens ─────────────────────────────

const tokenInvalid = () =>
  new AppError('TOKEN_INVALID', 'This link is not valid or has already been used.', 400);
const tokenExpired = (what: string) =>
  new AppError('TOKEN_EXPIRED', `This link has expired. ${what}`, 400);

/** Looks the token up without using it (so the slow password hash only runs for real links). */
async function findToken(purpose: TokenPurpose, token: string, now: Date, expiredHint: string) {
  const identifier = tokenIdentifier(purpose, token);
  const v = await getDb().verification.findFirst({ where: { identifier } });
  if (!v) throw tokenInvalid();
  if (v.expiresAt <= now) throw tokenExpired(expiredHint);
  return v;
}

/** Use the token: delete its row; 0 rows = someone used it a moment ago. */
async function consumeToken(tx: Tx, id: string) {
  const { count } = await tx.verification.deleteMany({ where: { id } });
  if (count !== 1) throw tokenInvalid();
}

async function setPassword(tx: Tx, adminId: string, hash: string) {
  const account = await tx.adminAccount.findFirst({
    where: { userId: adminId, providerId: 'credential' },
    select: { id: true },
  });
  if (account)
    await tx.adminAccount.update({ where: { id: account.id }, data: { password: hash } });
  else {
    await tx.adminAccount.create({
      data: { userId: adminId, accountId: adminId, providerId: 'credential', password: hash },
    });
  }
}

/**
 * Accept an invitation: choose a password; the admin becomes active. They must still set up
 * 2FA before any admin endpoint works (requireAdmin enforces it).
 */
export async function acceptInvite(
  body: { token: string; password: string },
  ip: string | null,
  deps: UsersDeps = defaultUsersDeps,
): Promise<{ id: string; email: string }> {
  const v = await findToken(
    'admin-invite',
    body.token,
    deps.now(),
    'Ask a super admin to resend your invitation.',
  );
  const hash = await deps.hashPassword(body.password);
  return getDb().$transaction(async (tx) => {
    await consumeToken(tx, v.id);
    const admin = await tx.admin.findUnique({
      where: { id: v.value },
      select: { id: true, email: true, status: true },
    });
    if (!admin || admin.status !== 'invited') throw tokenInvalid();
    await tx.admin.update({
      where: { id: admin.id },
      data: { status: 'active', emailVerified: true },
    });
    await setPassword(tx, admin.id, hash);
    await recordAudit(
      {
        adminId: admin.id,
        action: 'auth.invite_accepted',
        entityType: 'admin',
        entityId: admin.id,
        ip,
      },
      tx,
    );
    return { id: admin.id, email: admin.email };
  }, TRANSACTION_OPTIONS);
}

/**
 * Request a reset link. The caller always answers 200 whatever happens here (run it after
 * the response), so nobody can learn which emails belong to admins.
 * Only active admins with a password get an email.
 */
export async function requestPasswordReset(
  email: string,
  ip: string | null,
  allowEmail: (email: string) => Promise<boolean>,
  deps: UsersDeps = defaultUsersDeps,
): Promise<'sent' | 'skipped'> {
  const db = getDb();
  const admin = await db.admin.findUnique({
    where: { email },
    select: {
      id: true,
      name: true,
      email: true,
      status: true,
      accounts: { where: { providerId: 'credential' }, select: { id: true } },
    },
  });
  if (!admin || admin.status !== 'active' || admin.accounts.length === 0) return 'skipped';
  if (!(await allowEmail(email))) return 'skipped';
  const now = deps.now();
  const { token, expiresAt } = await db.$transaction(async (tx) => {
    const issued = await issueToken(tx, 'admin-reset', admin.id, now);
    await recordAudit(
      {
        adminId: admin.id,
        action: 'auth.password_reset_requested',
        entityType: 'admin',
        entityId: admin.id,
        ip,
      },
      tx,
    );
    return issued;
  }, TRANSACTION_OPTIONS);
  await deps.mailer().send(
    resetEmail({
      to: admin.email,
      name: admin.name,
      link: tokenLink(deps.appUrl(), 'reset-password', token),
      expiresAt,
    }),
  );
  return 'sent';
}

/** Set a new password from a reset link. Every session is signed out; 2FA is unchanged. */
export async function resetPassword(
  body: { token: string; password: string },
  ip: string | null,
  deps: UsersDeps = defaultUsersDeps,
) {
  const v = await findToken('admin-reset', body.token, deps.now(), 'Ask for a new reset link.');
  const hash = await deps.hashPassword(body.password);
  const email = await getDb().$transaction(async (tx) => {
    await consumeToken(tx, v.id);
    const admin = await tx.admin.findUnique({
      where: { id: v.value },
      select: { id: true, email: true, status: true },
    });
    if (!admin || admin.status !== 'active') throw tokenInvalid();
    await setPassword(tx, admin.id, hash);
    const sessions = await tx.adminSession.deleteMany({ where: { userId: admin.id } });
    await tx.verification.deleteMany({
      where: { identifier: { startsWith: 'admin-reset:' }, value: admin.id },
    });
    await recordAudit(
      {
        adminId: admin.id,
        action: 'auth.password_reset',
        entityType: 'admin',
        entityId: admin.id,
        after: { sessionsRevoked: sessions.count },
        ip,
      },
      tx,
    );
    return admin.email;
  }, TRANSACTION_OPTIONS);
  await deps.unlock(email);
}

import { revalidateTag } from 'next/cache';
import { Prisma, type Platform } from '@/generated/prisma/client';
import { getDb } from '@/lib/db';
import { conflict, notFound } from '@/lib/errors';
import { auditDiff } from '@/server/audit/diff';
import { recordAudit } from '@/server/audit/service';
import { readStoredMethods, type ShareMethods } from './methods';
import type { CreatePlatformInput, UpdatePlatformInput } from './schemas';
import { log } from '@/lib/log';

/**
 * Share buttons, managed from the admin (super admin only). Every change is audit-logged and
 * purges the public "platforms" cache.
 */
export const PLATFORMS_TAG = 'platforms';

type Tx = Prisma.TransactionClient;
export type Actor = { id: string; ip: string | null };

export type PlatformDeps = { revalidate: (tag: string) => void };
export const defaultPlatformDeps: PlatformDeps = {
  revalidate: (tag) => revalidateTag(tag, { expire: 0 }),
};

export type PlatformDto = {
  key: string;
  label: string;
  enabled: boolean;
  position: number;
  hintKey: string | null;
  methods: ShareMethods;
  updatedAt: string;
};

export function toPlatformDto(p: Platform): PlatformDto {
  return {
    key: p.key,
    label: p.label,
    enabled: p.enabled,
    position: p.position,
    hintKey: p.hintKey,
    methods: readStoredMethods(p.methods),
    updatedAt: p.updatedAt.toISOString(),
  };
}

const snapshot = (p: Platform) => ({
  key: p.key,
  label: p.label,
  enabled: p.enabled,
  position: p.position,
  hintKey: p.hintKey,
  methods: p.methods,
});

const ordered = (tx: Tx) =>
  tx.platform.findMany({ orderBy: [{ position: 'asc' }, { key: 'asc' }] });

/**
 * Puts `key` at `position` (1-based, clamped to the end) and renumbers everything 1..n, so the
 * order is always unambiguous. Only rows whose position changes are written.
 */
async function placeAt(tx: Tx, key: string, position: number) {
  const rows = await ordered(tx);
  const moving = rows.find((r) => r.key === key);
  if (!moving) return;
  const others = rows.filter((r) => r.key !== key);
  others.splice(Math.min(position - 1, others.length), 0, moving);
  for (const [i, r] of others.entries()) {
    if (r.position !== i + 1) {
      await tx.platform.update({ where: { key: r.key }, data: { position: i + 1 } });
    }
  }
}

function purge(deps: PlatformDeps) {
  try {
    deps.revalidate(PLATFORMS_TAG);
  } catch (error) {
    log.error('[cache] revalidating "platforms" failed', error);
  }
}

export async function listPlatforms(): Promise<PlatformDto[]> {
  return (await ordered(getDb())).map(toPlatformDto);
}

const keyTaken = (key: string) =>
  conflict('KEY_TAKEN', `A platform with the key "${key}" already exists.`, { field: 'key', key });

export async function createPlatform(
  input: CreatePlatformInput,
  actor: Actor,
  deps: PlatformDeps = defaultPlatformDeps,
): Promise<PlatformDto> {
  const db = getDb();
  if (await db.platform.findUnique({ where: { key: input.key } })) throw keyTaken(input.key);
  try {
    const created = await db.$transaction(async (tx) => {
      const count = await tx.platform.count();
      await tx.platform.create({
        data: {
          key: input.key,
          label: input.label,
          enabled: input.enabled,
          position: count + 1,
          hintKey: input.hintKey ?? null,
          methods: input.methods as Prisma.InputJsonValue,
        },
      });
      if (input.position !== undefined) await placeAt(tx, input.key, input.position);
      const p = await tx.platform.findUniqueOrThrow({ where: { key: input.key } });
      await recordAudit(
        {
          adminId: actor.id,
          action: 'platform.create',
          entityType: 'platform',
          entityId: p.key,
          before: null,
          after: snapshot(p),
          ip: actor.ip,
        },
        tx,
      );
      return p;
    });
    purge(deps);
    return toPlatformDto(created);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw keyTaken(input.key);
    }
    throw error;
  }
}

export async function updatePlatform(
  key: string,
  input: UpdatePlatformInput,
  actor: Actor,
  deps: PlatformDeps = defaultPlatformDeps,
): Promise<PlatformDto> {
  const db = getDb();
  const current = await db.platform.findUnique({ where: { key } });
  if (!current) throw notFound('Platform');
  // The same values resent: no write, no audit entry, no purge.
  const changes = auditDiff(snapshot(current), { ...snapshot(current), ...input });
  if (Object.keys(changes.after ?? {}).length === 0) return toPlatformDto(current);

  const updated = await db.$transaction(async (tx) => {
    const { position, methods, ...rest } = input;
    await tx.platform.update({
      where: { key },
      data: {
        ...rest,
        ...(methods !== undefined ? { methods: methods as Prisma.InputJsonValue } : {}),
      },
    });
    if (position !== undefined && position !== current.position) {
      await placeAt(tx, key, position);
    }
    const p = await tx.platform.findUniqueOrThrow({ where: { key } });
    await recordAudit(
      {
        adminId: actor.id,
        action: 'platform.update',
        entityType: 'platform',
        entityId: key,
        before: snapshot(current),
        after: snapshot(p),
        ip: actor.ip,
      },
      tx,
    );
    return p;
  });
  purge(deps);
  return toPlatformDto(updated);
}

// ───────────────────────────── public ─────────────────────────────

export type PublicPlatform = {
  key: string;
  label: string;
  hintKey: string | null;
  methods: ShareMethods;
};

/** Enabled platforms in order. Methods that no longer validate are dropped; empty → hidden. */
export async function loadPublicPlatforms(): Promise<PublicPlatform[]> {
  const rows = await getDb().platform.findMany({
    where: { enabled: true },
    orderBy: [{ position: 'asc' }, { key: 'asc' }],
  });
  return rows.flatMap((p) => {
    const methods = readStoredMethods(p.methods);
    return methods.length ? [{ key: p.key, label: p.label, hintKey: p.hintKey, methods }] : [];
  });
}

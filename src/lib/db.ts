import { PrismaNeon } from '@prisma/adapter-neon';
import { PrismaClient } from '@/generated/prisma/client';
import { getEnv } from './env';

/**
 * One Prisma client per server instance, using Neon's serverless driver over the POOLED
 * connection string (DATABASE_URL). Safe for Vercel functions: no long-lived TCP pool to
 * leak, and the pooler absorbs many short-lived function instances.
 *
 * In development, Next.js hot reload re-imports modules; caching on globalThis stops each
 * reload from opening a new client.
 *
 * Note for repos: on Variant and RoleAssignment, Prisma exposes the partial unique indexes as
 * findUnique/upsert keys (e.g. { mobilisationId }). They are NOT real unique keys; always use
 * findFirst with explicit filters (isDefault, regionCode, scopeId) on those two models.
 */

/**
 * Interactive transactions ($transaction(async tx => ...)) default to 2 s to start and 5 s to
 * run. Over the serverless driver each statement is a network round trip, and a cold Neon
 * compute or a far-away client (local dev → US East) easily exceeds that. Our transactions are
 * short (a write + an audit entry), so these limits only matter when the network is slow.
 */
export const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 20_000 } as const;

export function createPrismaClient(connectionString: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaNeon({ connectionString }),
    transactionOptions: TRANSACTION_OPTIONS,
  });
}

const globalForPrisma = globalThis as unknown as { __prisma?: PrismaClient };

/** The shared client, created on first use (so importing this file never needs a database). */
export function getDb(): PrismaClient {
  globalForPrisma.__prisma ??= createPrismaClient(getEnv().DATABASE_URL);
  return globalForPrisma.__prisma;
}

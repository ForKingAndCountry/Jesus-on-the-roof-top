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

export function createPrismaClient(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaNeon({ connectionString }) });
}

const globalForPrisma = globalThis as unknown as { __prisma?: PrismaClient };

/** The shared client, created on first use (so importing this file never needs a database). */
export function getDb(): PrismaClient {
  globalForPrisma.__prisma ??= createPrismaClient(getEnv().DATABASE_URL);
  return globalForPrisma.__prisma;
}

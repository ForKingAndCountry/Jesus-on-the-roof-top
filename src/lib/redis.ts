import { Redis } from '@upstash/redis';
import { getEnv } from './env';

/**
 * Upstash Redis over HTTP: no persistent connection, so it suits serverless functions.
 * Created on first use.
 */
let client: Redis | undefined;

export function getRedis(): Redis {
  if (!client) {
    const env = getEnv();
    client = new Redis({ url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN });
  }
  return client;
}

/** The few Redis commands the auth lockout needs; lets tests pass an in-memory fake. */
export type KeyValueStore = {
  get<T = string>(key: string): Promise<T | null>;
  set(key: string, value: string | number, opts?: { ex?: number }): Promise<unknown>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  ttl(key: string): Promise<number>;
  del(...keys: string[]): Promise<number>;
};

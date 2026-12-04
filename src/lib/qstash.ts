import { Client, Receiver } from '@upstash/qstash';
import { getEnv } from './env';

/**
 * Upstash QStash: delayed HTTP calls to our own internal endpoints (go-live, end, reconcile),
 * signed so nobody else can trigger them. Behind small interfaces so tests use fakes.
 */
export interface JobQueue {
  /** Calls POST APP_BASE_URL + `path` with `body` at (or soon after) `notBefore`. */
  publish(input: { path: string; body: Record<string, unknown>; notBefore: Date }): Promise<string>;
  /** Cancels a pending message. Already delivered or unknown messages are ignored. */
  cancel(messageId: string): Promise<void>;
}

export interface SignatureVerifier {
  /** True only if QStash signed exactly this body for this URL. */
  verify(input: { signature: string | null; body: string; url: string }): Promise<boolean>;
}

/** Callback URL for an internal path, e.g. /api/v1/internal/jobs/go-live. */
export function callbackUrl(path: string): string {
  return new URL(path, getEnv().APP_BASE_URL).toString();
}

export function createJobQueue(config: { token: string; baseUrl?: string }): JobQueue {
  const client = new Client({ token: config.token, baseUrl: config.baseUrl });
  return {
    async publish({ path, body, notBefore }) {
      const res = await client.publishJSON({
        url: callbackUrl(path),
        body,
        // QStash wants whole seconds; never in the past.
        notBefore: Math.max(Math.ceil(notBefore.getTime() / 1000), Math.floor(Date.now() / 1000)),
        retries: 5,
      });
      return res.messageId;
    },
    async cancel(messageId) {
      try {
        await client.messages.delete(messageId);
      } catch (error) {
        // Already delivered, or deleted: nothing left to cancel.
        if (!/not ?found|404/i.test(String(error))) throw error;
      }
    },
  };
}

export function createSignatureVerifier(keys: {
  currentSigningKey: string;
  nextSigningKey: string;
}): SignatureVerifier {
  // devMode false: never accept the local dev server's keys because of a stray QSTASH_DEV.
  const receiver = new Receiver({ ...keys, devMode: false });
  return {
    async verify({ signature, body, url }) {
      if (!signature) return false;
      try {
        return await receiver.verify({ signature, body, url });
      } catch {
        return false;
      }
    },
  };
}

let queue: JobQueue | null | undefined;
let verifier: SignatureVerifier | null | undefined;

/** The shared queue, or null when QStash isn't configured (jobs are then skipped; see docs). */
export function getJobQueue(): JobQueue | null {
  if (queue !== undefined) return queue;
  const env = getEnv();
  queue = env.QSTASH_TOKEN
    ? createJobQueue({ token: env.QSTASH_TOKEN, baseUrl: env.QSTASH_URL })
    : null;
  return queue;
}

/** The shared verifier, or null when the signing keys aren't set (every call is then refused). */
export function getSignatureVerifier(): SignatureVerifier | null {
  if (verifier !== undefined) return verifier;
  const env = getEnv();
  verifier =
    env.QSTASH_CURRENT_SIGNING_KEY && env.QSTASH_NEXT_SIGNING_KEY
      ? createSignatureVerifier({
          currentSigningKey: env.QSTASH_CURRENT_SIGNING_KEY,
          nextSigningKey: env.QSTASH_NEXT_SIGNING_KEY,
        })
      : null;
  return verifier;
}

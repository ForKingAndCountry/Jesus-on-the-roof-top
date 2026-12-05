import { createHash, randomBytes } from 'node:crypto';

/**
 * Single-use links for invitations and password resets.
 * The token (32 random bytes) is only ever in the email; the database keeps its SHA-256, in the
 * `verifications` table: identifier = "<purpose>:<hash>", value = admin id. Using a token
 * deletes its row in the same transaction as the change, so it works once.
 */
export type TokenPurpose = 'admin-invite' | 'admin-reset';

export const INVITE_TTL_MS = 72 * 3_600_000;
export const RESET_TTL_MS = 3_600_000;

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const tokenIdentifier = (purpose: TokenPurpose, token: string) =>
  `${purpose}:${hashToken(token)}`;

export function newToken(purpose: TokenPurpose) {
  const token = randomBytes(32).toString('base64url');
  return { token, identifier: tokenIdentifier(purpose, token) };
}

/**
 * Link to the admin app page that handles the token. The token travels in the URL fragment
 * (#token=…), which browsers never send to servers or put in Referer headers.
 */
export const tokenLink = (base: string, page: 'accept-invite' | 'reset-password', token: string) =>
  `${base.replace(/\/+$/, '')}/admin/${page}#token=${token}`;

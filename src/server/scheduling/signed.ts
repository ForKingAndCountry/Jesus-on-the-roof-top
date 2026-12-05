import type { ZodType } from 'zod';
import { callbackUrl, getSignatureVerifier, type SignatureVerifier } from '@/lib/qstash';
import { AppError, validation } from '@/lib/errors';
import { readBodyText, zodIssues } from '@/lib/http';

/**
 * Reads the body of a QStash callback and checks its signature (the Upstash-Signature JWT
 * covers the destination URL and a hash of the body). Anything unsigned or tampered → 401.
 * The URL checked is APP_BASE_URL + path, the address the job was published to.
 */
export async function readSignedJson<T>(
  req: Request,
  schema: ZodType<T>,
  verifier: SignatureVerifier | null = getSignatureVerifier(),
): Promise<T> {
  if (!verifier) {
    throw new AppError('UNAUTHORIZED', 'QStash signing keys are not configured.', 401);
  }
  const body = await readBodyText(req, 16 * 1024); // job bodies are a few ids
  const ok = await verifier.verify({
    signature: req.headers.get('upstash-signature'),
    body,
    url: callbackUrl(new URL(req.url).pathname),
  });
  if (!ok) throw new AppError('INVALID_SIGNATURE', 'Missing or invalid QStash signature.', 401);

  let json: unknown;
  try {
    json = body ? JSON.parse(body) : {};
  } catch {
    throw validation('The request body must be valid JSON.');
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw validation(undefined, zodIssues(parsed.error));
  return parsed.data;
}

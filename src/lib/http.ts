import { ZodError, type ZodType } from 'zod';
import { AppError, invalidJson, validation } from './errors';
import { requestIdFrom, runWithRequest } from './log';
import { reportError } from './monitoring';

export type ErrorBody = {
  error: { code: string; message: string; details?: unknown };
};

const SERVER_TIME_HEADER = 'X-Server-Time';
const REQUEST_ID_HEADER = 'X-Request-Id';

/** Largest JSON body any endpoint accepts (events have their own, smaller limit). */
export const MAX_JSON_BYTES = 256 * 1024;

function json(data: unknown, status: number, init?: ResponseInit): Response {
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(data), { ...init, status, headers });
}

/** 200 with a JSON body. */
export const ok = (data: unknown, init?: ResponseInit) => json(data, 200, init);

/** 201 with the created resource. */
export const created = (data: unknown, init?: ResponseInit) => json(data, 201, init);

/** 202 for fire-and-forget endpoints (events). Body is optional. */
export const accepted = (data: unknown = { accepted: true }, init?: ResponseInit) =>
  json(data, 202, init);

/** 204 with no body. */
export const noContent = () => new Response(null, { status: 204 });

export function errorResponse(
  code: string,
  message: string,
  status: number,
  details?: unknown,
): Response {
  const body: ErrorBody = { error: { code, message } };
  if (details !== undefined) body.error.details = details;
  return json(body, status);
}

/** Zod issues as a flat, client-friendly list: [{ path: "slug", code, message }]. */
export function zodIssues(error: ZodError) {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: issue.code,
    message: issue.message,
  }));
}

function toErrorResponse(error: unknown): Response {
  if (error instanceof AppError) {
    return errorResponse(error.code, error.message, error.status, error.details);
  }
  if (error instanceof ZodError) {
    return errorResponse('VALIDATION_ERROR', 'The request is not valid.', 400, zodIssues(error));
  }

  // Unknown error: JSON log + Sentry (with the request id); never leak internals in production.
  reportError(error, { scope: 'unhandled' });
  const isProd = process.env.NODE_ENV === 'production';
  const details =
    !isProd && error instanceof Error ? { message: error.message, stack: error.stack } : undefined;
  return errorResponse('INTERNAL_ERROR', 'Something went wrong on our side.', 500, details);
}

/** Set headers; copies the response if its headers are immutable (e.g. Response.redirect). */
function withHeaders(res: Response, headers: Record<string, string>): Response {
  try {
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
    return res;
  } catch {
    const copy = new Response(res.body, res);
    for (const [k, v] of Object.entries(headers)) copy.headers.set(k, v);
    return copy;
  }
}

/**
 * Wrap every route handler with this. It:
 * - gives the request an id (incoming x-request-id / x-vercel-id, else a new one), returned as
 *   X-Request-Id and attached to every log line and Sentry event of the request
 * - turns AppError / ZodError / unknown errors into the standard error shape
 * - adds X-Server-Time (ISO UTC) to every response, so clients can correct their clocks
 */
export function withErrorHandling<Args extends unknown[]>(
  handler: (...args: Args) => Response | Promise<Response>,
): (...args: Args) => Promise<Response> {
  return async (...args: Args) => {
    const req = args[0] instanceof Request ? args[0] : null;
    const requestId = req ? requestIdFrom(req.headers) : crypto.randomUUID();
    const ctx = {
      requestId,
      method: req?.method ?? 'UNKNOWN',
      path: req ? new URL(req.url).pathname : '',
    };
    return runWithRequest(ctx, async () => {
      let res: Response;
      try {
        res = await handler(...args);
      } catch (error) {
        res = toErrorResponse(error);
      }
      return withHeaders(res, {
        [SERVER_TIME_HEADER]: new Date().toISOString(),
        [REQUEST_ID_HEADER]: requestId,
      });
    });
  };
}

const tooLarge = (max: number) =>
  new AppError('PAYLOAD_TOO_LARGE', `The body must be at most ${max} bytes.`, 413);

/**
 * Read a request body as text, refusing more than `max` bytes. Checks Content-Length first,
 * then counts while streaming (a client can lie or send chunked), so a huge body is never
 * held in memory.
 */
export async function readBodyText(req: Request, max = MAX_JSON_BYTES): Promise<string> {
  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > max) throw tooLarge(max);
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw tooLarge(max);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Read and validate a JSON body (≤ 256 KB). Throws INVALID_JSON, VALIDATION_ERROR or 413. */
export async function readJson<T>(
  req: Request,
  schema: ZodType<T>,
  max = MAX_JSON_BYTES,
): Promise<T> {
  const text = await readBodyText(req, max);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw invalidJson();
  }
  const result = schema.safeParse(raw);
  if (!result.success) throw validation('The request is not valid.', zodIssues(result.error));
  return result.data;
}

/** Validate URL search params (first value per key). */
export function readQuery<T>(req: Request, schema: ZodType<T>): T {
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const result = schema.safeParse(params);
  if (!result.success) throw validation('The query is not valid.', zodIssues(result.error));
  return result.data;
}

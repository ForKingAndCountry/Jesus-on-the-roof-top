import { ZodError, type ZodType } from 'zod';
import { AppError, invalidJson, validation } from './errors';

export type ErrorBody = {
  error: { code: string; message: string; details?: unknown };
};

const SERVER_TIME_HEADER = 'X-Server-Time';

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

  // Unknown error: log it (Sentry in Module 12), never leak internals in production.
  console.error('[unhandled]', error);
  const isProd = process.env.NODE_ENV === 'production';
  const details =
    !isProd && error instanceof Error ? { message: error.message, stack: error.stack } : undefined;
  return errorResponse('INTERNAL_ERROR', 'Something went wrong on our side.', 500, details);
}

/** Add X-Server-Time; copies the response if its headers are immutable (e.g. Response.redirect). */
function withServerTime(res: Response): Response {
  const now = new Date().toISOString();
  try {
    res.headers.set(SERVER_TIME_HEADER, now);
    return res;
  } catch {
    const copy = new Response(res.body, res);
    copy.headers.set(SERVER_TIME_HEADER, now);
    return copy;
  }
}

/**
 * Wrap every route handler with this. It:
 * - turns AppError / ZodError / unknown errors into the standard error shape
 * - adds X-Server-Time (ISO UTC) to every response, so clients can correct their clocks
 */
export function withErrorHandling<Args extends unknown[]>(
  handler: (...args: Args) => Response | Promise<Response>,
): (...args: Args) => Promise<Response> {
  return async (...args: Args) => {
    let res: Response;
    try {
      res = await handler(...args);
    } catch (error) {
      res = toErrorResponse(error);
    }
    return withServerTime(res);
  };
}

/** Read and validate a JSON body. Throws INVALID_JSON (400) or VALIDATION_ERROR (400). */
export async function readJson<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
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

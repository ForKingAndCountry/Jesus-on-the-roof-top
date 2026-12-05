import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Structured logs: one JSON object per line, which Vercel's log view and any log drain can
 * filter (level, scope, requestId…). Same call shape as console, so call sites read naturally:
 *
 *   log.error('[events] flush stopped', error)
 *   → {"level":"error","time":"…","scope":"events","msg":"flush stopped","requestId":"…",
 *      "method":"POST","path":"/api/v1/events/visit","error":{"name":"Error","message":"…","stack":"…"}}
 *
 * The request context (id, method, path) comes from withErrorHandling via AsyncLocalStorage,
 * so code deep inside a request logs it without passing anything around — including work in
 * after(), which keeps the context. Never log secrets, tokens, IPs of visitors or emails of
 * visitors (there are none to log; keep it that way).
 */
export type RequestContext = { requestId: string; method: string; path: string };

const storage = new AsyncLocalStorage<RequestContext>();

export const currentRequest = () => storage.getStore();

export function runWithRequest<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

const REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;

/** Reuse a sane incoming id (x-request-id, or Vercel's x-vercel-id), else make one. */
export function requestIdFrom(headers: Headers): string {
  for (const name of ['x-request-id', 'x-vercel-id']) {
    const value = headers.get(name)?.trim();
    if (value && REQUEST_ID.test(value)) return value;
  }
  return crypto.randomUUID(); // Web Crypto: works in Node and in the Edge build of instrumentation
}

export function serializeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const out: Record<string, unknown> = { name: error.name, message: error.message };
    if (error.stack) out.stack = error.stack;
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' || typeof code === 'number') out.code = code;
    if (error.cause !== undefined) out.cause = serializeError(error.cause);
    return out;
  }
  return { message: typeof error === 'string' ? error : safeJson(error) };
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

type Level = 'debug' | 'info' | 'warn' | 'error';

export function formatLine(level: Level, args: unknown[], now = new Date()): string {
  const [first, ...rest] = args;
  const entry: Record<string, unknown> = { level, time: now.toISOString() };
  if (typeof first === 'string') {
    const m = /^\[([\w-]+)\]\s*(.*)$/s.exec(first);
    if (m) {
      entry.scope = m[1];
      entry.msg = m[2];
    } else entry.msg = first;
  } else if (first !== undefined) rest.unshift(first);
  Object.assign(entry, currentRequest());
  const extra: unknown[] = [];
  for (const arg of rest) {
    if (arg instanceof Error && entry.error === undefined) entry.error = serializeError(arg);
    else if (arg instanceof Error) extra.push(serializeError(arg));
    else extra.push(arg);
  }
  if (extra.length === 1) entry.data = extra[0];
  else if (extra.length > 1) entry.data = extra;
  return safeJson(entry);
}

const write =
  (level: Level) =>
  (...args: unknown[]) => {
    const line = formatLine(level, args);
    // stderr for warnings and errors, so Vercel marks them as such.
    if (level === 'error' || level === 'warn') console.error(line);
    else console.log(line);
  };

export const log = {
  debug: write('debug'),
  info: write('info'),
  warn: write('warn'),
  error: write('error'),
};

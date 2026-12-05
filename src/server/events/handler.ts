import { after } from 'next/server';
import type { ZodType } from 'zod';
import { accepted, errorResponse, withErrorHandling } from '@/lib/http';
import { AppError, invalidJson, validation } from '@/lib/errors';
import type { RequestFacts } from './ingest';
import { getEventLimiter, type Limiter } from './rate-limit';
import { MAX_BODY_BYTES, parseBatch, shareEvent, visitEvent } from './schemas';
import { ingest } from './service';
import { readUserAgent } from './user-agent';

/**
 * POST /api/v1/events/visit and /events/share.
 *
 * Fast path before the response: rate limit (one Redis call, skipped by the in-memory cache
 * for blocked clients), read + validate the body. Everything else runs in after(), so the
 * response is not delayed. Accepts `application/json` and `text/plain` (navigator.sendBeacon).
 */
export function requestFacts(req: Request, now = new Date()): RequestFacts {
  const cc = req.headers.get('x-vercel-ip-country')?.trim().toUpperCase() ?? '';
  const ua = readUserAgent(req.headers.get('user-agent'));
  return {
    now,
    countryCode: /^[A-Z]{2}$/.test(cc) && cc !== 'XX' ? cc : null,
    deviceType: ua.deviceType,
    osFamily: ua.osFamily,
    inApp: ua.inApp,
  };
}

async function readBody(req: Request): Promise<unknown> {
  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_BYTES) throw tooLarge();
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) throw tooLarge();
  try {
    return JSON.parse(text);
  } catch {
    throw invalidJson();
  }
}

const tooLarge = () =>
  new AppError('PAYLOAD_TOO_LARGE', `The body must be at most ${MAX_BODY_BYTES} bytes.`, 413);

export type EventHandlerDeps = {
  limiter: () => Limiter;
  ingest: typeof ingest;
  after: (task: () => Promise<unknown>) => void;
};

const defaults: EventHandlerDeps = {
  limiter: getEventLimiter,
  ingest,
  after: (task) => after(task),
};

export function eventsHandler(kind: 'visit' | 'share', deps: EventHandlerDeps = defaults) {
  const schema = (kind === 'visit' ? visitEvent : shareEvent) as ZodType<unknown>;
  return withErrorHandling(async (req: Request) => {
    if (!(await deps.limiter().allow(req))) {
      // Expected under abuse: no logging.
      const res = errorResponse('RATE_LIMITED', 'Too many requests. Please slow down.', 429);
      res.headers.set('Retry-After', '60');
      return res;
    }
    const parsed = parseBatch(await readBody(req), schema);
    if (!parsed.ok) throw validation('The events are not valid.', parsed.issues);
    if (parsed.valid.length === 0) throw validation('No valid events.', parsed.issues.slice(0, 50));

    const facts = requestFacts(req);
    const events = parsed.valid;
    deps.after(() => deps.ingest(kind, events as never, facts));
    return accepted({
      accepted: events.length,
      rejected: parsed.issues.length ? parsed.issues.slice(0, 50) : undefined,
    });
  });
}

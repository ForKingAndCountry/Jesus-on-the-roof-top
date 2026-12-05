import { eventsHandler } from '@/server/events/handler';

export const dynamic = 'force-dynamic';
/** The flush that may follow in after() needs time; the 202 itself is sent right away. */
export const maxDuration = 30;

/** POST /api/v1/events/share (public, rate limited): one event or up to 20. 202. See docs/events.md. */
export const POST = eventsHandler('share');

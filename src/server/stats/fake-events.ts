import { uuidv7 } from '@/lib/uuid';
import type { QueuedEvent } from '@/server/events/ingest';

/**
 * Deterministic fake events for demos and tests (same seed → same events, apart from ids).
 * Device ids start with "fa4e" so fake rows can be found and deleted (scripts/seed-events.ts).
 * About 2.4 events per device: 4,200 devices ≈ 10,000 events.
 */
export const FAKE_DEVICE_PREFIX = 'fa4e';
/** SQL LIKE pattern matching only generated ids (a real random UUID has a 1 in 2^40 chance). */
export const FAKE_DEVICE_LIKE = 'fa4e0000-0000-4000-8000-%';

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function weighted<T>(rand: () => number, items: [T, number][]): T {
  const total = items.reduce((n, [, w]) => n + w, 0);
  let r = rand() * total;
  for (const [item, w] of items) {
    if ((r -= w) < 0) return item;
  }
  return items.at(-1)![0];
}

const COUNTRIES: [string | null, number][] = [
  ['NG', 45],
  ['GH', 20],
  ['KE', 10],
  ['GB', 10],
  ['US', 10],
  [null, 5],
];
const PLATFORMS: [string, number][] = [
  ['whatsapp', 50],
  ['facebook', 25],
  ['instagram', 15],
  ['tiktok', 10],
];
const OUTCOMES: [QueuedShareOutcome, number][] = [
  ['started', 80],
  ['fallback', 15],
  ['failed', 5],
];
type QueuedShareOutcome = 'started' | 'fallback' | 'failed';
const ACTIONS: ['download' | 'copy_caption' | 'cta_click', number][] = [
  ['download', 40],
  ['copy_caption', 35],
  ['cta_click', 25],
];
const DEVICES: [{ deviceType: 'phone' | 'tablet' | 'desktop'; osFamily: string }, number][] = [
  [{ deviceType: 'phone', osFamily: 'Android' }, 70],
  [{ deviceType: 'phone', osFamily: 'iOS' }, 20],
  [{ deviceType: 'desktop', osFamily: 'Windows' }, 7],
  [{ deviceType: 'tablet', osFamily: 'Android' }, 3],
];

export function fakeDeviceId(i: number) {
  return `${FAKE_DEVICE_PREFIX}0000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;
}

export function generateFakeEvents(opts: {
  mobilisations: { id: string; campaignId: string | null }[];
  start: Date;
  devices: number;
  seed?: number;
  /** Spread of first visits after `start`, minutes (default 120). */
  spanMinutes?: number;
}): QueuedEvent[] {
  const rand = mulberry32(opts.seed ?? 42);
  const span = (opts.spanMinutes ?? 120) * 60_000;
  const events: QueuedEvent[] = [];
  const at = (ms: number) => new Date(Math.floor(ms / 1000) * 1000); // whole seconds

  for (let i = 0; i < opts.devices; i++) {
    const anonDeviceId = fakeDeviceId(i);
    const m = opts.mobilisations[Math.floor(rand() * opts.mobilisations.length)]!;
    const countryCode = weighted(rand, COUNTRIES);
    const device = weighted(rand, DEVICES);
    const common = (t: Date) => ({
      id: uuidv7(t.getTime()),
      campaignId: m.campaignId,
      mobilisationId: m.id,
      variantId: null,
      countryCode,
      deviceType: device.deviceType,
      osFamily: device.osFamily,
      anonDeviceId,
      createdAt: t.toISOString(),
    });

    const noVisit = rand() < 0.02; // e.g. the visit beacon was lost
    const firstVisit = opts.start.getTime() + rand() * span;
    if (!noVisit) {
      const visits = rand() < 0.3 ? 2 : 1;
      for (let v = 0; v < visits; v++) {
        const t = at(firstVisit + v * rand() * 1_800_000);
        events.push({
          k: 'visit',
          d: {
            ...common(t),
            state: 'live',
            referrer: rand() < 0.5 ? 'l.facebook.com' : null,
            inAppBrowser: rand() < 0.4,
          },
        });
      }
    }
    if (rand() < 0.45) {
      const taps = 1 + Math.floor(rand() * 3);
      for (let s = 0; s < taps; s++) {
        const t = at(firstVisit + 5_000 + rand() * 600_000);
        events.push({
          k: 'share',
          d: {
            ...common(t),
            platformKey: weighted(rand, PLATFORMS),
            method: rand() < 0.7 ? 'native-file' : 'download-open',
            outcome: weighted(rand, OUTCOMES),
          },
        });
      }
    }
    if (rand() < 0.2) {
      const t = at(firstVisit + rand() * 900_000);
      events.push({
        k: 'action',
        d: { ...common(t), type: weighted(rand, ACTIONS), platformKey: null },
      });
    }
  }
  return events;
}

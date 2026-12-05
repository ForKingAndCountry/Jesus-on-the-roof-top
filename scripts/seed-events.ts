/**
 * Fills mobilisations with fake visits, share taps and other taps, so the stats dashboard and the
 * CSV export can be tried before a real moment. Deterministic: same seed → same numbers.
 * Fake events are written straight to Postgres; their device ids all look like
 * fa4e0000-0000-4000-8000-…, so --clear removes exactly them and nothing real.
 *
 *   pnpm stats:seed <slug>[,<slug>…] [--devices 4200] [--seed 42] [--start 2026-12-01T10:00:00Z]
 *   pnpm stats:seed <slug>[,<slug>…] --clear
 *
 * Without --yes it only prints what it would do. It refuses to run against production
 * (NODE_ENV or VERCEL_ENV = production).
 */
import { config as loadEnv } from 'dotenv';
import { parseArgs } from 'node:util';

loadEnv({ path: ['.env.local', '.env'], quiet: true });

let disconnect: (() => Promise<void>) | undefined;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      devices: { type: 'string', default: '4200' },
      seed: { type: 'string', default: '42' },
      start: { type: 'string' },
      clear: { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
    },
  });
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production') {
    throw new Error('Refusing to write fake events to production.');
  }
  const slugs = (positionals[0] ?? '').split(',').filter(Boolean);
  if (!slugs.length) throw new Error('Usage: pnpm stats:seed <slug>[,<slug>…] [--clear] [--yes]');

  const { getDb } = await import('../src/lib/db');
  const { FAKE_DEVICE_LIKE, generateFakeEvents } = await import('../src/server/stats/fake-events');
  const { insertBatch } = await import('../src/server/events/flush');
  const db = getDb();
  disconnect = () => db.$disconnect();

  const mobs = await db.mobilisation.findMany({
    where: { slug: { in: slugs } },
    select: { id: true, slug: true, campaignId: true, goLiveAt: true },
  });
  const missing = slugs.filter((s) => !mobs.some((m) => m.slug === s));
  if (missing.length) throw new Error(`No mobilisation with slug: ${missing.join(', ')}`);
  const ids = mobs.map((m) => m.id);

  if (values.clear) {
    const where = {
      mobilisationId: { in: ids },
      anonDeviceId: { startsWith: FAKE_DEVICE_LIKE.slice(0, -1) },
    };
    const counts = await Promise.all([
      db.visitEvent.count({ where }),
      db.shareEvent.count({ where }),
      db.actionEvent.count({ where }),
    ]);
    console.log(
      `Fake events on ${slugs.join(', ')}: ${counts[0]} visits, ${counts[1]} share taps, ${counts[2]} other taps.`,
    );
    if (!values.yes) return console.log('Dry run. Add --yes to delete them.');
    await db.$transaction([
      db.visitEvent.deleteMany({ where }),
      db.shareEvent.deleteMany({ where }),
      db.actionEvent.deleteMany({ where }),
    ]);
    return console.log('Deleted.');
  }

  const start = values.start
    ? new Date(values.start)
    : (mobs[0]!.goLiveAt ?? new Date(Date.now() - 2 * 3_600_000));
  if (Number.isNaN(start.getTime())) throw new Error('--start must be an ISO date-time.');
  const events = generateFakeEvents({
    mobilisations: mobs.map((m) => ({ id: m.id, campaignId: m.campaignId })),
    start,
    devices: Number(values.devices),
    seed: Number(values.seed),
  });
  const by = (k: string) => events.filter((e) => e.k === k).length;
  console.log(
    `${values.yes ? 'Adding' : 'Would add'} ${events.length} fake events (${by('visit')} visits, ${by('share')} share taps, ` +
      `${by('action')} other taps) to ${slugs.join(', ')}, from ${start.toISOString()} for about 2.5 hours.`,
  );
  if (!values.yes)
    return console.log('Dry run. Add --yes to write them (remove later with --clear --yes).');
  for (let i = 0; i < events.length; i += 2500) await insertBatch(events.slice(i, i + 2500));
  console.log('Done.');
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  // Close the database connection and let Node exit by itself: process.exit() while the
  // driver's WebSocket is closing crashes libuv on Windows.
  .finally(() => disconnect?.());

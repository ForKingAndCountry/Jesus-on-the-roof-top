/**
 * Creates (or updates) the QStash schedule that calls the reconcile job every 5 minutes.
 * Safe to run again: the fixed scheduleId makes QStash update the existing schedule.
 *
 *   pnpm qstash:setup            # uses APP_BASE_URL and QSTASH_* from .env.local
 *
 * Run it once per environment (production / preview) with that environment's APP_BASE_URL.
 * QStash cannot call localhost: for local testing see docs/scheduling.md.
 */
import { Client } from '@upstash/qstash';
import { config as loadEnv } from 'dotenv';

loadEnv({ path: ['.env.local', '.env'], quiet: true });

const SCHEDULE_ID = 'rooftop-reconcile';
const PATH = '/api/v1/internal/jobs/reconcile';

async function main() {
  const token = process.env.QSTASH_TOKEN;
  const base = process.env.APP_BASE_URL;
  if (!token || !base) throw new Error('Set QSTASH_TOKEN and APP_BASE_URL first.');
  const destination = new URL(PATH, base).toString();
  if (/^https?:\/\/(localhost|127\.|0\.0\.0\.0)/.test(destination)) {
    throw new Error(`QStash cannot reach ${destination}. Use your deployed URL or a tunnel.`);
  }

  const client = new Client({ token, baseUrl: process.env.QSTASH_URL || undefined });
  const res = await client.schedules.create({
    scheduleId: SCHEDULE_ID,
    destination,
    cron: '*/5 * * * *',
    body: '{}',
    headers: { 'content-type': 'application/json' },
    retries: 2,
  });
  console.log(`Schedule ${res.scheduleId}: every 5 minutes → POST ${destination}`);
}

main().catch((error) => {
  console.error(`Failed: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});

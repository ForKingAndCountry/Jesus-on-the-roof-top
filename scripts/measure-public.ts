/**
 * Measures public API response times (Module 7 acceptance: under 100 ms from cache).
 *
 *   pnpm public:timing                                  # http://localhost:3000, /current?locale=en
 *   pnpm public:timing https://<deployment> "/api/v1/current?locale=en&region=NG" 50
 *
 * The first request warms the caches and is reported separately; the rest are sequential.
 * On Vercel, `x-vercel-cache: HIT` means the CDN answered; locally (`pnpm build && pnpm start`)
 * Next's data cache answers and no database query runs.
 */
const base = process.argv[2] ?? 'http://localhost:3000';
const path = process.argv[3] ?? '/api/v1/current?locale=en';
const runs = Number(process.argv[4] ?? 30);

async function once(url: string) {
  const t = performance.now();
  const res = await fetch(url);
  await res.arrayBuffer();
  return {
    ms: performance.now() - t,
    status: res.status,
    cache: res.headers.get('x-vercel-cache') ?? res.headers.get('x-nextjs-cache') ?? '-',
    cacheControl: res.headers.get('cache-control'),
  };
}

async function main() {
  const url = new URL(path, base).toString();
  const first = await once(url);
  console.log(
    `${url}\nfirst (warm-up): ${first.ms.toFixed(1)} ms, ${first.status}, ${first.cacheControl}`,
  );

  const results = [];
  for (let i = 0; i < runs; i++) results.push(await once(url));
  const ms = results.map((r) => r.ms).sort((a, b) => a - b);
  const pct = (p: number) => ms[Math.min(ms.length - 1, Math.floor((p / 100) * ms.length))]!;
  const caches = Object.entries(
    results.reduce<Record<string, number>>(
      (acc, r) => ({ ...acc, [r.cache]: (acc[r.cache] ?? 0) + 1 }),
      {},
    ),
  );
  console.log(
    `${runs} requests: min ${ms[0]!.toFixed(1)} · p50 ${pct(50).toFixed(1)} · p95 ${pct(95).toFixed(1)} · max ${ms.at(-1)!.toFixed(1)} ms`,
  );
  console.log(`cache header: ${caches.map(([k, n]) => `${k}×${n}`).join(', ')}`);
  console.log(pct(95) < 100 ? 'OK: p95 under 100 ms' : 'SLOW: p95 is 100 ms or more');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

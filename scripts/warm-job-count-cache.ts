/**
 * Warm the shared exact job count for the Radar globe drawer.
 *
 * The drawer's counts are expensive (1,342 ms Bangalore, 10,070 ms London on 2026-12-11) and shared,
 * so the route that serves them never blocks: a miss answers "not counted" and starts the count in the
 * background. This script keeps the filter sets people actually ask for hot, so that "not counted"
 * stays rare and the number a visitor sees is at most one interval old.
 *
 * It warms the most-requested signatures recorded by the route, not a guessed list. A signature the
 * route has never been asked for is not warmed, because nobody wants it.
 *
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... UPSTASH_REDIS_REST_URL=... UPSTASH_REDIS_REST_TOKEN=... \
 *     npx tsx scripts/warm-job-count-cache.ts [limit]
 *
 * Read-only against Postgres (counts only). Writes only the count cache entries.
 */
import { createClient } from "@supabase/supabase-js";
import { readWarmSignatures, writeJobCount } from "../src/lib/cache/jobCountCache";
import { computeJobCount, type CountClient } from "../src/lib/jobs/jobCountQuery";

const DEFAULT_LIMIT = 40;

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
    process.exit(1);
  }
  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
    // Nothing to warm without a cache, and this must not look like a failure in CI.
    console.log("no Upstash credentials: nothing to warm");
    return;
  }

  const limit = Number(process.argv[2] || DEFAULT_LIMIT);
  const supabase = createClient(url, key, { auth: { persistSession: false } }) as unknown as CountClient;
  const targets = await readWarmSignatures(Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_LIMIT);
  if (targets.length === 0) {
    console.log("no signatures recorded yet: nothing to warm");
    return;
  }

  const started = Date.now();
  let warmed = 0;
  let failed = 0;
  for (const { sig, params } of targets) {
    const n = await computeJobCount(params, supabase);
    if (n === null) {
      failed += 1;
      continue;
    }
    if (await writeJobCount(sig, n, params)) warmed += 1;
  }
  console.log(
    `job count warm: ${warmed} written, ${failed} failed, of ${targets.length} signatures, in ${Math.round((Date.now() - started) / 1000)}s`
  );
  if (warmed === 0 && targets.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error("job count warm failed:", err);
  process.exit(1);
});

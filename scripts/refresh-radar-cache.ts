/**
 * Rebuild the single-row Radar snapshot (public.radar_aggregate_cache) from one grouped SQL read.
 * Run at the end of each ingest run with the service role key in the environment; no time limit here, unlike the edge
 * route, which only ever reads the stored row.
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/refresh-radar-cache.ts
 *
 * The read time is taken before the query and stored as captured_at, so a slow rebuild reports its real age.
 * If the read fails the previous row is left exactly as it was: a stale snapshot with an old captured_at is usable,
 * a half-computed one with a fresh timestamp is not. Exits 1 on any failure.
 */
import { createClient } from "@supabase/supabase-js";
import { buildRadarPayload } from "../src/lib/jobs/radarAggregate";
import { writeRadarCacheRow } from "../src/lib/cache/radarAggregateRow";

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
    process.exit(1);
  }
  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const started = Date.now();

  // Read time, not write time.
  const capturedAt = new Date();
  const payload = await buildRadarPayload(supabase, { capturedAt });

  if (!payload || !payload.header || !Array.isArray(payload.cities) || !(payload.header.totalActive > 0)) {
    console.error("Refusing to write an empty radar snapshot; the previous row is untouched");
    process.exit(1);
  }

  const ok = await writeRadarCacheRow(supabase, payload, capturedAt);
  console.log(
    `radar snapshot: totalActive=${payload.header.totalActive} cities=${payload.cities.length} ` +
      `captured_at=${capturedAt.toISOString()} built in ${Math.round((Date.now() - started) / 1000)}s, row written=${ok}`
  );
  if (!ok) process.exit(1);
}

main().catch((err) => {
  // The previous row stays as it was: no write happened.
  console.error(`radar snapshot rebuild failed, previous snapshot left in place: ${err?.message || err}`);
  process.exit(1);
});

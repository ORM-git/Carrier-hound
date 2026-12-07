/**
 * Rebuild the single-row Radar aggregate cache (public.radar_aggregate_cache) from the masked jobs_public view.
 * Run by the owner or CI with the service role key in the environment; no time limit here, unlike the edge route.
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/refresh-radar-cache.ts
 * Read-only apart from the one cache row. Exits 1 if the aggregate is empty or the row could not be written.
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
  const payload = await buildRadarPayload(supabase);
  const ok = await writeRadarCacheRow(supabase, payload);
  console.log(`radar aggregate: totalActive=${payload?.header?.totalActive} cities=${payload?.cities?.length} built in ${Math.round((Date.now() - started) / 1000)}s, row written=${ok}`);
  if (!ok) process.exit(1);
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});

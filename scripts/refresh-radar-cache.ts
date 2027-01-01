/**
 * Rebuild the single-row Radar aggregate cache (public.radar_aggregate_cache) from the masked jobs_public view.
 * Run by the owner or CI with the service role key in the environment; no time limit here, unlike the edge route.
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/refresh-radar-cache.ts
 * Read-only apart from the one cache row. Exits 1 if the aggregate is empty or the row could not be written.
 */
import { createClient } from "@supabase/supabase-js";
import { buildRadarPayload, radarRefreshNeeded } from "../src/lib/jobs/radarAggregate";
import { newestCompletedIngest } from "../src/lib/jobs/ingestFreshness";
import { readRadarCacheRow, writeRadarCacheRow } from "../src/lib/cache/radarAggregateRow";
import { startCronHeartbeat } from "./lib/cron-heartbeat";

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
  }
  const supabase = createClient(url, key, { auth: { persistSession: false } });

  // Nothing to rebuild when the stored row already carries the newest completed ingest (26 Dec 2026).
  //
  // The aggregate can only change when an ingest finishes, because every count in it comes from rows the ingest
  // wrote and `dataAsOf` is that finish. The workflow fires on `workflow_run: completed` for both ingest pipelines
  // AND on `cron '7,37 * * * *'`, so the clock alone asked for 48 rebuilds a day, most of them over an aggregate
  // that could not have moved. Measured over the 57 hours to 26 Dec: 163 calls of
  // `public.radar_location_groups()` at a mean of 18.6 s and a max of 78.4 s, 5.68% of all database execution time,
  // 93% of them from CI. The gate is the frequency fix; it does not touch why the aggregate is expensive.
  //
  // A skip is a successful run, not a failure: the workflow's job is to keep the row current, and a row that is
  // already current is the outcome it wanted. Exit 0 with the reason in the log.
  // A read that fails here must not skip the rebuild and must not fail the job: an unreadable row is not evidence
  // that the aggregate is current, so the gate falls through to the build, which is the behaviour before the gate.
  let cachedRow: Awaited<ReturnType<typeof readRadarCacheRow>> = null;
  let newestIngest: Awaited<ReturnType<typeof newestCompletedIngest>> = null;
  let gateReadError: string | null = null;
  try {
    [cachedRow, newestIngest] = await Promise.all([readRadarCacheRow(supabase), newestCompletedIngest(supabase)]);
  } catch (err: any) {
    gateReadError = err?.message || String(err);
    console.warn(`radar aggregate: gate read failed (${gateReadError}); rebuilding rather than skipping`);
  }
  const cachedDataAsOf: string | null = (cachedRow?.payload as any)?.header?.dataAsOf ?? null;
  const newestIngestFinishedAt = newestIngest?.finished_at ?? null;
  if (
    !gateReadError &&
    !radarRefreshNeeded({
      hasRow: Boolean(cachedRow),
      cachedDataAsOf,
      newestIngestFinishedAt,
    })
  ) {
    console.log(
      `radar aggregate: skipped - the stored row already carries dataAsOf=${cachedDataAsOf}, which is at or after the newest completed ingest (${newestIngestFinishedAt}). Nothing an ingest has written since then can have changed a count.`
    );
    return;
  }

  const started = Date.now();
  // The one caller that may page the corpus when the grouped read fails (row 424).
  const payload = await buildRadarPayload(supabase, { allowPagedRead: true });
  const ok = await writeRadarCacheRow(supabase, payload);
  console.log(`radar aggregate: totalActive=${payload?.header?.totalActive} cities=${payload?.cities?.length} built in ${Math.round((Date.now() - started) / 1000)}s, row written=${ok}`);
  if (!ok) throw new Error("radar aggregate: the cache row was not written");
}

// Sentry cron check-in (31 Dec 2026): the monitor "radar" alerts when a run never reports in. A skip is a
// successful run, so it closes as ok; a throw closes as error.
const heartbeat = startCronHeartbeat("radar");
main()
  .then(() => heartbeat.ok())
  .catch(async (err) => {
    console.error(err?.message || err);
    await heartbeat.error();
    process.exit(1);
  });

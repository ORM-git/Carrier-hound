/**
 * Print public.job_pool's drift and population numbers.
 *
 * This is the surface the table is watched from, and it exists before the read path on purpose: a canary added after
 * the fact cannot tell you whether the initial fill was correct.
 *
 * The two numbers that matter:
 *   drift_narrow_missing - active jobs with no narrow row. Must be 0 after the fill and must not grow. A growing number
 *                          means the trigger is not firing for some write path.
 *   drift_narrow_orphan  - narrow rows with no active job. Must be 0. Non-zero means a write bypassed the trigger
 *                          (TRUNCATE, disabled trigger, bulk load with triggers off).
 *
 * Exit codes: 0 when both drift counts are 0, 1 when either is non-zero, 2 when the views are missing (the migrations
 * are not applied). A workflow step that runs this therefore fails loudly on drift instead of logging a number nobody
 * reads.
 *
 * Usage: npx tsx scripts/job-pool-canary.ts [--json]
 */
import { createClient } from "@supabase/supabase-js";

async function main() {
  const json = process.argv.includes("--json");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.");
    process.exit(2);
  }
  const supabase = createClient(url, key, { auth: { persistSession: false } });

  const [totals, byWorkModel, topPlaces] = await Promise.all([
    supabase.from("job_pool_canary").select("*").maybeSingle(),
    supabase.from("job_pool_by_work_model").select("*"),
    supabase.from("job_pool_top_places").select("*"),
  ]);

  const missingView = [totals, byWorkModel, topPlaces].find((r) => r.error);
  if (missingView?.error) {
    console.error(`Canary views are not readable: ${missingView.error.message}`);
    console.error("Apply 20261225f_jobs_pool_canary_view.sql first.");
    process.exit(2);
  }

  const t = (totals.data || {}) as Record<string, number | null>;
  const driftMissing = Number(t.drift_narrow_missing ?? 0);
  const driftOrphan = Number(t.drift_narrow_orphan ?? 0);

  if (json) {
    console.log(
      JSON.stringify(
        { totals: t, byWorkModel: byWorkModel.data ?? [], topPlaces: topPlaces.data ?? [] },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `job_pool: ${t.narrow_rows ?? 0} rows | drift missing ${driftMissing} | drift orphan ${driftOrphan} | ` +
        `no place key ${t.no_place_key ?? 0} | work_model populated ${t.work_model_populated ?? 0}`,
    );
    console.log("by work_model:");
    for (const row of (byWorkModel.data || []) as { work_model: string; rows: number }[]) {
      console.log(`  ${row.work_model}: ${row.rows}`);
    }
    console.log("top places:");
    for (const row of (topPlaces.data || []) as { place_key: string; rows: number }[]) {
      console.log(`  ${row.place_key}: ${row.rows}`);
    }
  }

  if (driftMissing > 0 || driftOrphan > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

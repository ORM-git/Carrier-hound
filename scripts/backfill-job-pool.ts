/**
 * Fill public.job_pool from public.jobs, in batches, with a dry run first.
 *
 * This is the only writer of the narrow table besides the trigger in 20261225e. It is never a migration: a 767,996-row
 * insert inside a migration is a long transaction and an all-or-nothing rollback, and the table has to be able to be
 * filled, inspected and re-run.
 *
 * What it does, in order:
 *   1. Reports the drift numbers from public.job_pool_canary before touching anything.
 *   2. With --dry-run (the default is a real run only when --apply is passed) it walks the same pages, counts what it
 *      would insert, and writes nothing.
 *   3. Otherwise it inserts the rows that are missing, batch by batch, keyset on jobs.id. Insert-only: a row the
 *      trigger already wrote is never overwritten here, because the trigger has the fresher value.
 *
 * What it does NOT do: delete orphans. An orphan means a write path bypassed the trigger (a TRUNCATE, a disabled
 * trigger, a bulk load with triggers off), and guessing which side is right from a script is how a copy becomes a
 * second source of truth. It reports them and stops.
 *
 * Cost: the walk reads about 170MB of narrow columns from `jobs` in batches of 500. Run it when the read path is quiet;
 * it does not touch the pool read's statement, but it does hold connections like any other client.
 *
 * Usage:
 *   npx tsx scripts/backfill-job-pool.ts --dry-run
 *   npx tsx scripts/backfill-job-pool.ts --apply --batch 500
 *   npx tsx scripts/backfill-job-pool.ts --apply --limit 5000     # first slice, to watch ingest wall time
 */
import { createClient } from "@supabase/supabase-js";

const COLUMNS =
  "id, posted_at, first_seen_at, work_model, remote, remote_scope, remote_eligibility, job_type, title, location, " +
  "country_code, city, category, job_function_category, job_function_section, salary_min, salary_max";

type JobRow = Record<string, unknown> & { id: string; city: string | null };

function arg(name: string, fallback: string | null = null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")) return process.argv[i + 1];
  return process.argv.includes(`--${name}`) ? "" : fallback;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const dryRun = !apply;
  const batch = Math.max(50, Math.min(2000, parseInt(arg("batch") || "500", 10) || 500));
  const limit = parseInt(arg("limit") || "0", 10) || 0;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.");
    process.exit(1);
  }
  const supabase = createClient(url, key, { auth: { persistSession: false } });

  const before = await supabase.from("job_pool_canary").select("*").maybeSingle();
  if (before.error) {
    console.error(`Canary view read failed: ${before.error.message}`);
    console.error("Apply 20261225f before running this, or the fill cannot be checked.");
    process.exit(1);
  }
  console.log(`canary before: ${JSON.stringify(before.data)}`);
  const orphans = Number((before.data as Record<string, unknown> | null)?.drift_narrow_orphan ?? 0);
  if (orphans > 0) {
    console.error(
      `Refusing to run: ${orphans} narrow rows have no active job. A write path bypassed the trigger; fix that first.`,
    );
    process.exit(1);
  }

  let scanned = 0;
  let inserted = 0;
  let lastId = "";
  const buckets = { withCity: 0, noCity: 0, withWorkModel: 0 };

  while (true) {
    if (limit > 0 && scanned >= limit) break;
    const pageSize = limit > 0 ? Math.min(batch, limit - scanned) : batch;
    let query = supabase
      .from("jobs")
      .select(COLUMNS)
      .eq("status", "active")
      // The same predicate the trigger keeps: status active and is_active not explicitly false. Matching it here means
      // the fill cannot create a row the trigger would have deleted.
      .or("is_active.is.null,is_active.eq.true")
      .order("id", { ascending: true })
      .limit(pageSize);
    // The first page has no lower bound: id > '' is not a uuid and Postgres rejects it.
    if (lastId) query = query.gt("id", lastId);

    const { data, error } = await query;
    if (error) {
      console.error(`Read failed: ${error.message}`);
      process.exit(1);
    }
    const rows = (data || []) as unknown as JobRow[];
    if (rows.length === 0) break;
    scanned += rows.length;
    lastId = rows[rows.length - 1].id;

    const payload = rows.map((row) => ({
      job_id: row.id,
      posted_at: row.posted_at ?? null,
      first_seen_at: row.first_seen_at ?? null,
      work_model: row.work_model ?? null,
      remote: row.remote ?? null,
      remote_scope: row.remote_scope ?? null,
      remote_eligibility: row.remote_eligibility ?? null,
      job_type: row.job_type ?? null,
      title: row.title ?? null,
      location: row.location ?? null,
      country_code: row.country_code ?? null,
      city: row.city ?? null,
      place_key: row.city ? String(row.city).trim().toLowerCase() : null,
      category: row.category ?? null,
      job_function_category: row.job_function_category ?? null,
      job_function_section: row.job_function_section ?? null,
      salary_min: row.salary_min ?? null,
      salary_max: row.salary_max ?? null,
    }));

    for (const p of payload) {
      if (p.place_key) buckets.withCity += 1;
      else buckets.noCity += 1;
      if (p.work_model) buckets.withWorkModel += 1;
    }

    if (!dryRun) {
      // Insert-only: a row the trigger already wrote is fresher than this snapshot.
      const { error: writeError } = await supabase
        .from("job_pool")
        .upsert(payload, { onConflict: "job_id", ignoreDuplicates: true });
      if (writeError) {
        console.error(`Write failed at ${scanned} rows: ${writeError.message}`);
        process.exit(1);
      }
    }
    inserted += payload.length;
    if (scanned % (batch * 20) === 0) console.log(`  ...${scanned} scanned, ${inserted} would insert`);
  }

  console.log(
    `${dryRun ? "DRY RUN" : "APPLIED"}: scanned ${scanned}, ${dryRun ? "would insert" : "offered"} ${inserted}; ` +
      `with city ${buckets.withCity}, no city ${buckets.noCity}, work_model present ${buckets.withWorkModel}`,
  );

  const after = await supabase.from("job_pool_canary").select("*").maybeSingle();
  console.log(`canary after: ${JSON.stringify(after.data)}`);
  if (dryRun) console.log("Nothing written. Re-run with --apply to fill.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

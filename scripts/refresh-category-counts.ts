/**
 * Rebuild the stored category counts (public.job_category_count_snapshot) from
 * public.job_category_counts(null, null) - the unfiltered pair only (29 Dec 2026).
 *
 * Run by .github/workflows/job-function-facets-refresh.yml, beside the facet snapshot rebuild, on that workflow's
 * 30-minute tick. Not a second clock: the two numbers come from the same corpus and change for the same reason, and the
 * gate below means a tick that finds nothing new costs two small reads instead of the whole-corpus aggregate.
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/refresh-category-counts.ts
 *
 * WHY THE UNFILTERED PAIR AND NOTHING ELSE. It is the aggregate that reads the whole active corpus: 380 calls, mean
 * 2,703 ms, max 16,685 ms (pg_stat_user_functions, 28 Dec). A country or job-type pair is restricted to that country's
 * rows by an index that already exists, so those stay on the RPC and the mobile sheets that ask for them keep working
 * exactly as they do now. Adding them later is more rows of the same shape, not a schema change - do not anticipate them.
 *
 * ONE WRITE, NO WINDOW. `upsert` is a single `insert ... on conflict (country_code, job_type) do update`: a reader sees the
 * previous complete row or the new complete row, never a partial set, and a second writer overwrites the same key instead
 * of adding a second version of the truth. The two shapes that look tidier and are worse - `truncate` + insert, and
 * `delete` + insert outside a transaction - both have a window where the drawer's opening request reads an empty table.
 *
 * THE GUARD. A total that fell below CATEGORY_COUNT_MIN_TOTAL_RATIO (default 0.8) of the stored one is refused, because
 * that is what an aggregate over a half-loaded corpus looks like while two ingest runs overlap. A refused write leaves the
 * previous row in place and is invisible to readers; a written half-count blanks the category list. Setting the variable
 * accepts a real shrink and says so in the log, because a guard that can be switched off silently is a guard nobody
 * trusts.
 *
 * Exits 1 when the RPC fails, when it returns nothing usable, when the guard refuses, when the write fails, when the row
 * is not visible on read-back after a successful write, or when a skip is claimed with no readable row to answer the
 * route. Exits 0 on a successful skip and on a verified write.
 */
import { createClient } from "@supabase/supabase-js";
import {
  CATEGORY_COUNT_SNAPSHOT_TABLE,
  CATEGORY_SNAPSHOT_MIN_TOTAL_RATIO,
  categoryCountShrinkRefused,
  categorySnapshotRefreshNeeded,
  readBackOnce,
  shrinkGuardOffNotice,
  snapshotWriteVisible,
} from "../src/lib/cache/categoryCountSnapshot";
import { newestCompletedIngest } from "../src/lib/jobs/ingestFreshness";

/** The pair the drawer opens with. An absent parameter is the empty string, because the primary key cannot hold NULL. */
const COUNTRY_CODE = "";
const JOB_TYPE = "";
/** The table's own ceiling (job_category_count_snapshot_size). Checked here so a write fails loudly, not with a 23514. */
const MAX_PAYLOAD_BYTES = 65536;

type CountRow = { category: string | null; job_count: number | string | null; total_jobs?: number | string | null };

function minTotalRatio(): number {
  const raw = Number(process.env.CATEGORY_COUNT_MIN_TOTAL_RATIO);
  if (!Number.isFinite(raw) || raw < 0) return CATEGORY_SNAPSHOT_MIN_TOTAL_RATIO;
  return raw > 1 ? 1 : raw;
}

/**
 * The stored row's age and total, and whether the read itself failed. Never the payload.
 *
 * `error` is the whole point (2 Jan 2027): a read that failed, a read that answered no row and a row whose total is
 * unusable all used to arrive as the same null, so the read-back guard could not tell a transient failure from a write
 * that never landed. The gate still treats every one of them as "no usable row" - an unreadable row is not evidence
 * that the counts are current - but the read-back now retries a failed read and names it when it gives up.
 */
async function readStored(supabase: any): Promise<{
  row: { computedAt: string | null; total: number | null } | null;
  error: string | null;
}> {
  try {
    const { data, error } = await supabase
      .from(CATEGORY_COUNT_SNAPSHOT_TABLE)
      .select("computed_at, total_jobs")
      .eq("country_code", COUNTRY_CODE)
      .eq("job_type", JOB_TYPE)
      .maybeSingle();
    if (error) return { row: null, error: error.message || String(error) };
    if (!data) return { row: null, error: null };
    const total = Number(data.total_jobs);
    return {
      row: {
        computedAt: typeof data.computed_at === "string" ? data.computed_at : null,
        total: Number.isFinite(total) && total > 0 ? total : null,
      },
      error: null,
    };
  } catch (err: any) {
    return { row: null, error: err?.message || String(err) };
  }
}

/**
 * The rows the reader parses, or null when the RPC answered with nothing usable.
 *
 * `total_jobs` comes from the function's own window sum, so it is the same on every row; the sum of job_count is the
 * fallback for the case where that column is absent. They agree by construction, and the stored total is the one the
 * guard compares, so it is read from the answer rather than recomputed and hoped over.
 */
function usableRows(payload: unknown): { rows: Array<{ category: string | null; job_count: number }>; total: number } | null {
  if (!Array.isArray(payload) || payload.length === 0) return null;
  const rows: Array<{ category: string | null; job_count: number }> = [];
  let sum = 0;
  for (const raw of payload as CountRow[]) {
    const count = Number(raw?.job_count);
    if (!Number.isFinite(count) || count < 0) return null;
    rows.push({ category: typeof raw?.category === "string" ? raw.category : null, job_count: count });
    sum += count;
  }
  const reported = Number((payload as CountRow[])[0]?.total_jobs);
  return { rows, total: Number.isFinite(reported) && reported > 0 ? reported : sum };
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
    process.exit(1);
  }
  const supabase = createClient(url, key, { auth: { persistSession: false } });

  // A failed gate read refreshes rather than skipping: an unreadable row is not evidence that the counts are current.
  // The gate read is retried once, like the read-back (2 Jan 2027): one failed read used to be the same answer as "no
  // row", and that answer both refreshed the run and quietly left it with no shrink guard.
  const gateRead = await readBackOnce(async () => {
    const read = await readStored(supabase);
    return { value: read.row, error: read.error };
  });
  const stored = gateRead.value;
  const shrinkGuardOff = gateRead.error !== null;
  if (shrinkGuardOff) {
    // Loud on purpose: this run refreshes without the guard, and the Actions log is where that has to be visible.
    console.warn(shrinkGuardOffNotice(gateRead.attempts, String(gateRead.error)));
  }
  let gate = { refresh: true, reason: "gate-read-failed" as string };
  try {
    const newest = await newestCompletedIngest(supabase);
    gate = categorySnapshotRefreshNeeded({
      hasSnapshot: Boolean(stored),
      computedAt: stored?.computedAt ?? null,
      newestIngestFinishedAt: newest?.finished_at ?? null,
    });
  } catch (err: any) {
    console.warn(`category counts: gate read failed (${err?.message || String(err)}); refreshing rather than skipping`);
  }
  if (!gate.refresh) {
    // A skip is only honest if there IS a row answering the route: "nothing changed" and "nothing is there" print the
    // same sentence otherwise, and the second one means the drawer is serving no categories at all.
    if (!stored || !stored.total) {
      console.error(`category counts: skipped (${gate.reason}) but no readable snapshot row exists - the route would answer with no categories`);
      process.exit(1);
    }
    console.log(
      `category counts: skipped (${gate.reason}) - the stored row already carries the newest completed ingest and is inside the freshness bound. Nothing an ingest has written since then can have changed a count.`,
    );
    return;
  }
  console.log(`category counts: refreshing (${gate.reason})`);

  const started = Date.now();
  const { data, error } = await supabase.rpc("job_category_counts", { p_country_code: null, p_job_type: null });
  if (error) {
    console.error(`category counts: job_category_counts(null, null) failed: ${error.message || String(error)}`);
    process.exit(1);
  }
  const usable = usableRows(data);
  if (!usable) {
    // An empty count would make the drawer offer no categories at all, so it is never written - the stored row, if any,
    // keeps answering until the next tick.
    console.error("category counts: job_category_counts(null, null) returned nothing usable; not writing an empty row");
    process.exit(1);
  }

  const ratio = minTotalRatio();
  const override = process.env.CATEGORY_COUNT_MIN_TOTAL_RATIO !== undefined && process.env.CATEGORY_COUNT_MIN_TOTAL_RATIO !== "";
  if (override) {
    // A deliberate bypass must leave a trace, naming the ratio in use and what it let through, in the run's own output.
    console.log(
      `category counts: shrink guard OVERRIDDEN for this run - ratio=${ratio}, stored=${stored?.total ?? "none"}, incoming=${usable.total}`,
    );
  }
  if (categoryCountShrinkRefused({ previousTotal: stored?.total ?? null, incomingTotal: usable.total, ratio })) {
    console.error(
      `category counts refused: total ${usable.total} is below ${Math.round(ratio * 100)}% of the stored ${stored?.total ?? "none"}` +
        ` (set CATEGORY_COUNT_MIN_TOTAL_RATIO to accept a real shrink). The previous row still answers.`,
    );
    process.exit(1);
  }

  const bytes = new TextEncoder().encode(JSON.stringify(usable.rows)).length; // UTF-8 bytes, what the table CHECK counts
  if (bytes > MAX_PAYLOAD_BYTES) {
    console.error(`category counts refused: ${bytes} bytes of rows is over the table's ${MAX_PAYLOAD_BYTES}-byte ceiling`);
    process.exit(1);
  }

  const writtenAt = new Date().toISOString();
  // One statement, one key, no delete window. See the header for the two shapes this must never become.
  const { error: writeErr } = await supabase.from(CATEGORY_COUNT_SNAPSHOT_TABLE).upsert(
    [
      {
        country_code: COUNTRY_CODE,
        job_type: JOB_TYPE,
        rows: usable.rows,
        total_jobs: usable.total,
        payload_bytes: bytes,
        computed_at: writtenAt,
      },
    ],
    { onConflict: "country_code,job_type" },
  );
  if (writeErr) {
    console.error(`category counts: writing ${CATEGORY_COUNT_SNAPSHOT_TABLE} failed: ${writeErr.message || String(writeErr)}`);
    process.exit(1);
  }

  // Prove it landed: the row the route reads must now carry this run's timestamp and this run's total. A rebuild step
  // that writes nothing looks exactly like one that works, and this number is served to readers.
  //
  // A failed read is not an absent row (2 Jan 2027): the read is tried once more before the run is called failed, and a
  // read that fails twice is reported as the read failure it is. A read that succeeds and finds no row, or a row this
  // run did not write, still fails the run - those are the answers this guard exists to refuse.
  const readBack = await readBackOnce(async () => {
    const read = await readStored(supabase);
    return { value: read.row, error: read.error };
  });
  const verified = snapshotWriteVisible({ writtenAt, writtenTotal: usable.total, stored: readBack.value });
  if (!verified.ok) {
    console.error(
      `category counts: the write is not visible on read-back - ${verified.reason}` +
        (readBack.error ? ` (the read itself failed ${readBack.attempts} time(s): ${readBack.error})` : ""),
    );
    process.exit(1);
  }

  console.log(
    `category counts: wrote ${usable.rows.length} categories, total ${usable.total}, ${bytes} bytes, in ${Date.now() - started} ms` +
      ` (previous total ${stored?.total ?? "none"}${shrinkGuardOff ? ", shrink guard OFF: the stored row could not be read" : ""})`,
  );
}

main().catch((err) => {
  console.error(`category counts: ${err?.message || String(err)}`);
  process.exit(1);
});

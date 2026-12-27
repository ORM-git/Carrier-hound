/**
 * scripts/backfill-description-chars.ts
 *
 * Fill `job_descriptions.description_chars` for rows that do not have it yet, in batches.
 *
 * What it writes: the character length of `description_text`, nothing else. The column exists so a feed page can tell
 * a snippet from a complete posting - and "no body" from "not read yet" - without paying to read 25 bodies on every
 * load (measured warm: 452ms of a 1651ms signed-in answer, build c53e1b142180, 27 Dec 2026). It does not read or
 * write `description_text`'s content, does not touch `jobs`, and cannot change a score: nothing that scores reads this
 * column.
 *
 * Why it is safe to run while the feed serves: the read that will use it falls back to reading the text for any row
 * whose value is NULL, so every row this script has not reached behaves exactly as it does today. The script is
 * resumable by construction for the same reason - `description_chars IS NULL` IS the work list, so a restart re-does
 * nothing and a run that is interrupted loses no work.
 *
 * Two stops, both deliberate:
 * - the column not existing yet is reported in one line and the script exits 0. Run before the migration it says
 *   "column not present" rather than throwing a Postgres error that reads like a bug;
 * - a batch whose row count is more than 2x or less than 0.5x the previous batch's stops the run and reports. A work
 *   list that suddenly doubles or halves is the signature of a wrong predicate, not of a thin tail.
 *
 * Pace: a fixed pause between batches, 5 seconds by default (`BACKFILL_DESCRIPTION_CHARS_PAUSE_MS`), which puts the
 * run near 100 row-updates a second. That number is in the FILE rather than left to the runner on purpose: 500-row
 * batches back to back is ~500 rows a second, two orders of magnitude above the table's normal write rate, and a
 * pacing decision taken at run time is exactly the unrecorded deviation that makes a post-mortem impossible. The pass
 * takes about 2.6 hours at this pace rather than 30 minutes, which is fine - it is resumable and nothing waits on it.
 *
 * Usage:
 *   tsx scripts/backfill-description-chars.ts --dry-run --limit 500
 *   tsx scripts/backfill-description-chars.ts --limit 5000 --batch 500
 *   tsx scripts/backfill-description-chars.ts            # every row still missing the value
 *
 * Progress: `written so far` moves on every batch; the exact remaining count is taken on the first batch and then
 * every twentieth, because the column is deliberately unindexed and a count is a sequential scan (5.3-6.1s measured
 * against production warm, versus 1.8s for a batch).
 *
 * The unit this column stores is JavaScript `String.length` - UTF-16 code units, one MORE than PostgreSQL `length()`
 * for every astral character in a body. Any later SQL check of this column must compare against `length(description_text)`
 * with that difference in mind; a reader in JavaScript is the case the column exists for.
 *
 * Env: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY),
 *      BACKFILL_DESCRIPTION_CHARS_PAUSE_MS (default 5000, the pause between batches).
 */

import { createClient } from "@supabase/supabase-js";
import * as dotenv from "dotenv";

dotenv.config({ path: ".env.local" });
dotenv.config();

/**
 * How often the run asks how many rows are left (27 Dec 2026).
 *
 * An exact count on `description_chars` is a sequential scan - the column is deliberately unindexed - and production
 * measured 5.3-6.1s per count against 1.8s for a batch's own read and write. Counting every batch would have made the
 * progress line the most expensive part of the run: 1,589 scans over a table the feed is reading. Every twentieth
 * batch is a number that is still true, at a twentieth of the scans.
 */
const PROGRESS_COUNT_EVERY = 20;

interface Row {
  job_id: string;
  description_text: string | null;
}

function arg(name: string, fallback: string | null = null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  return next && !next.startsWith("--") ? next : "true";
}

/** The one thing that says whether the column exists: selecting it answers an error when it does not. */
async function columnPresent(supabase: any): Promise<{ present: boolean; detail?: string }> {
  const { error } = await supabase.from("job_descriptions").select("job_id, description_chars").limit(1);
  if (!error) return { present: true };
  const message = String(error.message || error.code || error);
  // PostgREST answers 42703 / "column ... does not exist" for a column the schema does not have.
  if (/42703|does not exist|column .*description_chars/i.test(message)) return { present: false, detail: message };
  throw new Error(message);
}

async function remaining(supabase: any): Promise<number | null> {
  const { count, error } = await supabase
    .from("job_descriptions")
    .select("job_id", { count: "exact", head: true })
    .is("description_chars", null);
  if (error) return null;
  return typeof count === "number" ? count : null;
}

async function main() {
  const dryRun = arg("dry-run") === "true";
  const limit = Number(arg("limit", "100000"));
  const batch = Math.max(1, Math.min(500, Number(arg("batch", "500"))));

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.");
    process.exit(1);
  }

  const supabase = createClient(url, key, { auth: { persistSession: false } });

  const column = await columnPresent(supabase);
  if (!column.present) {
    console.log("job_descriptions.description_chars is not present yet - apply 20261227s_job_descriptions_description_chars.sql first. Nothing to do.");
    return;
  }

  const pauseMs = Math.max(0, Number(process.env.BACKFILL_DESCRIPTION_CHARS_PAUSE_MS ?? "5000") || 0);

  const totalAtStart = await remaining(supabase);
  console.log(`Rows still missing description_chars at start: ${totalAtStart === null ? "unknown" : totalAtStart}`);
  console.log(`${dryRun ? "DRY RUN - nothing will be written. " : ""}Batch size ${batch}, limit ${limit}, pause between batches ${pauseMs}ms (about ${pauseMs > 0 ? Math.round((batch / ((pauseMs + 1000) / 1000))) : batch} rows a second at a one-second batch).`);

  let lastJobId: string | null = null;
  let written = 0;
  let processed = 0;
  let previousBatchRows: number | null = null;
  let batchNumber = 0;

  while (processed < limit) {
    // Paged by job_id ascending, not by OFFSET: a keyset walk cannot skip a row when another writer lands between
    // batches, and the work list (IS NULL) is already the resume point.
    let query = supabase
      .from("job_descriptions")
      .select("job_id, description_text")
      .is("description_chars", null)
      .order("job_id", { ascending: true })
      .limit(Math.min(batch, limit - processed));
    if (lastJobId !== null) query = query.gt("job_id", lastJobId);

    const { data, error } = await query;
    if (error) {
      console.error(`Read failed at job_id > ${lastJobId ?? "(start)"}: ${error.message || error}`);
      process.exit(1);
    }
    const rows = (data || []) as Row[];
    if (rows.length === 0) {
      console.log("No rows left to fill.");
      break;
    }

    // The guard. A work list that doubles or halves between batches is a wrong predicate, not a thin tail.
    if (previousBatchRows !== null && rows.length !== previousBatchRows && processed + rows.length < limit) {
      const ratio = rows.length / previousBatchRows;
      if (ratio > 2 || ratio < 0.5) {
        console.error(
          `Stopping: this batch has ${rows.length} rows against ${previousBatchRows} in the previous one (${ratio.toFixed(2)}x). ` +
          `That is the signature of a wrong work list, not a tail. Nothing after the last written batch was touched.`
        );
        break;
      }
    }
    previousBatchRows = rows.length;

    // Progress is visible as progress, not as a long silence - but not at the price of a table scan per batch. The
    // migration deliberately added no index on `description_chars`, so an exact count is a sequential scan: measured
    // against production warm, 5,262ms and 6,067ms per count against 1,770ms for a 500-row keyset batch. Counting every
    // twentieth batch keeps the number honest and the log moving; `written so far` moves on every batch either way.
    batchNumber += 1;
    const countedThisBatch = batchNumber === 1 || batchNumber % PROGRESS_COUNT_EVERY === 0;
    const stillToDo = countedThisBatch ? await remaining(supabase) : null;
    console.log(
      `Batch ${batchNumber}: ${rows.length} rows (job_id > ${lastJobId ?? "(start)"}) | ` +
      `remaining before this batch: ${countedThisBatch ? (stillToDo === null ? "unknown" : stillToDo) : `not counted (every ${PROGRESS_COUNT_EVERY})`} | ` +
      `written so far: ${written}`
    );

    const updates = rows.map((row) => ({
      job_id: row.job_id,
      // The stored text's own length, and 0 when the row exists with no text - "measured and empty" is a different
      // fact from "not measured", and this script is the only thing that can tell them apart. The unit is JavaScript's
      // `String.length`: UTF-16 code units, which is one MORE than PostgreSQL `length()` for every astral character in
      // the body. Every reader of this column is JavaScript, so this is the unit that matters; a SQL comparison would
      // have to say `length(description_text)` and would disagree on those rows. Settle that before any query reads it.
      description_chars: typeof row.description_text === "string" ? row.description_text.length : 0,
    }));

    if (!dryRun) {
      // One upsert per batch, keyed on job_id: the same shape the ingest writes, so a concurrent ingest write and this
      // one cannot disagree about a row's length.
      const { error: writeError } = await supabase
        .from("job_descriptions")
        .upsert(updates, { onConflict: "job_id" });
      if (writeError) {
        console.error(`Write failed for the batch after job_id ${lastJobId ?? "(start)"}: ${writeError.message || writeError}`);
        process.exit(1);
      }
      written += updates.length;
    }

    processed += rows.length;
    lastJobId = rows[rows.length - 1].job_id;

    // The pace, and it is deliberately not "as fast as the database will take it": the ingest writes single-digit rows
    // a second and there is no quiet gap long enough to hide in (the gap between shards is 7 minutes). A pause here is
    // what keeps this a backfill rather than a load test on the table the ingest is writing to.
    if (pauseMs > 0 && processed < limit) await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }

  const totalAtEnd = await remaining(supabase);
  console.log(
    `${dryRun ? "Dry run complete" : "Backfill complete"}: processed ${processed}, written ${written}. ` +
    `Remaining after the run: ${totalAtEnd === null ? "unknown" : totalAtEnd} (was ${totalAtStart === null ? "unknown" : totalAtStart}).`
  );
}

main().catch((err) => {
  console.error(err?.message || String(err));
  process.exit(1);
});

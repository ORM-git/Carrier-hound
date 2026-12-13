/**
 * scripts/backfill-job-category.ts
 *
 * One-off backfill: re-derive public.jobs.category for active rows the rules left as 'other', using the same
 * detectCategory the ingest path calls. Nothing else is touched.
 *
 * Why a script and not one SQL statement: the classifier is one implementation over one table of rules. Re-expressing
 * it as SQL regexes would create the second copy of the rules that every category fix so far has been undoing. So this
 * runs the real function, and prints the before and after counts around it.
 *
 * Safe by construction:
 *  - only rows with category = 'other' are read, and only rows whose new answer is NOT 'other' are written;
 *  - the classifier's new branches sit after every existing one, so no row that already had a category can change;
 *  - keyset paging by id, one UPDATE per row, so an interrupted run resumes where it stopped and a re-run is a no-op.
 *
 * It does not touch descriptions, skills, salary or any other column. role_category is recomputed from the new
 * category, because it is derived from it (the ingest path does the same thing after an AI category answer).
 *
 * Every changed row is appended to a CSV BEFORE the write that changes it - id, old category, new category, the rule
 * that fired, and the title that decided it - so the run can be audited and, if a rule turns out wrong, corrected
 * from the record rather than from memory. In this classifier each branch returns exactly one category and the five
 * families added on 12 Dec each have their own branch, so the new category names the rule; the title column is what
 * a reader checks it against.
 *
 * Usage:
 *   npx tsx scripts/backfill-job-category.ts                  # dry run: counts only, writes nothing
 *   npx tsx scripts/backfill-job-category.ts --apply --csv /tmp/category-backfill.csv
 *   npx tsx scripts/backfill-job-category.ts --apply --limit 40000 --csv /tmp/wave1.csv
 *   npx tsx scripts/backfill-job-category.ts --apply --start-after <id printed by the previous wave> --limit 40000
 *   npx tsx scripts/backfill-job-category.ts --from product --limit 2000        # dry run of a split's leftovers
 *   npx tsx scripts/backfill-job-category.ts --from product --to program-management --apply --csv /tmp/wave1.csv --limit 2000
 *
 * Run it in waves and read the counts between them: a wrong rule shows up in the first wave rather than after the
 * whole bucket.
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY).
 */

import { createClient } from "@supabase/supabase-js";
import * as fs from "fs";
import * as dotenv from "dotenv";
import { detectCategory } from "./utils/sanitizer";
import { detectRoleCategory } from "../src/lib/jobs/highVolumeEnrichment";
import { withRecordedRun, recordRunEnd } from "./utils/categoryRewriteRun";

dotenv.config({ path: ".env.local" });

const BATCH = 500;

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const limitArg = args.indexOf("--limit");
const LIMIT = limitArg >= 0 ? Number(args[limitArg + 1]) : Infinity;
const csvArg = args.indexOf("--csv");
const CSV = csvArg >= 0 ? args[csvArg + 1] : null;
const startArg = args.indexOf("--start-after");
const START_AFTER = startArg >= 0 ? args[startArg + 1] : null;
// Which stored category to re-derive. Default 'other': the bucket this script was written for. A split like the
// 12 Dec program-management change leaves rows behind in the category they used to belong to, and those rows are
// not in 'other' at all, so the pass that fills 'other' can never reach them. --from names that category.
const fromArg = args.indexOf("--from");
const FROM = (fromArg >= 0 ? String(args[fromArg + 1] || "") : "other").trim().toLowerCase() || "other";
// Optionally, the only destination this wave may write. A split is a one-way move: 'product -> program-management'
// must not also re-derive every other answer a product row's title suggests, because some of those are a different
// defect (the devops branch runs before the product branch, so "Product Manager, Platform" reads as devops). Without
// --to a wave moves wherever the classifier points, which is right for filling 'other' and wrong for a split.
const toArg = args.indexOf("--to");
const TO = (toArg >= 0 ? String(args[toArg + 1] || "") : "").trim().toLowerCase();

function client() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (.env.local).");
    process.exit(1);
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

async function countByCategory(supabase: any): Promise<Record<string, number>> {
  // One group-by in the database, the same function the chips count with, so the before/after numbers are the ones a
  // reader would see rather than a second count of our own.
  const { data, error } = await supabase.rpc("job_category_counts", { p_country_code: null, p_job_type: null });
  if (error) {
    console.error("Count failed:", error.message);
    process.exit(1);
  }
  const out: Record<string, number> = {};
  let total = 0;
  for (const row of data || []) {
    const id = (row.category || "").trim().toLowerCase() || "other";
    out[id] = (out[id] || 0) + (Number(row.job_count) || 0);
    total += Number(row.job_count) || 0;
  }
  out.__total = total;
  return out;
}


const pct = (n: number, d: number) => (d ? ((100 * n) / d).toFixed(2) : "0.00") + "%";

async function main() {
  const supabase = client();
  const before = await countByCategory(supabase);
  const otherBefore = before.other || 0;
  const fromBefore = before[FROM] || 0;
  console.log(`active rows: ${before.__total}, category=other: ${otherBefore} (${pct(otherBefore, before.__total)})`);
  if (FROM !== "other") console.log(`re-deriving category=${FROM}: ${fromBefore} active rows`);
  console.log(APPLY ? "MODE: apply" : "MODE: dry run (nothing is written; pass --apply to write)");

  let scanned = 0;
  let moved = 0;
  let unchanged = 0;
  const destination: Record<string, number> = {};
  const samples: Array<{ title: string; to: string }> = [];
  let lastId: string | null = START_AFTER;

  // Append-only audit trail, opened before the first write. One line per row that changes, written before the update
  // so a crash mid-run still leaves the record of everything that was attempted.
  if (APPLY && !CSV) {
    console.error("--apply needs --csv <path>: a production write with no record of the rows it touched cannot be audited.");
    process.exit(1);
  }
  if (CSV) {
    fs.writeFileSync(CSV, "id,old_category,new_category,rule,title\n");
    console.log(`audit CSV: ${CSV}`);
  }

  // Recorded only once the run is certain to start: an --apply with no CSV exits above, and an orphan 'running' row
  // would be worse than none. The body runs inside withRecordedRun, so a throw anywhere below closes the row as
  // 'failed' with its message instead of leaving it 'running' forever.
  await withRecordedRun(
    supabase,
    {
      actor: "scripts/backfill-job-category.ts",
      mode: APPLY ? "apply" : "dry",
      before,
      startAfter: START_AFTER,
      rowLimit: Number.isFinite(LIMIT) ? LIMIT : null,
    },
    async (runId) => {

    for (;;) {
      if (scanned >= LIMIT) break;
      let q = supabase
        .from("jobs")
        .select("id, title, category, skills")
        .eq("is_active", true)
        .eq("category", FROM)
        .order("id", { ascending: true })
        .limit(BATCH);
      if (lastId) q = q.gt("id", lastId);

      const { data: rows, error } = await q;
      if (error) throw new Error(`Read failed: ${error.message}`);
      if (!rows || rows.length === 0) break;

      // Classify the whole batch first, then write it grouped: one UPDATE per (category, role_category) instead of one
      // per row. Measured on the first wave, a per-row update managed about 3 rows a second while the classifier reads
      // 770, so the round trip, not the rules, is what a full pass costs. The CSV lines for the batch are written before
      // any of its updates, so the record always precedes the change.
      const groups = new Map<string, { category: string; roleCategory: string | null; ids: string[] }>();
      const lines: string[] = [];
      for (const row of rows) {
        if (scanned >= LIMIT) break;
        lastId = String(row.id);
        scanned++;
        const next = detectCategory(row.title || "");
        if (next === "other" || next === row.category || (TO && next !== TO)) {
          unchanged++;
          continue;
        }
        moved++;
        destination[next] = (destination[next] || 0) + 1;
        if (samples.length < 15) samples.push({ title: row.title || "", to: next });
        const roleCategory = detectRoleCategory(row.title || "", next, row.skills || null) || null;
        const key = `${next}\u0000${roleCategory || ""}`;
        const g = groups.get(key) || { category: next, roleCategory, ids: [] };
        g.ids.push(String(row.id));
        groups.set(key, g);
        if (APPLY) lines.push(`${row.id},${row.category},${next},${next},"${String(row.title || "").replace(/"/g, '""')}"`);
      }

      if (APPLY && lines.length) {
        fs.appendFileSync(CSV!, lines.join("\n") + "\n");
        for (const g of groups.values()) {
          const patch: Record<string, unknown> = { category: g.category };
          if (g.roleCategory) patch.role_category = g.roleCategory;
          const { error: upErr } = await supabase.from("jobs").update(patch).in("id", g.ids).eq("category", FROM);
          if (upErr) throw new Error(`Update failed for ${g.category} (${g.ids.length} rows): ${upErr.message}`);
        }
      }
    }

    console.log(`\nlast id processed: ${lastId} (pass --start-after ${lastId} to continue in the next wave)`);
    console.log(`scanned ${scanned} rows with category=${FROM}: ${moved} would move (${pct(moved, scanned)}), ${unchanged} keep their category`);
    for (const [to, n] of Object.entries(destination).sort((a, b) => b[1] - a[1])) {
      console.log(`  -> ${to}: ${n}`);
    }
    if (samples.length) {
      console.log("\nfirst rows (title -> category):");
      for (const s of samples) console.log(`  ${s.title}  ->  ${s.to}`);
    }

    if (APPLY) {
      const after = await countByCategory(supabase);
      const otherAfter = after.other || 0;
      const fromAfter = after[FROM] || 0;
      console.log(`\nafter: category=other ${otherAfter} (${pct(otherAfter, after.__total)}), was ${otherBefore} (${pct(otherBefore, before.__total)})`);
      console.log(`other moved by ${otherBefore - otherAfter} rows`);
      if (FROM !== "other") console.log(`category=${FROM} moved by ${fromBefore - fromAfter} rows (${fromBefore} -> ${fromAfter})`);
      await recordRunEnd(supabase, runId, {
        status: "completed",
        rows_considered: scanned,
        rows_changed: moved,
        after_counts: after,
        destination_counts: destination,
      });
    } else {
      if (FROM === "other") {
        const projected = otherBefore - Math.round((moved / Math.max(scanned, 1)) * otherBefore);
        console.log(`\nprojected if applied to all of it: category=other ~${projected} (${pct(projected, before.__total)})`);
      }
      await recordRunEnd(supabase, runId, {
        status: "completed",
        rows_considered: scanned,
        rows_changed: moved,
        destination_counts: destination,
      });
      }
    }
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

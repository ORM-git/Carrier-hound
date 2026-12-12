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

dotenv.config({ path: ".env.local" });

// Read batch, and therefore the granularity of the grouped write. 500 gave about eighteen (category, role_category)
// groups per batch, so the round trips were still the cost: wave 2 moved 1,733 rows in 105 seconds. A larger batch
// collapses those groups into fewer, bigger updates - the classifier's own read rate is about 770 rows a second.
const BATCH = 4000;

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const limitArg = args.indexOf("--limit");
const LIMIT = limitArg >= 0 ? Number(args[limitArg + 1]) : Infinity;
const csvArg = args.indexOf("--csv");
const CSV = csvArg >= 0 ? args[csvArg + 1] : null;
const startArg = args.indexOf("--start-after");
// Resume from an explicit id, or from the cursor the previous run left beside its CSV. Without this, every wave
// re-scans the rows that did not match from the beginning of the bucket, which is most of them.
const cursorPath = CSV ? `${CSV}.cursor` : null;
const START_AFTER =
  startArg >= 0 ? args[startArg + 1]
  : cursorPath && fs.existsSync(cursorPath) ? fs.readFileSync(cursorPath, "utf8").trim() || null
  : null;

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

/**
 * A title as a CSV cell. Three things a raw title breaks: a quote ends the cell early, a newline ends the row, and a
 * leading = + - or @ is a formula when the file is opened in a spreadsheet. The file exists to be audited by a person,
 * so it is escaped for the reader rather than for a parser: quotes doubled, whitespace runs folded to one space, and a
 * leading apostrophe on the formula characters, which Sheets and Excel both treat as text.
 */
function csvTitle(title: string | null | undefined): string {
  const flat = String(title || "").replace(/\s+/g, " ").trim();
  const safe = /^[=+\-@]/.test(flat) ? `'${flat}` : flat;
  return safe.replace(/"/g, '""');
}

const pct = (n: number, d: number) => (d ? ((100 * n) / d).toFixed(2) : "0.00") + "%";

async function main() {
  const supabase = client();
  const before = await countByCategory(supabase);
  const otherBefore = before.other || 0;
  console.log(`active rows: ${before.__total}, category=other: ${otherBefore} (${pct(otherBefore, before.__total)})`);
  console.log(APPLY ? "MODE: apply" : "MODE: dry run (nothing is written; pass --apply to write)");
  if (START_AFTER) console.log(`resuming after ${START_AFTER}`);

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

  for (;;) {
    if (scanned >= LIMIT) break;
    let q = supabase
      .from("jobs")
      .select("id, title, category, skills")
      .eq("is_active", true)
      .eq("category", "other")
      .order("id", { ascending: true })
      .limit(BATCH);
    if (lastId) q = q.gt("id", lastId);

    const { data: rows, error } = await q;
    if (error) {
      console.error("Read failed:", error.message);
      process.exit(1);
    }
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
      if (next === "other" || next === row.category) {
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
      if (APPLY) lines.push(`${row.id},other,${next},${next},"${csvTitle(row.title)}"`);
    }

    if (APPLY && cursorPath && lastId) fs.writeFileSync(cursorPath, lastId);

    if (APPLY && lines.length) {
      fs.appendFileSync(CSV!, lines.join("\n") + "\n");
      for (const g of groups.values()) {
        const patch: Record<string, unknown> = { category: g.category };
        if (g.roleCategory) patch.role_category = g.roleCategory;
        const { error: upErr } = await supabase.from("jobs").update(patch).in("id", g.ids).eq("category", "other");
        if (upErr) {
          console.error(`Update failed for ${g.category} (${g.ids.length} rows):`, upErr.message);
          process.exit(1);
        }
      }
    }
  }

  console.log(`\nlast id processed: ${lastId} (pass --start-after ${lastId} to continue in the next wave)`);
  console.log(`scanned ${scanned} rows with category=other: ${moved} would move (${pct(moved, scanned)}), ${unchanged} stay other`);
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
    console.log(`\nafter: category=other ${otherAfter} (${pct(otherAfter, after.__total)}), was ${otherBefore} (${pct(otherBefore, before.__total)})`);
    console.log(`other moved by ${otherBefore - otherAfter} rows`);
  } else {
    const projected = otherBefore - Math.round((moved / Math.max(scanned, 1)) * otherBefore);
    console.log(`\nprojected if applied to all of it: category=other ~${projected} (${pct(projected, before.__total)})`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

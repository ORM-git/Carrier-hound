/**
 * scripts/reclassify-from-export.ts
 *
 * Re-derive public.jobs.category for rows that a SQL lane exported, with no database connection at all.
 *
 * Why this exists: the backfill needs `detectCategory`, and the rules live in TypeScript. The database is not always
 * reachable from the machine that has the rules (no service-role key), and re-expressing the classifier as SQL would
 * create the second copy of the rules that every category fix so far has been undoing. So this runs the real function
 * over exported rows and writes the CSV the SQL lane applies. One copy of the rules, no credential.
 *
 * Input: JSON array (or JSONL) of { id, title, tags?, category }. `category` is the stored value; `tags` is optional
 * but the classifier reads it, so export it when the column exists.
 *
 * Output: CSV of id, old_category, new_category, category_source, title - appended before anything is written, so the
 * moves can be audited and reversed from the record.
 *
 * The `category_source` column is not decoration. This script cannot write the database, so the CSV is applied by hand
 * in SQL, and a hand-applied `update` that sets `category` alone leaves a row that carries a value nobody can
 * attribute - the exact state 119,756 rows were in on 28 Dec. The column carries the stamp the update must write
 * (`rules:reclass`), so the provenance travels with the move instead of being remembered by whoever runs it.
 *
 * Safe by construction:
 *  - a row is emitted only when the classifier disagrees with the stored category;
 *  - `--only-named` drops the rows whose new answer is `other`, because "not devops" and "we do not know what this
 *    is" are two different decisions and only the first was authorised;
 *  - nothing is written to a database by this script, at all.
 *
 * Usage:
 *   npx tsx scripts/reclassify-from-export.ts --in /tmp/export.json
 *   npx tsx scripts/reclassify-from-export.ts --in /tmp/export.json --from devops --only-named --csv /tmp/devops-979.csv
 *   npx tsx scripts/reclassify-from-export.ts --in /tmp/export.json --from product --to program-management --csv /tmp/pm.csv
 */

import * as fs from "fs";
import { detectCategory } from "./utils/sanitizer";

/**
 * The provenance a hand-applied reclass writes. Distinct from `rules` on purpose: an ingest classification and a
 * batch re-derived from an export are different claims about the same column, and only one of them came from a run
 * that saw the posting.
 */
export const RECLASS_CATEGORY_SOURCE = "rules:reclass";
import { planMoves, type ReclassRow } from "@/lib/jobs/categoryReclass";

const args = process.argv.slice(2);
const arg = (name: string): string | null => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : null;
};

const IN = arg("--in");
const CSV = arg("--csv");
const FROM = arg("--from");
const TO = arg("--to");
const ONLY_NAMED = args.includes("--only-named");

if (!IN) {
  console.error("--in <export.json> is required. Nothing was read and nothing was written.");
  process.exit(2);
}

const raw = fs.readFileSync(IN, "utf8").trim();
const rows: ReclassRow[] = raw.startsWith("[")
  ? (JSON.parse(raw) as ReclassRow[])
  : raw.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l) as ReclassRow);

const plan = planMoves(rows, { from: FROM, to: TO, onlyNamed: ONLY_NAMED, classify: detectCategory });
const { moves, pairs, unchanged: skippedSame, noTitle: skippedNoTitle, held: skippedHeld, intoOther, intoNamed } = plan;
const total = moves.length;

console.log(`read ${rows.length} rows${FROM ? ` (stored category = ${FROM})` : ""}`);
console.log(`would move ${total}: ${intoNamed} into a named category, ${intoOther} into 'other'`);
if (skippedHeld) console.log(`held back ${skippedHeld} rows whose new answer is not a named category (--only-named)`);
console.log(`unchanged ${skippedSame}, skipped for no title ${skippedNoTitle}`);
console.log("");
console.log("per-rule split:");
for (const [k, n] of [...pairs.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${k}: ${n}`);
}

if (CSV) {
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const lines = [
    "id,old_category,new_category,category_source,title",
    ...moves.map((m) => [m.id, m.from, m.to, RECLASS_CATEGORY_SOURCE, esc(m.title)].join(",")),
  ];
  fs.writeFileSync(CSV, lines.join("\n") + "\n");
  console.log("");
  console.log(`wrote ${moves.length} rows to ${CSV}`);
} else {
  console.log("");
  console.log("dry run: no CSV written. Pass --csv <path> to write the moves.");
}

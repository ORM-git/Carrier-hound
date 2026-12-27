/**
 * Offline static test for the Zero-downtime Migrations row
 * (Reliability): enforce the expand/contract discipline in
 * docs/zero-downtime-migrations.md against the REAL migration DDL.
 * After stripping comments, no migration may execute data-destroying
 * DDL (DROP TABLE / DROP COLUMN / TRUNCATE / RENAME COLUMN /
 * SET DATA TYPE / RENAME TO). Rollback sections quote such statements
 * in comments and stay allowed; contract steps, if ever needed, require
 * a deliberate change to this suite.
 * Run: npx tsx scripts/test-migration-discipline.ts
 */
import * as fs from "fs";
import * as path from "path";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

const DIR = "supabase/migrations";
const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
check("migrations directory is non-empty", files.length >= 56);

// A letter in the prefix states an order: 20261227a is "the first of that day". Two files claiming the same letter
// make that claim false, and it is the only order the filenames state. This is not hypothetical - 20261227a was
// carried by three files at once on 27 Dec, and no suite failed, which is why the check is here.
//
// Date-only prefixes are deliberately not checked: several same-day batches share a date (20261008 has four) and
// sort by name, which is a total order with nothing to contradict. Only a letter can be wrong.
//
// The four groups below were applied before this check existed, and every file in them already has a record row keyed
// by its full name: renaming one would orphan that record, so they stay and this list is the record of them. The list
// is exact on purpose - adding a fifth name is a decision, not a fix. The answer to a new collision is to rename the
// file that has not been applied yet, which is why nothing on this list should ever grow.
const GRANDFATHERED_PREFIX_COLLISIONS: Record<string, string[]> = {
  "20261105b": ["20261105b_email_suppressions.sql", "20261105b_web_vitals.sql"],
  "20261116d": ["20261116d_repair_642_identity_and_similarity_safety.sql", "20261116d_resumes_block_direct_writes.sql"],
  "20261121a": ["20261121a_canonical_job_dedupe_hash.sql", "20261121a_error_events.sql"],
  "20261212a": ["20261212a_jobs_category_counts.sql", "20261212a_pricing_offer_reissue.sql"],
};
const letteredGroups = new Map<string, string[]>();
for (const file of files) {
  const m = /^(\d{8})([a-z])_/.exec(file);
  if (!m) continue;
  const prefix = m[1] + m[2];
  letteredGroups.set(prefix, [...(letteredGroups.get(prefix) ?? []), file]);
}
const prefixCollisions = [...letteredGroups.entries()]
  .filter(([, group]) => group.length > 1)
  .filter(([prefix, group]) => {
    const known = GRANDFATHERED_PREFIX_COLLISIONS[prefix];
    return !(known && known.length === group.length && known.every((f) => group.includes(f)));
  });
for (const [prefix, group] of prefixCollisions) {
  console.log(`DUPLICATE PREFIX ${prefix}: ${group.join(", ")}`);
}
check("no two migrations claim the same lettered prefix", prefixCollisions.length === 0);

function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
}

function stripStringLiterals(sql: string): string {
  // Strip single-quoted string literals so privilege names (e.g. 'TRUNCATE') inside
  // string literals are not flagged as executable statements.
  return sql.replace(/'(?:''|[^'])*'/g, "''");
}

const FORBIDDEN: Array<{ label: string; re: RegExp }> = [
  { label: "DROP TABLE", re: /\bDROP\s+TABLE\b/i },
  { label: "DROP COLUMN", re: /\bDROP\s+COLUMN\b/i },
  { label: "TRUNCATE", re: /\bTRUNCATE\b/i },
  { label: "RENAME COLUMN", re: /\bRENAME\s+COLUMN\b/i },
  { label: "RENAME TO (table)", re: /\bALTER\s+TABLE\b[^;]*\bRENAME\s+TO\b/i },
  { label: "SET DATA TYPE", re: /\bSET\s+DATA\s+TYPE\b/i },
];

const violations: string[] = [];
for (const file of files) {
  const stripped = stripStringLiterals(stripComments(fs.readFileSync(path.join(DIR, file), "utf8")));
  for (const { label, re } of FORBIDDEN) {
    if (re.test(stripped)) violations.push(`${file}: executable ${label}`);
  }
}
if (violations.length > 0) {
  for (const v of violations) console.log(`VIOLATION ${v}`);
}
check("no migration executes data-destroying DDL (expand/contract)", violations.length === 0);

const docPath = "docs/zero-downtime-migrations.md";
check("discipline doc exists", fs.existsSync(docPath));
if (fs.existsSync(docPath)) {
  const doc = fs.readFileSync(docPath, "utf8");
  check("doc covers expand and contract", /## Expand/.test(doc) && /## Contract/.test(doc));
  check("doc covers NOT VALID constraint phasing", /NOT VALID/.test(doc) && /VALIDATE CONSTRAINT/.test(doc));
  check("doc covers CONCURRENTLY index builds", /CONCURRENTLY/.test(doc));
  check("doc covers apply-and-record flow", /record-migration\.cjs/.test(doc));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

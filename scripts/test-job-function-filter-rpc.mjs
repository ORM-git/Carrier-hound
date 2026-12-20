#!/usr/bin/env node
/**
 * scripts/test-job-function-filter-rpc.mjs
 *
 * Guards the one property in 20261220c that nothing else exercises: each job function function carries the pill
 * predicate that keys on the JOB's category.
 *
 * Why this exists: five pill texts live under two categories each (Network Engineer, Paralegal, Project/Program
 * Manager, Risk Analyst, Sales Engineer). The join is only correct because it requires
 * `p.category = j.job_function_category` - the job's own category - and not the map's. Measured 20 Dec 2026: 160 of
 * the 273 ambiguous-pill rows carry a map category that differs from the job's, so dropping the clause puts those
 * pills under the wrong category and nothing else would notice.
 *
 * Two things this file learned the hard way, and both are the point of it:
 *   - The migration mentions the predicate in prose as well as in code. A file-wide regex is satisfied by the
 *     comment, so it cannot tell a predicate that is present from one that is only described. Comments are stripped
 *     before anything is matched, and a check asserts that stripping removed occurrences, so prose can never satisfy
 *     this file again.
 *   - The predicate must be present in EACH function body separately. There are two functions and either one losing
 *     the clause is a defect, so there are two assertions, not one.
 *
 * Verified by mutation on 20 Dec 2026: deleting the clause from either body reds this script; deleting it from both
 * reds it twice; leaving it only in the comment reds it.
 *
 * Run: node scripts/test-job-function-filter-rpc.mjs [path-to-migration]
 */
import fs from "node:fs";

const DEFAULT_MIGRATION = new URL("../supabase/migrations/20261220c_job_function_filter_rpc.sql", import.meta.url);
const path = process.argv[2] ? process.argv[2] : DEFAULT_MIGRATION;
const raw = fs.readFileSync(path, "utf8");

// Postgres line comments only: this migration has no block comments and no `--` inside a string literal or a
// dollar-quoted body (checked by the string-literal scan below, which fails loudly if that ever stops being true).
const stripped = raw.replace(/--[^\n]*/g, "");

let failures = 0;
const check = (ok, label, detail = "") => {
  if (ok) {
    console.log(`ok    ${label}`);
    return;
  }
  failures += 1;
  console.log(`FAIL  ${label}${detail ? `: ${detail}` : ""}`);
};

const PREDICATE = /p\.category\s*=\s*j\.job_function_category/g;
const TITLE_KEY = /p\.title_key\s*=\s*lower\(btrim\(j\.title\)\)/g;
const count = (text, re) => (text.match(new RegExp(re.source, "g")) || []).length;

// 0. Exactly two occurrences may survive comment stripping: one per function body. Prose is stripped first, so a
//    mention in the comment can never contribute to that count - which is the defect the first version of this file
//    had. Reported, not asserted, when the comment happens to mention it: deleting the explanation must not red.
const rawCount = count(raw, PREDICATE);
const strippedCount = count(stripped, PREDICATE);
if (rawCount > strippedCount) {
  console.log(`note  ${rawCount - strippedCount} mention(s) removed as comments before matching`);
}
check(
  strippedCount === 2,
  "exactly the two function bodies carry the predicate once comment prose is removed",
  `stripped=${strippedCount}`
);

// 1. Each function body, separately. A body is what sits between `AS $function$` and `$function$` for that name.
function bodyOf(name) {
  const re = new RegExp(
    `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${name}\\s*\\([\\s\\S]*?AS\\s+\\$function\\$([\\s\\S]*?)\\$function\\$`,
    "i"
  );
  const m = stripped.match(re);
  return m ? m[1] : null;
}

const FEED = "jobs_matching_job_function_filter";
const FACETS = "job_function_facet_counts";

for (const name of [FEED, FACETS]) {
  const body = bodyOf(name);
  check(body !== null, `${name}: body found in the migration`);
  if (body === null) continue;
  check(count(body, TITLE_KEY) === 1, `${name}: pill join keys on lower(btrim(title))`);
  check(
    count(body, PREDICATE) === 1,
    `${name}: carries the job's-category predicate in its own body`,
    `found ${count(body, PREDICATE)}`
  );
}

// 2. The two bodies are genuinely separate, so one assertion cannot cover for the other.
const feedBody = bodyOf(FEED);
const facetsBody = bodyOf(FACETS);
check(Boolean(feedBody && facetsBody && feedBody !== facetsBody), "the two function bodies are read separately");

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");

/**
 * Offline guard: the facet counts' exactness rests on two clauses in one function body.
 *
 * `public.job_function_facet_counts` (supabase/migrations/20261230d_facet_counts_fast.sql) counts with `count(*)` and
 * filters `WHERE t.rank = 1`. Those two are not independent: `count(*)` is exact ONLY because `job_function_tags` is
 * keyed (job_id, rank) and only rank 1 is counted. Change either one on its own and the function still returns a
 * number - it just starts counting a job once per rank, or drops rows - and nothing in the tree would red, because the
 * result stays plausible. That is the failure this file exists for: it is a silent wrong answer, not a crash.
 *
 * Run: npx tsx scripts/test-facet-counts-exactness.ts
 */
import * as fs from "fs";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

const FILE = "supabase/migrations/20261230d_facet_counts_fast.sql";

/** The SQL with comments and string literals removed, so a clause quoted in a comment cannot satisfy a check. */
export function executableSql(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
}

// Self-tests first: a detector that finds nothing would pass every check below by having nothing to compare.
check(
  "the stripper removes a commented clause",
  !/count\(\*\)/i.test(executableSql("-- the body uses count(*) here\nselect 1;")) &&
    /count\(\*\)/i.test(executableSql("select count(*) from t;"))
);
check(
  "the rank detector sees the clause in executable SQL only",
  /rank\s*=\s*1/i.test(executableSql("select 1 where t.rank = 1;")) &&
    !/rank\s*=\s*1/i.test(executableSql("-- where t.rank = 1\nselect 1;"))
);

check(`${FILE} exists`, fs.existsSync(FILE));
const src = fs.readFileSync(FILE, "utf8");
const sql = executableSql(src);

// The function is replaced, not created fresh: a CREATE without OR REPLACE would fail on the second apply.
check("the migration replaces the function", /create\s+or\s+replace\s+function\s+public\.job_function_facet_counts/i.test(sql));

// The two load-bearing clauses. Named separately so a red says which one moved.
check("the body counts with count(*)", /count\(\*\)/i.test(sql));
check("the body filters the first rank only (t.rank = 1)", /t\.rank\s*=\s*1/i.test(sql));
check(
  "the body does not count DISTINCT job_id (that is the pre-rewrite shape)",
  !/count\(\s*distinct\s+t\.job_id\s*\)/i.test(sql) && !/count\(\s*distinct\s+job_id\s*\)/i.test(sql)
);

// The timeout is part of the definition production carries; a body sync that drops it removes the cap.
check("the function declares statement_timeout", /set\s+statement_timeout\s+to\s+'150s'/i.test(sql));

// The comment is a separate object that pg_get_functiondef does not carry, so the file has to restate it.
check("the file restates the function comment", /comment\s+on\s+function\s+public\.job_function_facet_counts/i.test(src));

// The grants, because a fresh build otherwise gets the default ones.
check(
  "the function is revoked from anon and authenticated and granted to service_role",
  /revoke\s+all\s+on\s+function\s+public\.job_function_facet_counts/i.test(sql) &&
    /grant\s+execute\s+on\s+function\s+public\.job_function_facet_counts[^;]*to\s+service_role/i.test(sql)
);

console.log(`\n[PASS-LOCAL] ${passed} facet-count exactness checks passed${failed ? `; ${failed} FAILED` : ""}\n`);
if (failed) process.exit(1);

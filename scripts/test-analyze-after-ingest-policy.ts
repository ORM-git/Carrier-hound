/**
 * Offline static test for ANALYZE after bulk load (Database row "ANALYZE
 * after bulk load"): migration 20261106q creates analyze_after_ingest
 * (SECURITY DEFINER, pinned search_path, service-role only, fail-open)
 * covering the three tables ingestion rewrites, and scripts/ingest.ts
 * calls it once after a live run (skipped on --dry; the call is fail-open and
 * skipped with a warning when the function is absent - it is applied, and the
 * migration header carries the evidence).
 * Run: npx tsx scripts/test-analyze-after-ingest-policy.ts
 */
import * as fs from "fs";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

const migrationPath = "supabase/migrations/20261106q_analyze_after_ingest.sql";
check("migration file exists", fs.existsSync(migrationPath));
const sql = fs.readFileSync(migrationPath, "utf8");

check(
  "migration marked APPLIED, and the mark carries its evidence: the function has been called 23 times " +
    "(pg_stat_statements, 24 Dec 00:40:38Z onward) and scripts/ingest.ts skips the call with a warning when the " +
    "function is absent, so a missing function would show no calls at all rather than 23",
  sql.includes("STATUS: APPLIED") &&
    sql.includes("record-migration.cjs 20261106q_analyze_after_ingest") &&
    /23 calls/.test(sql) &&
    /pg_stat_statements/i.test(sql)
);
check(
  "function is SECURITY DEFINER with pinned search_path (house rule 20261106p)",
  /CREATE OR REPLACE FUNCTION public\.analyze_after_ingest\(\)[\s\S]*SECURITY DEFINER\s*SET search_path = public/i.test(sql)
);
check(
  "analyzes the three tables ingestion rewrites",
  /ANALYZE public\.jobs;/.test(sql) &&
    /ANALYZE public\.job_descriptions;/.test(sql) &&
    /ANALYZE public\.companies;/.test(sql)
);
check(
  "fail-open (WARNING, not abort)",
  /EXCEPTION WHEN OTHERS THEN\s*RAISE WARNING 'analyze_after_ingest failed/i.test(sql)
);
check(
  "execute revoked from clients, granted to service_role only",
  /REVOKE ALL ON FUNCTION public\.analyze_after_ingest\(\) FROM PUBLIC, anon, authenticated;/i.test(sql) &&
    /GRANT EXECUTE ON FUNCTION public\.analyze_after_ingest\(\) TO service_role;/i.test(sql)
);
check("rollback documented", /ROLLBACK[\s\S]*DROP FUNCTION IF EXISTS public\.analyze_after_ingest/i.test(sql));

const ingest = fs.readFileSync("scripts/ingest.ts", "utf8");
const gate = fs.readFileSync("scripts/lib/analyze-gate.ts", "utf8");
check(
  "the policy calls the split functions and keeps the legacy call as the fallback",
  gate.includes("'analyze_jobs_stats'") &&
    gate.includes("'analyze_secondary_stats'") &&
    gate.includes("'analyze_after_ingest'")
);
check(
  "call is guarded to live runs (not --dry)",
  /if \(supabase && !isDryRun && shouldAnalyze\) \{\s*try \{\s*const analyzeOutcome = await refreshPlannerStats\(/.test(ingest)
);
check(
  "ingest skips ANALYZE cleanly until the functions are applied",
  /not applied yet \(migration 20261106q/.test(gate)
);
check(
  "ingest ANALYZE failure is non-fatal",
  /Post-ingest ANALYZE RPC error \(non-fatal\)/.test(gate) && /Post-ingest ANALYZE failed \(non-fatal\)/.test(ingest)
);

const runner = fs.readFileSync("scripts/suite-runner.ts", "utf8");
check(
  "suite runner registers the policy test",
  runner.includes("scripts/test-analyze-after-ingest-policy.ts")
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

/**
 * Offline static test for REINDEX maintenance (Database row "REINDEX
 * maintenance"): migration 20261106m creates reindex_bloated_indexes
 * (dry-run-first, per-index failure isolation, fail-open, service-role
 * only), the weekly retention cron calls it and skips cleanly until
 * applied, and db-health.sql documents the review surface.
 * Run: npx tsx scripts/test-reindex-maintenance-policy.ts
 */
import * as fs from "fs";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

const migrationPath = "supabase/migrations/20261106m_reindex_maintenance.sql";
check("migration file exists", fs.existsSync(migrationPath));
const sql = fs.readFileSync(migrationPath, "utf8");

// 2026-12-28: production has public.reindex_bloated_indexes (SQL lane read). The header said NOT
// APPLIED; it says APPLIED now. This asserts the header and its evidence line, not the stale claim.
check(
  "migration: header says APPLIED with its production evidence",
  /Status:\s+APPLIED/.test(sql) && /production evidence/.test(sql)
);
check(
  "function is dry-run-first (dry_run DEFAULT TRUE)",
  /reindex_bloated_indexes\(\s*min_size_mb INTEGER DEFAULT 50,\s*dry_run BOOLEAN DEFAULT TRUE/i.test(sql)
);
check(
  "size threshold compares bytes against min_size_mb",
  /pg_relation_size\(i\.oid\) >= min_size_mb \* 1024 \* 1024/.test(sql)
);
check(
  "scoped to public schema user tables and matviews only",
  sql.includes("n.nspname = 'public'") && /t\.relkind IN \('r', 'm'\)/.test(sql)
);
check(
  "executes plain REINDEX per index via format()",
  /EXECUTE format\('REINDEX INDEX %I\.%I'/.test(sql)
);
check(
  "documents why REINDEX CONCURRENTLY is not used",
  /CONCURRENTLY\) cannot run/i.test(sql)
);
check(
  "per-index failure isolated (nested exception, action failed)",
  /BEGIN\s*EXECUTE format\('REINDEX INDEX/.test(sql) &&
    /action := 'failed'/.test(sql)
);
check(
  "fail-open outer handler (WARNING, not abort)",
  /EXCEPTION WHEN OTHERS THEN\s*RAISE WARNING 'reindex_bloated_indexes failed/i.test(sql)
);
check(
  "execute revoked from PUBLIC/anon/authenticated, granted to service_role only",
  /REVOKE ALL ON FUNCTION public\.reindex_bloated_indexes\(INTEGER, BOOLEAN\) FROM PUBLIC, anon, authenticated/i.test(sql) &&
    /GRANT EXECUTE ON FUNCTION public\.reindex_bloated_indexes\(INTEGER, BOOLEAN\) TO service_role/i.test(sql) &&
    !/GRANT .*ON FUNCTION public\.reindex_bloated_indexes.* TO (anon|authenticated)/i.test(sql)
);
check("chosen-default threshold labeled", /chosen default/i.test(sql));
check("rollback documented", /ROLLBACK[\s\S]*DROP FUNCTION IF EXISTS public\.reindex_bloated_indexes/i.test(sql));

const cron = fs.readFileSync("scripts/retention-cron.ts", "utf8");
check(
  "retention cron no longer calls reindex_bloated_indexes",
  !cron.includes('"reindex_bloated_indexes"')
);
check(
  "retention cron says where index maintenance moved",
  /scripts\/reindex-concurrently\.ts/.test(cron) && /REINDEX CONCURRENTLY/.test(cron)
);

// The rebuild moved out of the function because REINDEX CONCURRENTLY cannot run inside one, and because the plain
// REINDEX it issued took ACCESS EXCLUSIVE on the table and was cancelled by the role's statement timeout every week.
const reindex = fs.readFileSync("scripts/reindex-concurrently.ts", "utf8");
check(
  "the concurrent runner asks the function for candidates only (dry_run)",
  reindex.includes('"reindex_bloated_indexes"') && /dry_run:\s*true/.test(reindex)
);
check(
  "the concurrent runner issues one REINDEX INDEX CONCURRENTLY per psql call",
  /reindexStatement\(candidate\)/.test(reindex) &&
    /spawnSync\("psql", \[dbUrl, "-v", "ON_ERROR_STOP=1", "-c", statement\]/.test(reindex)
);
check(
  "the concurrent runner sets its own per-statement timeout, not the role's",
  /PGOPTIONS: `-c statement_timeout=\$\{REINDEX_STATEMENT_TIMEOUT\}`/.test(reindex) &&
    /const REINDEX_STATEMENT_TIMEOUT = "300s"/.test(reindex)
);
check(
  "the concurrent runner is fail-closed: a failed rebuild exits non-zero",
  // The exit has to be tied to the branch, not present somewhere in the file (reviewer, 28 Dec 2026). There are four
  // `process.exit(1)` calls in the runner; this assertion used to pass on any of them, so deleting the one that makes a
  // failed rebuild non-zero left it green - a guard on the text of the fix rather than on the behaviour. Reading the
  // FAILED branch and its exit as one unit reds when that exit goes, and the next best thing to running the failure
  // path is asserting the pair that runs it.
  /Index maintenance FAILED[\s\S]{0,400}?process\.exit\(1\)/.test(reindex)
);
check(
  "the concurrent runner logs reindex_maintenance to cron_run_logs and the rebuilt index to index_maintenance_log",
  reindex.includes('job_type: "reindex_maintenance"') &&
    reindex.includes('from("index_maintenance_log")') &&
    /last_reindexed_at/.test(reindex)
);
check(
  "the workflow runs the concurrent rebuild as its own step, with the DSN in the environment",
  /Rebuild one index concurrently[\s\S]*scripts\/reindex-concurrently\.ts/.test(
    fs.readFileSync(".github/workflows/retention-cron.yml", "utf8")
  ) && /SUPABASE_DB_URL: \$\{\{ secrets\.SUPABASE_DB_URL \}\}/.test(
    fs.readFileSync(".github/workflows/retention-cron.yml", "utf8")
  )
);

const health = fs.readFileSync("scripts/db-health.sql", "utf8");
check(
  "db-health has index maintenance review section",
  /14\. Index maintenance/.test(health) && health.includes("pg_stat_user_indexes")
);

const runner = fs.readFileSync("scripts/suite-runner.ts", "utf8");
check(
  "suite runner registers the policy test",
  runner.includes("scripts/test-reindex-maintenance-policy.ts")
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

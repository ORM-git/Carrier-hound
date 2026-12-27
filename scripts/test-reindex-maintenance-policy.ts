/**
 * Offline static test for REINDEX maintenance (Database row "REINDEX
 * maintenance"): migration 20261106m creates reindex_bloated_indexes
 * (dry-run-first, per-index failure isolation, fail-open, service-role
 * only), the weekly retention cron calls it and skips cleanly until
 * applied, and db-health.sql documents the review surface.
 * Run: npx tsx scripts/test-reindex-maintenance-policy.ts
 */
import * as fs from "fs";
import { summarizeReindexCandidates } from "../src/lib/maintenance/reindex";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

const migrationPath = "supabase/migrations/20261106m_reindex_maintenance.sql";
check("migration file exists", fs.existsSync(migrationPath));
const sql = fs.readFileSync(migrationPath, "utf8");

check(
  "header states the file is applied but not with this body, and that a hand re-apply is required",
  sql.includes("STATUS: APPLIED IN PRODUCTION, BUT NOT WITH THIS BODY") &&
    sql.includes("re-applied by hand") &&
    !sql.includes("STATUS: NOT APPLIED")
);
check(
  "function is a candidate selector that keeps the signature and ignores dry_run",
  /reindex_bloated_indexes\(\s*min_size_mb integer default 50,\s*dry_run boolean default true\s*\)/i.test(sql) &&
    /dry_run is accepted and has no effect/i.test(sql)
);
check(
  "size threshold compares bytes against min_size_mb, widened to bigint",
  /pg_relation_size\(i\.oid\) >= min_size_mb::bigint \* 1024 \* 1024/.test(sql)
);
check(
  "scoped to public schema user tables and matviews only",
  sql.includes("n.nspname = 'public'") && /t\.relkind in \('r', 'm'\)/i.test(sql)
);
check(
  "selects only: no EXECUTE, no loop, no plpgsql",
  !/execute\s+format\(/i.test(sql) && !/language plpgsql/i.test(sql) && !/return next/i.test(sql)
);
check(
  "documents why a concurrent rebuild is not run from here",
  /cannot run inside a transaction/i.test(sql) && /PostgREST/.test(sql)
);
check(
  "no per-index failure path left behind (nothing executes, so nothing can fail mid-loop)",
  !/action := 'failed'/i.test(sql) && !/action := 'reindexed'/i.test(sql)
);
check(
  "no swallow-all handler: a selector that errors should say so",
  !/exception when others/i.test(sql)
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
  "retention cron calls reindex_bloated_indexes",
  cron.includes('"reindex_bloated_indexes"')
);
check(
  "retention cron skips reindex when migration missing",
  /not applied yet \(migration 20261106m/.test(cron)
);
check(
  "retention cron reindex is fail-open (non-fatal)",
  /Index maintenance RPC error \(non-fatal\)/.test(cron)
);
check(
  "retention cron logs reindex_maintenance to cron_run_logs",
  cron.includes('job_type: "reindex_maintenance"')
);

check(
  "the cron reports candidates and rebuilds nothing",
  cron.includes("const summary = summarizeReindexCandidates(rrows)") &&
    cron.includes("report only - nothing rebuilt") &&
    /job_type: "reindex_maintenance",\s*status: summary.status/.test(cron) &&
    true
);
check(
  "the documented manual step carries the invalid-index check and the reason dropping it is safe",
  /indisvalid/i.test(sql) && /drop index concurrently/i.test(sql) && /never chosen by the planner/i.test(sql)
);
check(
  "who executes is stated: not the cron, not the maintainer's SQL access",
  /owner decision/i.test(sql) && /database connection string in CI/i.test(sql)
);

// A run with no bloated index is quiet: zero candidates, no largest, success, no error message. This is the cell for
// the shape change - the old function returned nothing at all when nothing was bloated, and the new one has to report
// zero without a warning or a failure.
const empty = summarizeReindexCandidates([]);
check(
  "no candidates reports zero, no largest, and success",
  empty.candidates === 0 && empty.largest === null && empty.status === "success" && empty.errorMessage === null
);
const one = summarizeReindexCandidates([
  { schema_name: "public", table_name: "jobs", index_name: "jobs_small_idx", size_bytes: 100, size_pretty: "100 kB" },
  { schema_name: "public", table_name: "jobs", index_name: "jobs_feed_covering_idx", size_bytes: 281_000_000, size_pretty: "268 MB" },
]);
check(
  "the largest candidate is named, whatever order the rows arrive in",
  one.candidates === 2 && one.largest === "public.jobs_feed_covering_idx (268 MB)"
);

const health = fs.readFileSync("scripts/db-health.sql", "utf8");
check(
  "db-health has index maintenance review section",
  /14\. Index maintenance/.test(health) && health.includes("pg_stat_user_indexes")
);

// The migration, run for real: a static test cannot tell a valid function from a plausible one. Two indexes in a
// scratch schema, a threshold above the int4 boundary, and the quiet case. The boundary matters: min_size_mb * 1024 *
// 1024 overflows int4 above 2047, which used to raise "integer out of range" instead of returning a list.
async function liveChecks() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create role service_role;");
    await db.exec(sql);
    await db.exec("create table if not exists t (id int primary key); create index if not exists t_id_idx on t (id);");
    const atZero = await db.query("select * from public.reindex_bloated_indexes(0)");
    check("live: a scratch index is a candidate at 0 MB", atZero.rows.length >= 1);
    check(
      "live: the candidate columns are the selector's, with no action column",
      atZero.fields.map((f) => f.name).join(",") === "schema_name,table_name,index_name,size_bytes,size_pretty"
    );
    const quiet = await db.query("select * from public.reindex_bloated_indexes(250)");
    check("live: nothing bloated reports zero rows and no error", quiet.rows.length === 0);
    let overflowed = false;
    let at4096 = 0;
    try {
      at4096 = (await db.query("select * from public.reindex_bloated_indexes(4096)")).rows.length;
    } catch {
      overflowed = true;
    }
    check("live: a threshold above the int4 boundary returns a list, not an overflow", !overflowed && at4096 === 0);
    const twoArg = await db.query("select * from public.reindex_bloated_indexes(0, false)");
    check("live: dry_run is accepted and changes nothing", twoArg.rows.length === atZero.rows.length);
  } finally {
    await db.close();
  }
}

const runner = fs.readFileSync("scripts/suite-runner.ts", "utf8");
check(
  "suite runner registers the policy test",
  runner.includes("scripts/test-reindex-maintenance-policy.ts")
);

liveChecks()
  .then(() => {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

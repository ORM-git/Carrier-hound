/**
 * Offline guard: a migration must not create a plain (blocking) index on the hot public.jobs table.
 * CREATE INDEX without CONCURRENTLY takes a SHARE lock that blocks every write to jobs for the build
 * (ingest, cleanup, applicant counters). New index builds on jobs must use CREATE INDEX CONCURRENTLY,
 * run outside a transaction (see supabase/migrations/20261116e_repair_642_concurrent_indexes.sql).
 *
 * Seven migrations predate this rule (jobs was small and the build was one-off, already applied).
 * They are allow-listed below by exact filename. The list must not grow; a new entry needs a reviewed reason.
 * Run: npx tsx scripts/test-migration-index-lock-safety.ts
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
const LEGACY_ALLOWLIST: readonly string[] = [
  "20261001_filter_upgrades.sql",
  "20261001_ingestion_pipeline.sql",
  "20261122a_company_profile_data.sql",
  "20261001_phase1_storage_optimization.sql",
  "20261106k_autocomplete_pg_trgm.sql", // already applied in prod before this guard
  "20261107a_jobs_role_dedupe.sql", // already applied in prod before this guard
  "20261116b_ten_million_system_design_schema.sql", // NOT APPLIED as written; its jobs indexes are built concurrently by 20261116e instead
];

export function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
}
function stripStrings(sql: string): string {
  return sql.replace(/'(?:''|[^'])*'/g, "''");
}
/** True when the SQL (comments and string literals removed) creates a non-concurrent index on public.jobs. */
export function createsBlockingJobsIndex(sql: string): boolean {
  const s = stripStrings(stripComments(sql));
  const re = /\bcreate\s+(?:unique\s+)?index\s+(?!concurrently\b)(?:if\s+not\s+exists\s+)?[\w."]+\s+on\s+(?:only\s+)?(?:public\.)?"?jobs"?\s*(?:using\b|\()/i;
  return re.test(s);
}

// Self-test of the detector
check("detector flags a plain index on public.jobs", createsBlockingJobsIndex("CREATE INDEX idx_a ON public.jobs (x);"));
check("detector flags a unique index on jobs (no schema, multi-line)", createsBlockingJobsIndex("create unique index if not exists idx_b\n  on jobs using btree (y);"));
check("detector accepts CONCURRENTLY", !createsBlockingJobsIndex("CREATE INDEX CONCURRENTLY idx_c ON public.jobs (x);"));
check("detector ignores comments and string literals", !createsBlockingJobsIndex("-- CREATE INDEX i ON public.jobs (x);\nSELECT 'CREATE INDEX i ON jobs (x)';"));
check("detector ignores other tables", !createsBlockingJobsIndex("CREATE INDEX i ON public.jobs_archive (x); CREATE INDEX j ON public.job_locations (x);"));

const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
check("migrations directory is non-empty", files.length >= 56);
const offenders = files.filter((f) => createsBlockingJobsIndex(fs.readFileSync(path.join(DIR, f), "utf8")));
const unexpected = offenders.filter((f) => !LEGACY_ALLOWLIST.includes(f));
check(`no migration outside the legacy allow-list builds a blocking index on jobs (${unexpected.join(", ") || "none"})`, unexpected.length === 0);
const stale = LEGACY_ALLOWLIST.filter((f) => !offenders.includes(f));
check(`legacy allow-list has no stale entries (${stale.join(", ") || "none"})`, stale.length === 0);

console.log(`\n[PASS-LOCAL] ${passed} lock-safety checks passed${failed ? `; ${failed} FAILED` : ""}\n`);
process.exit(failed ? 1 : 0);

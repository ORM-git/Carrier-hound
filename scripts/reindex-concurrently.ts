/**
 * Weekly index maintenance: one REINDEX INDEX CONCURRENTLY per run, driven from here rather than from
 * public.reindex_bloated_indexes.
 *
 * Why it left the function: REINDEX CONCURRENTLY cannot run inside a function's transaction block, and the plain
 * REINDEX the function issued takes ACCESS EXCLUSIVE on the table for the whole rebuild - so the feed cannot be read
 * while it runs. At the 50MB default that was 24 indexes and 2.37GB in ONE statement, which the role's statement
 * timeout cancelled at about 15 seconds. cron_run_logs has three rows ever: 12 Dec success with dry_run true (no work
 * done), 14 Dec and 20 Dec cancelled. Nothing has been maintained.
 *
 * What this does, in order:
 *   1. asks public.reindex_bloated_indexes for the candidates with dry_run, so the function stays the one place that
 *      decides which indexes are above the threshold;
 *   2. reads public.index_maintenance_log for when each index was last rebuilt;
 *   3. plans one index: least recently rebuilt first, never two on the same table;
 *   4. issues that single statement on its own connection through psql, with a per-statement timeout;
 *   5. records the outcome in index_maintenance_log and cron_run_logs.
 *
 * It exits non-zero when the rebuild fails. The step used to be fail-open, so the workflow concluded SUCCESS while
 * cron_run_logs recorded failed; the conclusion should match the log.
 *
 * Usage:
 *   npx tsx scripts/reindex-concurrently.ts --dry     # plan and print, issue nothing
 *   npx tsx scripts/reindex-concurrently.ts           # rebuild the planned index
 *   --limit N        indexes per run (default 1)
 *   --min-size-mb N  threshold passed to the candidate function (default 50)
 *
 * Needs SUPABASE_DB_URL (the session pooler DSN) as well as the service key. Without it the script plans, prints the
 * statement and exits 0 with a notice: a plan in the log is worth having, and nothing can be rebuilt from here without
 * a connection.
 */

import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

import { spawnSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import {
  planReindex,
  reindexStatement,
  type ReindexCandidate,
  type ReindexHistoryRow,
} from "../src/lib/maintenance/reindexPlan";

const REINDEX_STATEMENT_TIMEOUT = "300s";

function flag(name: string, fallback: number): number {
  const args = process.argv.slice(2);
  const i = args.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const value = Number(args[i + 1]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

async function main() {
  const dry = process.argv.slice(2).includes("--dry");
  const limit = flag("limit", 1);
  const minSizeMb = flag("min-size-mb", 50);

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
    process.exit(1);
  }
  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const startedAt = new Date().toISOString();
  const startedMs = Date.now();

  const { data: candidates, error: candidateError } = await supabase.rpc("reindex_bloated_indexes", {
    min_size_mb: minSizeMb,
    dry_run: true,
  });
  if (candidateError) {
    console.error(`Candidate read failed: ${candidateError.message}`);
    await recordRun({ status: "failed", errorMessage: candidateError.message.slice(0, 500), startedAt, metadata: { min_size_mb: minSizeMb } });
    process.exit(1);
  }

  const { data: historyRows, error: historyError } = await supabase
    .from("index_maintenance_log")
    .select("index_name, last_reindexed_at");
  if (historyError) {
    // The migration may not be applied yet. The run is still useful without history: it plans the largest index, which
    // is the behaviour this replaces, and says so rather than silently pretending it has a history.
    console.warn(`History read failed (${historyError.message}); planning without it.`);
  }

  const planned = planReindex(
    ((candidates || []) as ReindexCandidate[]),
    ((historyRows || []) as ReindexHistoryRow[]),
    { limit }
  );

  console.log(`Index maintenance: candidates=${(candidates || []).length} planned=${planned.length} limit=${limit} min_size_mb=${minSizeMb} mode=${dry ? "dry" : "real"}`);
  for (const candidate of planned) {
    console.log(`- ${candidate.schema_name}.${candidate.index_name} on ${candidate.table_name} (${candidate.size_bytes} bytes): ${reindexStatement(candidate)}`);
  }

  if (planned.length === 0) {
    await recordRun({ status: "success", errorMessage: null, startedAt, metadata: { dry_run: dry, planned: [], min_size_mb: minSizeMb } });
    return;
  }

  const dbUrl = process.env.SUPABASE_DB_URL;
  if (!dbUrl) {
    console.log("::notice::SUPABASE_DB_URL is not set; planned only, nothing rebuilt (owner step).");
    await recordRun({ status: "success", errorMessage: null, startedAt, metadata: { dry_run: true, planned: planned.map((c) => c.index_name), min_size_mb: minSizeMb, skipped: "no_db_url" } });
    return;
  }
  if (dry) {
    await recordRun({ status: "success", errorMessage: null, startedAt, metadata: { dry_run: true, planned: planned.map((c) => c.index_name), min_size_mb: minSizeMb } });
    return;
  }

  for (const candidate of planned) {
    const statement = reindexStatement(candidate);
    const indexStart = Date.now();
    // One statement per psql call, on its own connection: CONCURRENTLY cannot run inside a transaction block, and two
    // statements in one -c would be sent as one.
    const result = spawnSync("psql", [dbUrl, "-v", "ON_ERROR_STOP=1", "-c", statement], {
      env: { ...process.env, PGOPTIONS: `-c statement_timeout=${REINDEX_STATEMENT_TIMEOUT}` },
      encoding: "utf8",
    });
    const durationMs = Date.now() - indexStart;

    if (result.error || result.status !== 0) {
      const message = (result.error?.message || result.stderr || `psql exited ${result.status}`).trim().slice(0, 500);
      console.error(`Index maintenance FAILED for ${candidate.index_name}: ${message}`);
      await recordRun({ status: "failed", errorMessage: message, startedAt, metadata: { dry_run: false, planned: planned.map((c) => c.index_name), failed_index: candidate.index_name, min_size_mb: minSizeMb } });
      process.exit(1);
    }

    console.log(`Rebuilt ${candidate.schema_name}.${candidate.index_name} in ${durationMs}ms`);
    const { error: logError } = await supabase.from("index_maintenance_log").insert({
      index_name: candidate.index_name,
      schema_name: candidate.schema_name,
      table_name: candidate.table_name,
      last_reindexed_at: new Date().toISOString(),
      last_size_bytes: candidate.size_bytes,
      last_duration_ms: durationMs,
    });
    if (logError) console.warn(`index_maintenance_log insert failed (non-fatal): ${logError.message}`);
  }

  await recordRun({
    status: "success",
    errorMessage: null,
    startedAt,
    metadata: { dry_run: false, planned: planned.map((c) => c.index_name), duration_ms: Date.now() - startedMs, min_size_mb: minSizeMb },
  });

  async function recordRun(input: {
    status: "success" | "failed";
    errorMessage: string | null;
    startedAt: string;
    metadata: Record<string, unknown>;
  }) {
    const { error } = await supabase.from("cron_run_logs").insert({
      job_type: "reindex_maintenance",
      status: input.status,
      error_message: input.errorMessage,
      started_at: input.startedAt,
      completed_at: new Date().toISOString(),
      metadata: input.metadata,
    });
    if (error) console.warn(`cron_run_logs insert failed (non-fatal): ${error.message}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

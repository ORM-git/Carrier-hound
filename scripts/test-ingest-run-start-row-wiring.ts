/**
 * The ingest_runs start row, and the one thing it must never do: read as a completed run.
 *
 * Why it exists: the record was written only when a run ended, so from the table alone "no run has recorded" and "no run
 * is happening" were the same evidence. On 13 Dec a run that was writing tens of thousands of rows was invisible in
 * ingest_runs for its whole hour, which is the same shape of trap as a wired board that has never been fetched. The row
 * is now written at the start with status "running" and finished_at null, and updated when the run ends.
 *
 * The failure to guard against is the opposite one: a running row that a reader counts as a shard that reported (a
 * completed cycle) or as a shard that failed. Both would be worse than the invisibility it fixes. This asserts where
 * each reader keys, on the real files.
 *
 * Offline only: no database, no network.
 * Run: npx tsx scripts/test-ingest-run-start-row-wiring.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isInFlightRun, evaluateSourceHealth } from "../src/lib/observability/sourceHealth";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(here, rel), "utf8");

const ingest = read("ingest.ts");
const workflow = read("../.github/workflows/ingest.yml");
const health = read("../src/lib/observability/sourceHealth.ts");
const sourceHealthGate = read("check-source-health.ts");
const radar = read("../src/lib/jobs/radarAggregate.ts");
const adminOps = read("../src/lib/admin/adminOps.ts");

let checks = 0;
function check(name: string, condition: boolean) {
  checks += 1;
  assert.ok(condition, name);
  console.log(`  ok  ${name}`);
}

console.log("ingest_runs start row wiring");

// The row is written before the work starts, and the same row is finished at the end.
check(
  "the start row is written before the source list is walked",
  /insertRunStart\(supabase[\s\S]{0,200}let sources = loadSourcesConfig\(\)/.test(ingest)
);
check(
  "the finished record updates that row",
  /\.update\(runRecord\)\s*\.eq\('id', opts\.runId\)/.test(ingest)
);
check("both record paths carry the id", (ingest.match(/runId: runRowId/g) || []).length === 2);
check("the start row says it is in flight", /in_flight: true/.test(ingest));
check(
  "a failed start-row write does not stop the run",
  /ingest_runs start row NOT written/.test(ingest)
);

// Every reader that judges whether a run happened keys on completion, not on the row existing.
check(
  "the source-health gate filters on finished_at",
  /\.gte\("finished_at", since\)/.test(sourceHealthGate)
);
check("the radar takes the newest completed row", /nullsFirst: false/.test(radar));
check(
  "the admin page shows the newest completed row",
  /runs\.find\(\(r\) => r && r\.finished_at\)/.test(adminOps)
);
check(
  "the health evaluators skip in-flight rows",
  (health.match(/isInFlightRun\(run\)/g) || []).length >= 2
);

// The fire guard never reads this table: it asks the Actions API whether an "Ingest Jobs" job is running or succeeded.
check(
  "the fire guard reads the Actions API",
  /actions\/workflows\/ingest\.yml\/runs/.test(workflow)
);
// The workflow mentions ingest_runs once, in a comment explaining --covered-shards. What matters is that no step
// queries the table: the only recency evidence the guard uses is the Actions API.
check("no workflow step queries ingest_runs", !/from\(['"]ingest_runs['"]\)/.test(workflow));

// Behaviour, not text: a running row is not a completed shard, not a failed shard, and not a crash.
const running = {
  started_at: "2026-12-13T04:17:00Z",
  finished_at: null,
  status: "running",
  per_source_counts: {
    coverage: { cycle_id: "cycle-1", shard_id: 1, expected_shards: 2, in_flight: true },
  },
};
const finished = {
  started_at: "2026-12-13T04:17:00Z",
  finished_at: "2026-12-13T05:30:00Z",
  status: "success",
  per_source_counts: { coverage: { cycle_id: "cycle-1", shard_id: 0, expected_shards: 2 } },
};
check("isInFlightRun recognises the start row", isInFlightRun(running as any));
check("isInFlightRun leaves a finished row alone", !isInFlightRun(finished as any));

const inProgress = evaluateSourceHealth(
  [finished, running] as any,
  { maxFailuresInWindow: 1, staleAfterHours: 24 },
  "2026-12-13T05:31:00Z"
);
check(
  "one finished shard plus one running shard is in progress, not healthy",
  inProgress.status === "in_progress"
);
check(
  "and the running shard is not named as a failure",
  !/failed/i.test(String(inProgress.reason || ""))
);

const stuck = evaluateSourceHealth(
  [finished, running] as any,
  { maxFailuresInWindow: 1, staleAfterHours: 24, cycleDeadlineMinutes: 10 },
  "2026-12-13T09:00:00Z"
);
check(
  "a run that never finishes still surfaces once the cycle is overdue",
  stuck.status === "degraded" && /incomplete/i.test(String(stuck.reason || ""))
);

console.log(`\n${checks} checks passed.`);

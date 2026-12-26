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
import { runCoverageRecord, runRecordSummary } from "./ingest";
import { fetchIngestRunsInWindow } from "../src/lib/observability/sourceHealthRuns";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(here, rel), "utf8");

const ingest = read("ingest.ts");
const workflow = read("../.github/workflows/ingest.yml");
const sourceHealthGate = read("check-source-health.ts");
const runsWindow = read("../src/lib/observability/sourceHealthRuns.ts");
const radar = read("../src/lib/jobs/radarAggregate.ts");
// Since 26 Dec the radar's freshness read lives in the shared module (one definition for the radar gate and the facet
// snapshot), so the pins below follow the seam rather than the file the query used to sit in.
const ingestFreshness = read("../src/lib/jobs/ingestFreshness.ts");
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
// The gate's window read moved to sourceHealthRuns.ts (21 Dec), so this asserts the wiring where it lives now: the
// caller imports and uses the helper, and the cutoff is checked against the helper itself rather than by grepping a
// file the query has left. A wiring guard that stops asserting the wiring would be worse than one that breaks loudly.
check(
  "the source-health gate reads its runs through the window helper",
  /import \{ fetchIngestRunsInWindow \} from "\.\.\/src\/lib\/observability\/sourceHealthRuns";/.test(sourceHealthGate) &&
    /const data = await fetchIngestRunsInWindow\(client, since\);/.test(sourceHealthGate)
);
check(
  "and the helper cuts the window on finished_at, not on the row existing",
  /\.gte\("finished_at", sinceIso\)/.test(runsWindow)
);
check(
  "the radar takes the newest completed row",
  // The rule is two halves and both still have to hold: the aggregate uses the shared read, and the shared read is the
  // one that orders with nullsFirst: false so a row still in flight cannot become the newest completed ingest.
  /import \{ newestCompletedIngest \} from "@\/lib\/jobs\/ingestFreshness"/.test(radar) &&
    // The order call itself, not the phrase: `nullsFirst: false` also appears in the module's own doc comment, so
    // matching the bare phrase would pass on a comment with the code removed.
    /\.order\('finished_at', \{ ascending: false, nullsFirst: false \}\)/.test(ingestFreshness)
);
check(
  "the admin page shows the newest completed row",
  /runs\.find\(\(r\) => r && r\.finished_at\)/.test(adminOps)
);
// Rewritten 21 Dec, because the grep it used to be went quiet the moment the behaviour changed: the evaluators now pass
// their own sampled clock (`isInFlightRun(run, sampledNow)`), so a literal `isInFlightRun(run)` count stopped matching and
// the guard failed on a correct change. What matters is not that a call exists but that the two directions are right -
// a live running row is skipped, a stale one is counted - so this asserts behaviour.
const liveRunning = {
  started_at: "2026-12-13T05:20:00Z",
  finished_at: null,
  status: "running",
  per_source_counts: { coverage: { cycle_id: "cycle-live", shard_id: 0, expected_shards: 2, in_flight: true } },
};
const staleRunning = {
  started_at: "2026-12-12T23:00:00Z",
  finished_at: null,
  status: "running",
  per_source_counts: { coverage: { cycle_id: "cycle-stale", shard_id: 0, expected_shards: 2, in_flight: true } },
};
const wiringNow = new Date("2026-12-13T05:31:00Z");
check("a live running row is in flight", isInFlightRun(liveRunning as any, wiringNow));
check(
  "the health evaluators skip a live in-flight row",
  evaluateSourceHealth([liveRunning] as any, { maxFailuresInWindow: 1, staleAfterHours: 24 }, "2026-12-13T05:31:00Z").status ===
    "in_progress"
);
check("a row past the job timeout is not in flight", !isInFlightRun(staleRunning as any, wiringNow));
check(
  "and the health evaluators count it rather than skipping it",
  evaluateSourceHealth([staleRunning] as any, { maxFailuresInWindow: 1, staleAfterHours: 24 }, "2026-12-13T05:31:00Z").status !==
    "in_progress"
);
check("the gate names the rows it did not count as in flight", /\[STALE-RUNNING\]/.test(sourceHealthGate));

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
check("isInFlightRun recognises the start row", isInFlightRun(running as any, new Date("2026-12-13T04:30:00Z")));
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
// Rewritten 21 Dec with the stale-row rule: a run that never finishes is no longer "in flight for ever", so it
// surfaces as a cycle with a failed shard rather than as an overdue in-flight cycle. The property is the same - a run
// that never finishes must not read healthy - and the wording of the reason is what changed.
check(
  "a run that never finishes still surfaces once the cycle is overdue",
  stuck.status === "degraded" && !/in progress/i.test(String(stuck.reason || ""))
);
// And it says what happened rather than listing a shard id under "failing shard(s)", which read as "0 failures" (21 Dec).
check(
  "and its reason names the run that never finished, not a failing shard",
  /never finished/i.test(String(stuck.reason || "")) && /past the \d+-minute bound/i.test(String(stuck.reason || ""))
);
check(
  "a cycle with a real reported failure keeps the failing-shard wording",
  (() => {
    const broken = { started_at: "2026-12-13T04:17:00Z", finished_at: "2026-12-13T05:30:00Z", status: "failed", per_source_counts: { coverage: { cycle_id: "cycle-2", shard_id: 0, expected_shards: 2 } } };
    const stuckShard = { started_at: "2026-12-13T04:17:00Z", finished_at: null, status: "running", per_source_counts: { coverage: { cycle_id: "cycle-2", shard_id: 1, expected_shards: 2 } } };
    const result = evaluateSourceHealth([broken, stuckShard] as any, { maxFailuresInWindow: 1, staleAfterHours: 24 }, "2026-12-13T09:00:00Z");
    return result.status === "degraded" && /failing shard/i.test(String(result.reason || "")) && !/never finished/i.test(String(result.reason || ""));
  })()
);

// ---------------------------------------------------------------------------------------------
// The row must say WHY it is a warning (20 Dec). Eleven of twelve runs on 20 Dec read "warning" and the word could
// not distinguish a clean run from one that had lost 27 boards, because the two counts and the reasons were never
// stored. These assert the record now carries them, and that a run which lost boards cannot write a silent row.
// ---------------------------------------------------------------------------------------------
const sourceRow = (over: Partial<Record<string, any>> = {}) => ({
  sourceId: "ashby-x",
  sourceName: "X",
  type: "ashby",
  fetched: 0,
  inserted: 0,
  updated: 0,
  skipped: 0,
  failed: 0,
  blocked: 0,
  ...over,
}) as any;

const clean = runRecordSummary({ sources: [sourceRow({ fetched: 10, inserted: 3 })], totalFailed: 0, totalWarnings: 0, writeErrorBudgetExceeded: false } as any);
check("a clean run states no warning reason", clean.warning_reasons.length === 0);
check("a clean run still states its counts", clean.failed === 0 && clean.warnings === 0 && clean.blocked === 0);

const warned = runRecordSummary({ sources: [sourceRow({ failed: 2, warnings: 5 })], totalFailed: 2, totalWarnings: 5, writeErrorBudgetExceeded: false } as any);
check("the two counts are stored, not just the status", warned.failed === 2 && warned.warnings === 5);
check("and each count names itself as the reason", warned.warning_reasons.some((r) => r.includes("2 source(s) failed")) && warned.warning_reasons.some((r) => r.includes("5 source warning(s)")));

const degraded = runRecordSummary(
  { sources: [sourceRow()], totalFailed: 0, totalWarnings: 0, writeErrorBudgetExceeded: false } as any,
  { schemaDetectionError: "no jobs table", degradedFeatures: new Map([["aiEnrichment", "quota exhausted"]]) }
);
check("a schema-detection failure is a named reason", degraded.warning_reasons.some((r) => r.includes("schema detection failed: no jobs table")));
check("a degraded feature is a named reason", degraded.warning_reasons.some((r) => r.includes("aiEnrichment: quota exhausted")));
check("degraded features survive as a map on the row", degraded.degraded_features.aiEnrichment === "quota exhausted");

const blockedRun = runRecordSummary({ sources: [sourceRow({ blocked: 1 }), sourceRow({ blocked: 1 })], totalFailed: 0, totalWarnings: 0, writeErrorBudgetExceeded: false } as any);
check("blocked boards are counted on the row", blockedRun.blocked === 2);
check(
  "and a run that lost boards names them as its reason",
  blockedRun.warning_reasons.some((r) => r.includes("2 board(s) blocked"))
);
// The status itself: a run whose only trouble was blocked boards is a warning, not a success. Read off the record
// path, because that expression is what the row stores.
check(
  "a run that lost boards is not written as a clean success",
  /\|\| \(summary\.totalBlocked \|\| 0\) > 0\s*\n\s*\? 'warning'/.test(ingest)
);
check(
  "the run prints the blocked boards by name, in its own output",
  /Total Blocked:/.test(ingest) && /\[Blocked\] \$\{s\.sourceName\}/.test(ingest) && /Blocked: s\.blocked \|\| 0/.test(ingest)
);

// The blocked array is written whether or not the self-heal and board-record paths were on: runCoverageRecord takes
// no such flag, and the record path is the only thing that builds coverage.
const coverageWithBlocks = runCoverageRecord({
  coverage: { cycle_id: "c1" },
  shardProgress: { blocked: [{ name: "Royal Brass and Hose", type: "rippling", kind: "declared", message: "HTTP error 403", firstSeen: "2026-12-20T16:19:46.461Z" }] } as any,
  sources: [],
});
check("a shard's blocked memory is written at the top of coverage", Array.isArray(coverageWithBlocks.blocked) && coverageWithBlocks.blocked.length === 1);
check("and it still rides inside shard_progress", Array.isArray(coverageWithBlocks.shard_progress?.blocked));

const coverageWithoutShardProgress = runCoverageRecord({
  coverage: { cycle_id: "c2" },
  shardProgress: null,
  sources: [sourceRow({ blocked: 1, sourceName: "TrustLayer", type: "rippling", error: "HTTP error 403 (Forbidden)" })],
});
check(
  "an unsharded run derives its blocked boards from its own source rows",
  Array.isArray(coverageWithoutShardProgress.blocked) && coverageWithoutShardProgress.blocked[0]?.name === "TrustLayer"
);

const coverageClean = runCoverageRecord({ coverage: { cycle_id: "c3" }, shardProgress: null, sources: [sourceRow({ fetched: 4 })] });
check("a run that lost nothing writes no blocked key at all", !("blocked" in coverageClean));

check(
  "the record path builds coverage through runCoverageRecord, so no flag can switch the blocked array off",
  /const coverageWithProgress = runCoverageRecord\(/.test(ingest)
);
check(
  "and the row carries the summary block beside the counts",
  /summary: composedSummary,/.test(ingest)
);
check(
  "the composed summary is one value, passed in by the caller so the row and the console cannot disagree",
  /const composedSummary = opts\.runSummary \?\? runRecordSummary\(summary, \{ schemaDetectionError, degradedFeatures \}\);/.test(ingest)
);
check(
  "runCoverageRecord takes no self-heal or board-record flag",
  !/selfHealOn|boardRecordsOut/.test(ingest.slice(ingest.indexOf("export function runCoverageRecord"), ingest.indexOf("export function runRecordSummary")))
);

// Behaviour, not text: the helper asks the database for the window it was handed, and returns what it read.
async function windowHelperChecks() {

  const asked: { column: string | null; value: string | null } = { column: null, value: null };
  const page = [
    { finished_at: "2026-12-20T10:00:00.000Z", status: "success", per_source_counts: {} },
    { finished_at: "2026-12-20T09:00:00.000Z", status: "success", per_source_counts: {} },
  ];
  const fake = {
    from: () => {
      const q: any = {
        select: () => q,
        gte: (column: string, value: string) => {
          asked.column = column;
          asked.value = value;
          return q;
        },
        lt: () => q,
        or: () => q,
        order: () => q,
        limit: () => q,
        then: (resolve: any, reject: any) => Promise.resolve({ data: page, error: null }).then(resolve, reject),
      };
      return q;
    },
  };
  const fetched = await fetchIngestRunsInWindow(fake as any, "2026-12-19T00:00:00.000Z");
  check(
    "the window helper asks for finished_at at or after the window start",
    asked.column === "finished_at" && asked.value === "2026-12-19T00:00:00.000Z"
  );
  check("and returns the rows it read", fetched.length === 2);

}

windowHelperChecks().then(
  () => console.log(`\n${checks} checks passed.`),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);

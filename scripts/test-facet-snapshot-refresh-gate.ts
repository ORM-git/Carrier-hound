/**
 * The facet snapshot's refresh gate, and this is what says so.
 *
 * Why it exists: `public.job_function_facet_snapshot` is the single row the job-function sheet's counts come from, and
 * nothing bounded its age. Measured live on build 9b4f5c9af45c, 26 Dec: the row the route served was **108-109 minutes
 * old**, its only refresher was `workflow_run` on the ingest pipelines, and that workflow has no cron at all. So the
 * sheet's counts lag the corpus by however long it has been since an ingest finished, and if ingest stops the sheet
 * keeps serving hours-old counts while every other surface looks healthy.
 *
 * The rule, in the same shape as the radar gate: refresh when the underlying data has moved (the newest completed
 * ingest finished after the snapshot was computed), refresh when the row is older than the freshness bound whatever the
 * ingest says, and skip only when neither is true. A skip is a successful run: the row already says everything the
 * ingest table can tell it.
 *
 * Offline only: no database, no network.
 * Run: npx tsx scripts/test-facet-snapshot-refresh-gate.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { facetSnapshotRefreshNeeded, FACET_SNAPSHOT_FRESH_MS } from "../src/lib/cache/jobFunctionFacetSnapshot";
import { COMPLETED_INGEST_STATUSES } from "../src/lib/jobs/ingestFreshness";

const here = path.dirname(fileURLToPath(import.meta.url));
let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) return;
  failures += 1;
  console.error(`✗ ${name}${detail === undefined ? "" : `\n    ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

const NOW = Date.parse("2026-12-26T16:00:00Z");
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

// ---------------------------------------------------------------------------------------------------------------
// The decision.
// ---------------------------------------------------------------------------------------------------------------

const decision = (args: { hasSnapshot: boolean; computedAt?: string | null; newestIngestFinishedAt?: string | null }) =>
  facetSnapshotRefreshNeeded({ now: NOW, ...args });

check(
  "a snapshot computed after the newest ingest finished, and inside the bound, skips",
  decision({ hasSnapshot: true, computedAt: iso(10 * 60_000), newestIngestFinishedAt: iso(30 * 60_000) }).refresh === false
);

check(
  "and the reason says why it skipped, so the run log is not silent about a no-op",
  decision({ hasSnapshot: true, computedAt: iso(10 * 60_000), newestIngestFinishedAt: iso(30 * 60_000) }).reason === "fresh"
);

check(
  "an ingest that finished after the snapshot refreshes it",
  decision({ hasSnapshot: true, computedAt: iso(40 * 60_000), newestIngestFinishedAt: iso(5 * 60_000) }).refresh === true
);

check(
  "and names the data as the reason",
  decision({ hasSnapshot: true, computedAt: iso(40 * 60_000), newestIngestFinishedAt: iso(5 * 60_000) }).reason === "data-moved"
);

check(
  "an ingest finish equal to the snapshot's computed_at does not refresh: nothing moved",
  decision({ hasSnapshot: true, computedAt: iso(5 * 60_000), newestIngestFinishedAt: iso(5 * 60_000) }).refresh === false
);

check(
  "no snapshot at all refreshes",
  decision({ hasSnapshot: false, computedAt: null, newestIngestFinishedAt: iso(5 * 60_000) }).refresh === true
);

check(
  "and it says the row is missing rather than that its stamp is broken",
  decision({ hasSnapshot: false, computedAt: null, newestIngestFinishedAt: iso(5 * 60_000) }).reason === "no-snapshot"
);

check(
  "an unparsable computed_at refreshes rather than being trusted",
  decision({ hasSnapshot: true, computedAt: "not-a-date", newestIngestFinishedAt: iso(5 * 60_000) }).refresh === true
);

// The staleness bound is the half the old code did not have: an over-age row is a reason to refresh even when no
// ingest has finished, because the corpus can move without one (cleanup, expiry, a manual write).
check(
  "a snapshot older than the bound refreshes even when no ingest has finished",
  decision({ hasSnapshot: true, computedAt: iso(FACET_SNAPSHOT_FRESH_MS + 60_000), newestIngestFinishedAt: null }).refresh === true
);

check(
  "and names the age as the reason",
  decision({ hasSnapshot: true, computedAt: iso(FACET_SNAPSHOT_FRESH_MS + 60_000), newestIngestFinishedAt: null }).reason === "over-age"
);

check(
  "a snapshot exactly at the bound is still served: the bound is exceeded, not reached",
  decision({ hasSnapshot: true, computedAt: iso(FACET_SNAPSHOT_FRESH_MS), newestIngestFinishedAt: null }).refresh === false
);

check(
  "an unreadable ingest finish falls back to the age rule rather than skipping on a read it could not make",
  decision({ hasSnapshot: true, computedAt: iso(60 * 60_000), newestIngestFinishedAt: "not-a-date" }).refresh === false
);
check(
  "and that same unreadable finish still refreshes once the row is over age",
  decision({ hasSnapshot: true, computedAt: iso(FACET_SNAPSHOT_FRESH_MS + 1), newestIngestFinishedAt: "not-a-date" }).refresh === true
);

// ---------------------------------------------------------------------------------------------------------------
// The wiring: one definition of a completed ingest, a gate before the RPC, and a clock that actually fires.
// ---------------------------------------------------------------------------------------------------------------

const scriptSource = fs.readFileSync(path.join(here, "refresh-job-function-facets.ts"), "utf8");
const workflow = fs.readFileSync(
  path.join(here, "..", ".github", "workflows", "job-function-facets-refresh.yml"),
  "utf8"
);
const workerSource = fs.readFileSync(path.join(here, "..", "workers", "ingest-ts-trigger", "src", "index.ts"), "utf8");

const gateAt = scriptSource.indexOf("facetSnapshotRefreshNeeded");
const rpcAt = scriptSource.indexOf('rpc("job_function_facet_counts"');
check("the refresh script calls the gate", gateAt !== -1, "facetSnapshotRefreshNeeded is not called by the script");
check(
  "and calls it BEFORE the RPC, so a skip costs no scan",
  gateAt !== -1 && rpcAt !== -1 && gateAt < rpcAt,
  `gate at ${gateAt}, rpc at ${rpcAt}`
);

check(
  "the status list that means 'an ingest finished' is declared once, in the shared module",
  Array.isArray(COMPLETED_INGEST_STATUSES) &&
    COMPLETED_INGEST_STATUSES.length === 2 &&
    COMPLETED_INGEST_STATUSES.includes("success") &&
    COMPLETED_INGEST_STATUSES.includes("warning"),
  COMPLETED_INGEST_STATUSES
);
check(
  "and the refresh script does not spell its own status list",
  !/['"]success['"]\s*,\s*['"]warning['"]/.test(scriptSource),
  "the script must read the shared definition, not a second literal"
);

// GitHub's own scheduler delivers late and irregularly rather than never - two of this repo's scheduled runs on 1 Jan
// 2027 arrived 80 and 93 minutes late - so a `schedule:` block alone cannot hold a cadence: the trigger worker is the
// clock, and it only dispatches what FALLBACK_WORKFLOWS names.
check(
  "the refresh workflow carries a cron backstop",
  /schedule:/.test(workflow) && /cron:\s*'?\*\/30/.test(workflow),
  "no `*/30` cron in .github/workflows/job-function-facets-refresh.yml"
);
check(
  "and the trigger worker is registered to deliver it",
  /job-function-facets-refresh\.yml/.test(workerSource),
  "job-function-facets-refresh.yml is not in FALLBACK_WORKFLOWS, so its cron would never be dispatched"
);
check(
  "at the cadence its own cron declares",
  /workflow:\s*"job-function-facets-refresh\.yml",\s*cadenceMinutes:\s*30/.test(workerSource),
  "the worker's cadenceMinutes must equal the workflow's cron interval"
);

console.log(`${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);

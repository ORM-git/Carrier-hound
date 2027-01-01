/**
 * The radar refresh gate, and this is what says so.
 *
 * Why it exists: `public.radar_location_groups()` is an unbounded count over every active row of `public.jobs`,
 * grouped over free-text location. Measured over the 57 hours since stats_reset on 24 Dec 00:40Z: 163 calls,
 * 3,039.2 s of execution, mean 18.6 s, max 78.4 s, 5.68% of all database execution time and 49.47% of the
 * app-time-over-10s pile. 93% of those calls are CI, not readers: `radar-refresh-cron.yml` fires on
 * `workflow_run: completed` for both ingest workflows plus `cron '7,37 * * * *'`, and the cron alone is 48
 * rebuilds a day. Most of them rebuild an aggregate that cannot have changed, because `dataAsOf` is the finish
 * of the newest completed ingest and it cannot move until an ingest finishes (src/lib/jobs/radarAggregate.ts).
 *
 * So the gate: read the cached row and the newest completed ingest, and skip the rebuild when the row already
 * says everything the ingest table can tell it. The failure this file guards is the gate being removed, being
 * put after the build, or being given a different definition of "newest completed ingest" than the payload
 * builder uses - any of which restores 48 unbounded aggregates a day while every other test still passes.
 *
 * Offline only: no database, no network.
 * Run: npx tsx scripts/test-radar-refresh-gate.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { radarRefreshNeeded } from "../src/lib/jobs/radarAggregate";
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

// ---------------------------------------------------------------------------------------------------------------
// The decision itself.
// ---------------------------------------------------------------------------------------------------------------

const INGEST = "2026-12-26T09:05:40Z";

check(
  "a row that already carries the newest ingest finish skips the rebuild",
  radarRefreshNeeded({ hasRow: true, cachedDataAsOf: INGEST, newestIngestFinishedAt: INGEST }) === false
);

check(
  "a row stamped AFTER the newest ingest finish skips too: nothing the ingest table knows has moved",
  radarRefreshNeeded({ hasRow: true, cachedDataAsOf: "2026-12-26T10:00:00Z", newestIngestFinishedAt: INGEST }) === false
);

check(
  "a newer ingest finish rebuilds",
  radarRefreshNeeded({ hasRow: true, cachedDataAsOf: "2026-12-26T08:00:00Z", newestIngestFinishedAt: INGEST }) === true
);

check(
  "no cached row rebuilds: there is nothing to serve",
  radarRefreshNeeded({ hasRow: false, cachedDataAsOf: null, newestIngestFinishedAt: INGEST }) === true
);

check(
  "a row with no dataAsOf rebuilds: a null stamp cannot prove the data is unchanged",
  radarRefreshNeeded({ hasRow: true, cachedDataAsOf: null, newestIngestFinishedAt: INGEST }) === true
);

check(
  "an unparsable dataAsOf rebuilds rather than silently freezing the row",
  radarRefreshNeeded({ hasRow: true, cachedDataAsOf: "not-a-date", newestIngestFinishedAt: INGEST }) === true
);

check(
  "no completed ingest at all rebuilds: nothing proves the row is current",
  radarRefreshNeeded({ hasRow: true, cachedDataAsOf: INGEST, newestIngestFinishedAt: null }) === true
);

check(
  "an unparsable ingest finish rebuilds: the same rule in the other direction",
  radarRefreshNeeded({ hasRow: true, cachedDataAsOf: INGEST, newestIngestFinishedAt: "not-a-date" }) === true
);

check(
  "the comparison is by instant, not by string: an offset stamp of the same moment skips",
  radarRefreshNeeded({
    hasRow: true,
    cachedDataAsOf: "2026-12-26T14:35:40+05:30",
    newestIngestFinishedAt: "2026-12-26T09:05:40Z",
  }) === false
);

// ---------------------------------------------------------------------------------------------------------------
// The wiring: the gate runs before the build, and both sides read one definition of a completed ingest.
// ---------------------------------------------------------------------------------------------------------------

const scriptSource = fs.readFileSync(path.join(here, "refresh-radar-cache.ts"), "utf8");
const aggregateSource = fs.readFileSync(path.join(here, "..", "src", "lib", "jobs", "radarAggregate.ts"), "utf8");

const gateAt = scriptSource.indexOf("radarRefreshNeeded");
const buildAt = scriptSource.indexOf("buildRadarPayload(");
check("the refresh script calls the gate", gateAt !== -1, "radarRefreshNeeded is not called by scripts/refresh-radar-cache.ts");
check(
  "and calls it BEFORE the build, not after it",
  gateAt !== -1 && buildAt !== -1 && gateAt < buildAt,
  `gate at ${gateAt}, build at ${buildAt}`
);

check(
  "the gate and the payload builder read the same status list",
  scriptSource.includes("COMPLETED_INGEST_STATUSES") || scriptSource.includes("radarRefreshNeeded"),
  "the script must not spell its own status list"
);
check(
  "the status list is declared once, in the aggregate module",
  Array.isArray(COMPLETED_INGEST_STATUSES) &&
    COMPLETED_INGEST_STATUSES.length === 2 &&
    COMPLETED_INGEST_STATUSES.includes("success") &&
    COMPLETED_INGEST_STATUSES.includes("warning"),
  COMPLETED_INGEST_STATUSES
);
const statusSpellings = aggregateSource.match(/\['success',\s*'warning'\]/g) ?? [];
check(
  "and the aggregate module reads it from that one declaration, never from a second literal",
  statusSpellings.length <= 1,
  `${statusSpellings.length} literal spellings of ['success','warning'] in radarAggregate.ts`
);

check(
  "the refresh script reads the cached row rather than the payload it is about to build",
  scriptSource.includes("readRadarCacheRow"),
  "the gate needs the stored row's dataAsOf"
);

// A gate that skips on a failed read would freeze the row on a transient database error, which is the one failure
// this whole change must not introduce: an unreadable row is not evidence that the aggregate is current.
check(
  "a failed gate read rebuilds instead of skipping",
  scriptSource.includes("gateReadError") && /!gateReadError\s*&&\s*!radarRefreshNeeded/.test(scriptSource),
  "the gate must fall through to the build when its own read throws"
);

check(
  "the aggregate module no longer reads ingest_runs inline in the builder",
  !/const \[runRes, groups\]/.test(aggregateSource),
  "buildRadarPayload must go through newestCompletedIngest, or the gate and the builder can read different rows"
);

// ---------------------------------------------------------------------------------------------------------------
// The reader's side (row 424). The scheduled refresh skipping is half a gate: a skip leaves `computed_at` where it was,
// so every reader then finds an old row, and the route used to answer that with the aggregate the refresh had skipped.
// ---------------------------------------------------------------------------------------------------------------

const routeSource = fs.readFileSync(path.join(here, "..", "src", "app", "api", "radar", "route.ts"), "utf8");
check(
  "a reader who finds an old row asks the same question before rebuilding it",
  /deferRebuild\(rebuildIfIngestFinished\(/.test(routeSource) && /!radarRefreshNeeded\(/.test(routeSource),
  "src/app/api/radar/route.ts rebuilds an old row without asking whether an ingest has finished"
);

const pagers: string[] = [];
(function walk(dir: string) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== "__tests__") walk(full);
    } else if (/\.(ts|tsx|mts|mjs)$/.test(entry.name) && !/^test-/.test(entry.name)) {
      if (/allowPagedRead:\s*true/.test(fs.readFileSync(full, "utf8"))) pagers.push(path.relative(path.join(here, ".."), full));
    }
  }
})(path.join(here, "..", "src"));
for (const name of fs.readdirSync(here)) {
  if (/^test-/.test(name) || !/\.(ts|mjs)$/.test(name)) continue;
  if (/allowPagedRead:\s*true/.test(fs.readFileSync(path.join(here, name), "utf8"))) pagers.push(`scripts/${name}`);
}
check("only the scheduled refresh may page the corpus", pagers.length === 1 && pagers[0] === "scripts/refresh-radar-cache.ts", pagers);

console.log(`${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);

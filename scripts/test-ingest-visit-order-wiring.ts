/**
 * The visit order is wired into the ingest loop, and this is what says so.
 *
 * Why it exists: on 13 Dec 2026, 502 keka boards were appended to the scheduled config in twelve hours. 467 of them
 * had never been attempted in any recorded run, because a shard walked its slice in config order and the 100-minute
 * deadline cuts that slice's tail, which is exactly where appended boards sit. From a corpus query they looked
 * "wired and dead"; nothing was wrong with the boards, the adapter or the ingest. The ordering is the fix, so the
 * failure to guard against is the ordering being removed, reordered, or silently skipped while every other test
 * still passes. That is what this file asserts, on the real scripts/ingest.ts source and on the real functions.
 *
 * Offline only: no database, no network.
 * Run: npx tsx scripts/test-ingest-visit-order-wiring.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildVisitIndex,
  orderSliceByVisitAge,
  visitOrderEnabled,
  promoteNeverVisited,
  visitOrderFallback,
  NEVER_VISITED_BUDGET_SECONDS,
  INGEST_VISIT_ORDER_FLAG,
  VISIT_HISTORY_RUNS,
  coverageResumeClause,
} from "./ingest";

const here = path.dirname(fileURLToPath(import.meta.url));
const ingestSource = fs.readFileSync(path.join(here, "ingest.ts"), "utf8");
const workflow = fs.readFileSync(
  path.join(here, "..", ".github", "workflows", "ingest.yml"),
  "utf8"
);
// The workflow file is a comment block that wraps, so a sentence can span two lines with "#" between them. Flatten it
// before asserting on a sentence, or the assertion tests the line wrapping instead of the claim.
const workflowFlat = workflow
  .split("\n")
  .map((line) => line.replace(/^\s*#\s?/, ""))
  .join(" ")
  .replace(/\s+/g, " ");

let checks = 0;
function check(name: string, condition: boolean) {
  checks += 1;
  assert.ok(condition, name);
  console.log(`  ok  ${name}`);
}

console.log("Visit order wiring");

// The ordering runs on the shard's own slice, from history the run already reads.
check(
  "the loop orders the visited sources with orderSliceByVisitAge",
  /orderSliceByVisitAge\(visited, lastVisited\)/.test(ingestSource)
);
check(
  "the flag is read from the environment",
  /visitOrderEnabled\(process\.env\[INGEST_VISIT_ORDER_FLAG\]\)/.test(ingestSource)
);
check(
  "history is read once per shard run, not per source",
  /await loadRunHistory\(supabase, isShardedRun, isDryRun\)/.test(ingestSource)
);
check(
  "the read is bounded by the window constant",
  /\.limit\(VISIT_HISTORY_RUNS\)/.test(ingestSource)
);

// The cursor must not cut the head off an ordered slice: it resumes at a position in an order that no longer exists.
check(
  "the ordered branch does not resume from the cursor",
  !/orderedByVisitAge[\s\S]{0,400}sources = sources\.slice\(resumeAt\)/.test(ingestSource)
);
check(
  "the unordered branch still resumes from the cursor",
  /const shardCursor = pickShardCursor\(runHistory, SHARD_INDEX\)/.test(ingestSource)
);

// The record must say how the next visit will choose, and must not promise a resume that will not happen.
check(
  "coverage records the order it used",
  /order: orderedByVisitAge \? 'visit_age' : 'config'/.test(ingestSource)
);
check(
  "an ordered run records next_index 0",
  /const nextIndex = orderedByVisitAge \? 0 :/.test(ingestSource)
);

// The record is correct; the sentence that described it was not (29 Dec 2026). An ordered run printed "next visit
// resumes at 0", which reads as a cursor reset that strands every source the deadline cut. It was read that way by a
// reader holding the eight-run table, who then asked for a resume mechanism that already exists. The ordering carries
// the leftovers, so the line names the ordering instead of promising a position.
check(
  "the coverage line names the order when the visit order carried the resume",
  coverageResumeClause("visit_age", 0) === "next visit ordered longest-wait-first, no positional resume"
);
check(
  "and names the position when the slice is walked in config order",
  coverageResumeClause("config", 12) === "next visit resumes at 12"
);
check(
  "the Coverage print uses the clause rather than next_index alone",
  /coverageResumeClause\(shardProgress\.order, shardProgress\.next_index\)/.test(ingestSource) &&
    !/next visit resumes at \$\{shardProgress\.next_index\}/.test(ingestSource)
);
check(
  "the uploaded report carries the same sentence, not the bare index",
  !/next visit starts at source index/.test(ingestSource)
);

// The workflow comment that claimed one visit per source per day is the claim this work disproved.
check(
  "the workflow comment no longer claims a daily visit per source",
  !/12 fires a day, every source visited once a day/.test(workflowFlat)
);
check(
  "the workflow comment records the measured cadence",
  /real cadence was about two days/.test(workflowFlat)
);

// The flag defaults on: an omitted variable must not disable the fix.
check("the flag is on when unset", visitOrderEnabled(undefined));
check("the flag is off only when told", !visitOrderEnabled("off"));

// Behaviour: the starvation case itself. A 20-source slice, five of them appended with no history, and a deadline
// that fits ten sources per run. Config order fetches the appended five on the third run at the earliest; the visit
// order fetches all five on the first.
const slice = Array.from({ length: 20 }, (_, i) => ({ id: `s${String(i).padStart(2, "0")}` }));
const appended = new Set(["s15", "s16", "s17", "s18", "s19"]);
const history = [
  {
    started_at: "2026-12-13T00:38:00Z",
    per_source_counts: Object.fromEntries(
      slice.filter((s) => !appended.has(s.id)).map((s) => [s.id, 7])
    ),
  },
];
const index = buildVisitIndex(history);
const ordered = orderSliceByVisitAge(slice, index);
const firstTen = ordered.slice(0, 10).map((s) => s.id);
check(
  "all five appended sources are fetched by the first run",
  Array.from(appended).every((id) => firstTen.includes(id))
);
check(
  "the ordering is a permutation of the slice",
  ordered.length === slice.length && new Set(ordered.map((s) => s.id)).size === slice.length
);
check(
  "the config order would have missed every one of them in run one",
  !slice.slice(0, 10).some((s) => appended.has(s.id))
);

// A source that answered with nothing still counts as attempted: zeros are recorded, and re-fetching an empty board
// forever would starve the sources behind it.
const zeros = buildVisitIndex([
  { started_at: "2026-12-13T00:00:00Z", per_source_counts: { "keka-empty": 0 } },
]);
check("an empty board counts as attempted", zeros.has("keka-empty"));

// The cap: a never-visited block is bounded by its detail cost, not by a count, and deferred sources land after the
// visited ones rather than at the head. Measured 13 Dec 2026: 1 s per unseen posting, 33.1 postings per source.
check(
  "the loop promotes a bounded block",
  /const promotion = promoteNeverVisited\(sources, lastVisited, NEVER_VISITED_BUDGET_SECONDS, carryOver\)/.test(ingestSource)
);
// The carry-over is what makes "deferred to a later rotation" a promise: without it the order is recomputed from
// config position every visit and a source behind a larger deferred set is never reached (22 Dec). The grep above
// would still pass if the argument were dropped, so the read and the write are pinned separately.
check(
  "the loop reads the previous visit's deferral queue for its own shard",
  /const carryOver = deferredQueueFrom\(runHistory, SHARD_INDEX\)/.test(ingestSource)
);
check(
  "and records this visit's queue for the next one",
  /deferred_queue: deferredQueue/.test(ingestSource)
);
check(
  "deferred never-visited sources go after the visited ones",
  /sources = \[\.\.\.promotion\.promoted, \.\.\.orderSliceByVisitAge\(visited, lastVisited\), \.\.\.promotion\.deferred\]/.test(
    ingestSource
  )
);
check(
  "coverage records how many were promoted and deferred",
  /unvisited_promoted: unvisitedPromoted/.test(ingestSource) &&
    /unvisited_deferred: unvisitedDeferred/.test(ingestSource)
);
check("the budget is 30 minutes of the 100-minute deadline", NEVER_VISITED_BUDGET_SECONDS === 1800);
check(
  "a run that could not apply the order says so",
  /\[Visit Order\] ON but not applied/.test(ingestSource)
);
// The decision itself, driven rather than grepped: the branch is reached exactly when the flag is on and the read
// came back empty. The line above only proves the sentence exists.
check(
  "the fallback fires when the flag is on and the history is empty",
  visitOrderFallback(true, 0) === true
);
check("the fallback stays quiet when history was read", visitOrderFallback(true, 36) === false);
check(
  "the fallback stays quiet when the order was turned off",
  visitOrderFallback(false, 0) === false
);

const bambooBlock = Array.from({ length: 600 }, (_, i) => ({
  id: `bamboo-${i}`,
  type: "bamboohr",
}));
const bambooPromotion = promoteNeverVisited(bambooBlock, new Map());
check(
  "600 never-visited bamboo boards are capped to what the budget affords",
  bambooPromotion.promoted.length === 54
);
check(
  "and the rest are deferred, not dropped",
  bambooPromotion.promoted.length + bambooPromotion.deferred.length === 600
);
check(
  "600 bamboo boards clear over 12 visits, not one",
  Math.ceil(600 / bambooPromotion.promoted.length) === 12
);

const kekaBlock = Array.from({ length: 446 }, (_, i) => ({ id: `keka-${i}`, type: "keka" }));
const kekaPromotion = promoteNeverVisited(kekaBlock, new Map());
check("446 never-visited keka boards all fit in one visit", kekaPromotion.promoted.length === 446);

console.log(
  `\n${checks} checks passed. History window: ${VISIT_HISTORY_RUNS} runs. Flag: ${INGEST_VISIT_ORDER_FLAG}.`
);

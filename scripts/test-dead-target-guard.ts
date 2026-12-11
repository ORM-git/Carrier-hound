/**
 * The dead-target guard: an enabled target that keeps failing its fetch is a failure, not a warning.
 * Run: npx tsx scripts/test-dead-target-guard.ts
 */
import { findDeadEnabledTargets, findNewDeadTargets, DEAD_TARGET_MIN_FAILURES } from "./lib/dead-targets";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

const targets = [
  { id: "greenhouse-liberate", type: "greenhouse", target: "liberate", enabled: true },
  { id: "greenhouse-exadel", type: "greenhouse", target: "externaljobboards", enabled: true },
  { id: "ashby-dapster", type: "ashby", target: "Dapster", enabled: true },
  { id: "greenhouse-retired", type: "greenhouse", target: "retired", enabled: false },
  { id: "ashby-fine", type: "ashby", target: "fine", enabled: true },
];

const ev = (source: string, board: string, reason: string, at: string) => ({
  source, board, completeness_reason: reason, created_at: at,
});

// The three that were found by hand, failing on every fetch.
const dead = findDeadEnabledTargets(
  [
    ev("greenhouse", "liberate", "page_error", "2026-12-10T23:36:36Z"),
    ev("greenhouse", "liberate", "page_error", "2026-12-10T15:24:39Z"),
    ev("greenhouse", "externaljobboards", "page_error", "2026-12-10T23:30:28Z"),
    ev("greenhouse", "externaljobboards", "page_error", "2026-12-10T15:19:43Z"),
    ev("ashby", "Dapster", "page_error", "2026-12-10T23:04:25Z"),
    ev("ashby", "Dapster", "page_error", "2026-12-10T14:55:11Z"),
  ],
  targets
);
check("all three dead targets are reported", dead.map((d) => d.id).sort().join(",") === "ashby-dapster,greenhouse-exadel,greenhouse-liberate");
check("the board token is kept as the target, not lowercased", dead.some((d) => d.id === "ashby-dapster" && d.board === "Dapster"));
check("failures are counted", dead.find((d) => d.id === "greenhouse-liberate")?.failures === 2);
check("the latest failure time is reported", dead.find((d) => d.id === "greenhouse-liberate")?.lastFailureAt === "2026-12-10T23:36:36Z");

// A disabled target is the fix, so it must not be reported.
check(
  "a disabled target is not reported",
  findDeadEnabledTargets(
    [ev("greenhouse", "retired", "page_error", "2026-12-10T23:00:00Z"), ev("greenhouse", "retired", "page_error", "2026-12-10T15:00:00Z")],
    targets
  ).length === 0
);

// One failure is a blip.
check(
  "a single failure is not a dead target",
  findDeadEnabledTargets([ev("ashby", "fine", "page_error", "2026-12-10T23:00:00Z")], targets).length === 0
);

// Healthy fetches are not evidence of failure, whatever else is in the window.
check(
  "healthy fetches never flag",
  findDeadEnabledTargets(
    [ev("ashby", "fine", "total_unknown", "2026-12-10T23:00:00Z"), ev("ashby", "fine", "complete", "2026-12-10T15:00:00Z")],
    targets
  ).length === 0
);

// A board that is failing but is not in the schedule is not our target list's problem.
check(
  "an unknown board is ignored",
  findDeadEnabledTargets(
    [ev("greenhouse", "not-in-config", "page_error", "2026-12-10T23:00:00Z"), ev("greenhouse", "not-in-config", "page_error", "2026-12-10T15:00:00Z")],
    targets
  ).length === 0
);

// Matching is case-insensitive on both sides: config says Dapster, the evidence may say dapster.
check(
  "matching ignores case",
  findDeadEnabledTargets(
    [ev("ASHBY", "dapster", "page_error", "2026-12-10T23:00:00Z"), ev("ashby", "DAPSTER", "page_error", "2026-12-10T15:00:00Z")],
    targets
  ).map((d) => d.id).join(",") === "ashby-dapster"
);

// The baseline is what was already dead when the guard landed; only new ones fail the gate.
check(
  "a baseline entry is not a new failure",
  findNewDeadTargets(dead, ["greenhouse-liberate", "greenhouse-exadel", "ashby-dapster"]).length === 0
);
check(
  "a target outside the baseline is new",
  findNewDeadTargets(dead, ["greenhouse-liberate"]).map((d) => d.id).sort().join(",") === "ashby-dapster,greenhouse-exadel"
);
check("an empty baseline reports everything", findNewDeadTargets(dead, []).length === 3);

check("the threshold is two failures", DEAD_TARGET_MIN_FAILURES === 2);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

/**
 * The dead-target guard: an enabled target that keeps failing its fetch is a failure, not a warning.
 * Run: npx tsx scripts/test-dead-target-guard.ts
 */
import { findDeadEnabledTargets, findNewDeadTargets, DEAD_TARGET_MIN_FAILURES } from "./lib/dead-targets";
import {
  classifyProbeStatus,
  deadFromProbe,
  probeTargets,
  probeUrlFor,
  type Probe,
} from "./lib/dead-target-probe";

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

// --- the probe: a persistent failure is not a dead target until the provider says the board is gone.

check(
  "a 404 is dead",
  classifyProbeStatus(404) === "dead"
);
check("a 410 is dead", classifyProbeStatus(410) === "dead");
check("a 200 is alive", classifyProbeStatus(200) === "alive");
check("a 403 is alive, not dead", classifyProbeStatus(403) === "alive");
check("a 429 is alive, not dead", classifyProbeStatus(429) === "alive");
check("a 500 is alive, not dead", classifyProbeStatus(500) === "alive");
check("a timeout is unknown, never dead", classifyProbeStatus(null) === "unknown");
check("a nonsense status is unknown, never dead", classifyProbeStatus(0) === "unknown");

check(
  "the greenhouse probe hits the board API",
  probeUrlFor("greenhouse", "liberate") === "https://boards-api.greenhouse.io/v1/boards/liberate/jobs?content=false"
);
check(
  "the ashby probe keeps the board token's case",
  probeUrlFor("ashby", "Dapster") === "https://api.ashbyhq.com/posting-api/job-board/Dapster"
);
check(
  "the smartrecruiters probe asks for one posting, not the board",
  probeUrlFor("smartrecruiters", "Swiggy") === "https://api.smartrecruiters.com/v1/companies/Swiggy/postings?limit=1&offset=0"
);
check("a type with no known endpoint shape is never probed", probeUrlFor("htmllist", "some-site") === null);
check("an empty target is never probed", probeUrlFor("greenhouse", "  ") === null);

async function probeChecks(): Promise<void> {
  // The 141 SmartRecruiters boards that timed out at 60s: the probe answers 200, so they stay out of the alert.
  const failingBoards = [
    { id: "sr-apex", type: "smartrecruiters", target: "ApexCleanEnergy" },
    { id: "gh-liberate", type: "greenhouse", target: "liberate" },
    { id: "ashby-dapster", type: "ashby", target: "Dapster" },
    { id: "html-unknown", type: "htmllist", target: "some-site" },
  ];
  const scriptedProbe: Probe = async (url) => {
    if (url.includes("ApexCleanEnergy")) return 200;
    if (url.includes("liberate")) return 404;
    if (url.includes("Dapster")) return 410;
    return null;
  };

  const results = await probeTargets(failingBoards, scriptedProbe, { concurrency: 2 });
  check("every failing board is probed once", results.length === 4);
  check("probe results keep the input order", results.map((r) => r.subject.id).join(",") === "sr-apex,gh-liberate,ashby-dapster,html-unknown");
  check(
    "a slow board that answers is not dead",
    results.find((r) => r.subject.id === "sr-apex")?.outcome === "alive"
  );
  check(
    "a 404 board is dead",
    results.find((r) => r.subject.id === "gh-liberate")?.outcome === "dead"
  );
  check(
    "a 410 board is dead",
    results.find((r) => r.subject.id === "ashby-dapster")?.outcome === "dead"
  );
  check(
    "an unknown type is unknown and never fetched",
    results.find((r) => r.subject.id === "html-unknown")?.outcome === "unknown" &&
      results.find((r) => r.subject.id === "html-unknown")?.status === null
  );
  check(
    "only the gone boards are returned for the alert",
    deadFromProbe(results).map((s) => s.id).sort().join(",") === "ashby-dapster,gh-liberate"
  );

  // A probe that never gets an answer must not turn a board dead.
  const timeouts = await probeTargets([{ id: "slow", type: "greenhouse", target: "slowco" }], async () => null);
  check("a probe timeout is unknown, not dead", timeouts[0].outcome === "unknown");
  check("a probe timeout yields no dead targets", deadFromProbe(timeouts).length === 0);
}

probeChecks()
  .then(() => {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });

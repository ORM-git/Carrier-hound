/**
 * The dead-target guard: an enabled target that keeps failing its fetch is a failure, not a warning.
 * Run: npx tsx scripts/test-dead-target-guard.ts
 */
import {
  annotationLine,
  deadTargetAnnotations,
  findDeadEnabledTargets,
  findNewDeadTargets,
  staleBaselineEntries,
  DEAD_TARGET_MIN_ATTEMPTS,
} from "./lib/dead-targets";
import {
  classifyProbe,
  classifyProbeStatus,
  deadFromProbe,
  probeBodyIsEmpty,
  probeTargets,
  probeUrlFor,
  statusFromPoliteError,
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

// A row whose reason is null is not a refusal. The set change makes the membership test type-clean;
// this cell proves it did not also make a null count as a failure.
const nullReason = findDeadEnabledTargets(
  [
    { source: "ashby", board: "fine", completeness_reason: null as unknown as string, created_at: "2026-12-10T23:00:00Z" },
    { source: "ashby", board: "fine", completeness_reason: null as unknown as string, created_at: "2026-12-10T15:00:00Z" },
    { source: "ashby", board: "fine", completeness_reason: null as unknown as string, created_at: "2026-12-10T07:00:00Z" },
  ],
  targets
);
check("a null reason is not a failed read", nullReason.length === 0);

// A refused board is a failing board. The Python lane records a measured 429 as page_rate_limited
// with zero mapped jobs; before this guard imported the shared list it dropped those rows silently,
// so a board refused on every fetch for a day looked alive. Two rows, no success, one dead target.
const rateLimited = findDeadEnabledTargets(
  [
    ev("ashby", "fine", "page_rate_limited", "2026-12-10T23:00:00Z"),
    ev("ashby", "fine", "page_rate_limited", "2026-12-10T15:00:00Z"),
    ev("ashby", "fine", "page_rate_limited", "2026-12-10T07:00:00Z"),
  ],
  targets
);
check(
  "a board refused on every fetch is flagged",
  rateLimited.length === 1 && rateLimited[0].id === "ashby-fine" && rateLimited[0].failures === 3
);
check(
  "one refusal is not yet a record",
  findDeadEnabledTargets([ev("ashby", "fine", "page_rate_limited", "2026-12-10T23:00:00Z")], targets).length === 0
);
// The rule is a rate, so one success in the window means the target works and must not be flagged.
check(
  "one success among the attempts means it is not flagged",
  findDeadEnabledTargets(
    [
      ev("ashby", "fine", "page_error", "2026-12-10T23:00:00Z"),
      ev("ashby", "fine", "page_error", "2026-12-10T15:00:00Z"),
      ev("ashby", "fine", "total_unknown", "2026-12-10T07:00:00Z"),
    ],
    targets
  ).length === 0
);

// The three that were found by hand, failing on every fetch.
const dead = findDeadEnabledTargets(
  [
    ev("greenhouse", "liberate", "page_error", "2026-12-10T23:36:36Z"),
    ev("greenhouse", "liberate", "page_error", "2026-12-10T15:24:39Z"),
    ev("greenhouse", "liberate", "page_error", "2026-12-10T07:12:00Z"),
    ev("greenhouse", "externaljobboards", "page_error", "2026-12-10T23:30:28Z"),
    ev("greenhouse", "externaljobboards", "page_error", "2026-12-10T15:19:43Z"),
    ev("greenhouse", "externaljobboards", "page_error", "2026-12-10T06:40:00Z"),
    ev("ashby", "Dapster", "page_error", "2026-12-10T23:04:25Z"),
    ev("ashby", "Dapster", "page_error", "2026-12-10T14:55:11Z"),
    ev("ashby", "Dapster", "page_error", "2026-12-10T06:05:00Z"),
  ],
  targets
);
check("all three dead targets are reported", dead.map((d) => d.id).sort().join(",") === "ashby-dapster,greenhouse-exadel,greenhouse-liberate");
check("the board token is kept as the target, not lowercased", dead.some((d) => d.id === "ashby-dapster" && d.board === "Dapster"));
check("failures are counted", dead.find((d) => d.id === "greenhouse-liberate")?.failures === 3);
check("the latest failure time is reported", dead.find((d) => d.id === "greenhouse-liberate")?.lastFailureAt === "2026-12-10T23:36:36Z");

// A disabled target is the fix, so it must not be reported.
check(
  "a disabled target is not reported",
  findDeadEnabledTargets(
    [
      ev("greenhouse", "retired", "page_error", "2026-12-10T23:00:00Z"),
      ev("greenhouse", "retired", "page_error", "2026-12-10T15:00:00Z"),
      ev("greenhouse", "retired", "page_error", "2026-12-10T07:00:00Z"),
    ],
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
    [
      ev("ASHBY", "dapster", "page_error", "2026-12-10T23:00:00Z"),
      ev("ashby", "DAPSTER", "page_error", "2026-12-10T15:00:00Z"),
      ev("ASHBY", "DAPSTER", "page_error", "2026-12-10T07:00:00Z"),
    ],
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

check("the threshold is three attempts, all failed", DEAD_TARGET_MIN_ATTEMPTS === 3);

// --- the probe: a persistent failure is not a dead target until the provider says the board is gone.

check(
  "a 404 is dead",
  classifyProbeStatus(404) === "dead"
);
check("a 410 is dead", classifyProbeStatus(410) === "dead");
check("a 200 is alive", classifyProbeStatus(200) === "alive");
// Rewritten 21 Dec: a 403 is the Rippling bot challenge, and calling it "alive" said a board was fine when nothing had
// been read. It is neither dead nor alive, and the gate now names it separately instead of counting it as a new failure.
check("a 403 is blocked, not dead and not alive", classifyProbeStatus(403) === "blocked");
check("a 429 is blocked, not dead and not alive", classifyProbeStatus(429) === "blocked");
check("a 500 is alive, not dead", classifyProbeStatus(500) === "alive");
check("a timeout is unknown, never dead", classifyProbeStatus(null) === "unknown");
check("a nonsense status is unknown, never dead", classifyProbeStatus(0) === "unknown");

// 52 of the 60 targets the gate could not look at on 21 Dec were Rippling boards, which is why the type has an endpoint now.
check(
  "a rippling board has a probe endpoint",
  probeUrlFor("rippling", "acme") === "https://api.rippling.com/platform/api/ats/v1/board/acme/jobs"
);
check("a rippling 404 is dead", classifyProbe("rippling", 404, null) === "dead");
check("a rippling 403 is blocked, never dead", classifyProbe("rippling", 403, null) === "blocked");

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
    if (url.includes("ApexCleanEnergy")) return { status: 200, body: { totalFound: 15 } };
    if (url.includes("liberate")) return { status: 404, body: null };
    if (url.includes("Dapster")) return { status: 410, body: null };
    return { status: null, body: null };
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

  // The wire between the two ends, which nothing pinned before (21 Dec): a challenge goes IN through probeTargets and comes
  // OUT with nothing for the alert. The classifier and deadFromProbe were each tested; the path between them was not, so
  // "a challenge never fails a run" was true of the parts and not yet true of the code. The run's exit rule is
  // `newDead.length > 0`, so an empty deadFromProbe is what keeps exit 1 off.
  const challenged = await probeTargets(
    [
      { id: "rippling-blocked", type: "rippling", target: "acme" },
      { id: "gh-blocked", type: "greenhouse", target: "challenged" },
      { id: "gh-gone", type: "greenhouse", target: "gone" },
    ],
    async (url) => {
      if (url.includes("acme") || url.includes("challenged")) return { status: 403, body: null };
      return { status: 404, body: null };
    }
  );
  check(
    "a 403 through the probe is blocked, not dead",
    challenged.find((r) => r.subject.id === "rippling-blocked")?.outcome === "blocked" &&
      challenged.find((r) => r.subject.id === "gh-blocked")?.outcome === "blocked"
  );
  check(
    "a challenge yields no dead targets, so the gate does not exit 1 for it",
    deadFromProbe(challenged).map((s) => s.id).join(",") === "gh-gone"
  );

  // A probe that never gets an answer must not turn a board dead.
  const timeouts = await probeTargets([{ id: "slow", type: "greenhouse", target: "slowco" }], async () => ({ status: null, body: null }));
  check("a probe timeout is unknown, not dead", timeouts[0].outcome === "unknown");
  check("a probe timeout yields no dead targets", deadFromProbe(timeouts).length === 0);

  // A vendor that answers 200 for a board that does not exist must not be called alive.
  check("a smartrecruiters 200 with totalFound 0 is unknown, not alive", classifyProbe("smartrecruiters", 200, { totalFound: 0, content: [] }) === "unknown");
  check("a smartrecruiters 200 with postings is alive", classifyProbe("smartrecruiters", 200, { totalFound: 15 }) === "alive");
  check("a smartrecruiters 200 with an unreadable body is unknown", classifyProbe("smartrecruiters", 200, null) === "unknown");
  check("a smartrecruiters 404 is still dead", classifyProbe("smartrecruiters", 404, null) === "dead");
  check("another vendor's 200 is alive without reading its body", classifyProbe("greenhouse", 200, null) === "alive");
  check("an empty-body rule does not apply to other vendors", probeBodyIsEmpty("greenhouse", { totalFound: 0 }) === false);
  check("a smartrecruiters body with an empty content list is empty", probeBodyIsEmpty("smartrecruiters", { content: [] }) === true);
  check("a smartrecruiters body with postings is not empty", probeBodyIsEmpty("smartrecruiters", { content: [{ id: "1" }] }) === false);

  // politeFetch throws instead of returning a 404, so the status is recovered from its message.
  check("a polite 404 is recovered as 404", statusFromPoliteError(new Error("HTTP error 404 (Not Found) for https://x")) === 404);
  check("a polite 429 is recovered as 429", statusFromPoliteError(new Error("HTTP error 429 (Too Many Requests) for https://x")) === 429);
  check("a robots.txt refusal is not a status", statusFromPoliteError(new Error("Access disallowed by robots.txt: https://x")) === null);
  check("a timeout is not a status", statusFromPoliteError(new Error("The operation was aborted")) === null);

  // The names reach the run's annotation list, one line per target: the reader cannot open the step log.
  const goneTargets = [
    { id: "greenhouse-newco", source: "greenhouse", board: "newco", failures: 3, lastFailureAt: "2026-12-16T09:00:00Z" },
    { id: "ashby-known", source: "ashby", board: "known", failures: 2, lastFailureAt: "2026-12-16T08:00:00Z" },
  ];
  const annotations = deadTargetAnnotations(goneTargets, [goneTargets[0]]);
  check("one annotation per dead target", annotations.length === 2);
  check("a newly dead target is an error annotation", annotations[0].level === "error" && annotations[0].message.includes("greenhouse-newco"));
  check("a baseline entry that is still gone is a warning annotation", annotations[1].level === "warning" && annotations[1].message.includes("ashby-known"));
  check("the annotation line carries the workflow command", annotationLine(annotations[0]).startsWith("::error::[DEAD-TARGET-ALERT] enabled target that failed on every attempt: greenhouse-newco"));
  check("a percent in a board id is escaped", annotationLine({ level: "warning", message: "100% gone" }) === "::warning::100%25 gone");
  check("a newline in a board id cannot end the annotation", annotationLine({ level: "error", message: "a\nb" }) === "::error::a%0Ab");
  check("nothing dead means no annotations", deadTargetAnnotations([], []).length === 0);

  // A baseline entry that stopped failing is stale: it would silence that board if it broke again.
  const stillFailing = [{ id: "gh-liberate", source: "greenhouse", board: "liberate", failures: 4, lastFailureAt: "2026-12-11T00:00:00Z" }];
  check("a baseline entry still failing is not stale", staleBaselineEntries(["gh-liberate"], stillFailing).length === 0);
  check("a baseline entry that stopped failing is stale", staleBaselineEntries(["gh-liberate", "gh-recovered"], stillFailing).join(",") === "gh-recovered");
  check("an empty baseline has nothing stale", staleBaselineEntries([], stillFailing).length === 0);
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

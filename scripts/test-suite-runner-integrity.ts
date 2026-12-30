/**
 * Integrity checks for scripts/suite-runner.ts (regression guard for the
 * rpc-retry misplacement found 2026-11-06, where a suite object was merged
 * into TEST_PROJECT_ALLOWLIST and the suite silently never ran).
 * Run: npx tsx scripts/test-suite-runner-integrity.ts
 */
import * as fs from "fs";

const { SUITES, TEST_PROJECT_ALLOWLIST } = require("./suite-runner.ts");

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

// 1. The allowlist holds project-ref strings only - never suite objects.
check(
  "TEST_PROJECT_ALLOWLIST contains only strings",
  Array.isArray(TEST_PROJECT_ALLOWLIST) &&
    TEST_PROJECT_ALLOWLIST.every((e: unknown) => typeof e === "string")
);

// 2. Every registered suite name maps to a script file that exists.
const missing = (SUITES as { name: string }[])
  .map((s) => s.name.split(" ")[0])
  .filter((p) => !fs.existsSync(p));
check("every registered suite script exists", missing.length === 0);
if (missing.length > 0) console.log("  missing:", missing.join(", "));

// 3. The rpc-retry suite is actually registered in SUITES.
check(
  "rpc-retry suite registered in SUITES",
  (SUITES as { name: string }[]).some((s) => s.name.startsWith("scripts/test-rpc-retry.ts"))
);

// 4. The apply-link checker suite is registered and classified offline (runs under deny-network).
check(
  "apply-link checker suite registered as offline",
  (SUITES as { name: string; classification?: string }[]).some(
    (s) => s.name === "scripts/test-apply-link-checker.ts" && s.classification === "offline"
  )
);

// 5. A failed suite's cells reach the shard summary (30 Dec 2026). Before this, a shard printed "1 failed" with the
//    suite named and nothing else, and naming the failing cell took the job log plus a local re-run - four times in one
//    night. The extractor is fed the real output shape a suite prints, and the summary is built from what it returns.
const { failingCells } = require("./lib/test-guard.cjs");
const { shardSummaryLine } = require("./suite-runner.ts");

const realOutput = [
  "PASS doc defines the PII class",
  "FAIL doc names every migrated table (87 found)",
  "  missing: job_locations, job_field_provenance",
  "PASS doc covers the jobs table (created outside migrations)",
  "",
  "7 passed, 1 failed",
].join("\n");
const cells = failingCells(realOutput);
check("the failing cell is named", cells.length === 1 && cells[0].startsWith("doc names every migrated table"));
check("the cell carries its detail line", cells[0] === "doc names every migrated table (87 found): missing: job_locations, job_field_provenance");
check("a PASS line is not read as a cell", !cells.some((c: string) => c.startsWith("doc defines")));

// The runner's own line must not be read as a cell: it carries the marker before the word.
check(
  "the runner's own FAIL line is not a cell",
  failingCells("❌ [FAIL]    scripts/test-data-classification.ts (0.47s) — exit code 1").length === 0
);
check("a suite with no named cell yields none", failingCells("boom\nexit 1").length === 0);
check(
  "cells are bounded",
  failingCells(["FAIL a", "FAIL b", "FAIL c", "FAIL d"].join("\n"), 2).length === 2
);

const line = shardSummaryLine(
  { index: 2, total: 3 },
  {
    passed: 133,
    failed: 1,
    skipped: 0,
    blocked: 5,
    blockedOffline: 0,
    skippedSuites: [],
    blockedSuites: [],
    failedSuites: [{ name: "scripts/test-data-classification.ts", cells }],
  }
);
check("the summary names the failing suite", line.includes("scripts/test-data-classification.ts"));
check("the summary names the failing cell", line.includes("doc names every migrated table"));
check("the summary keeps its counts", line.startsWith("SHARD 2/3 SUMMARY: 133 passed, 1 failed (") && line.endsWith("0 skipped, 5 blocked (0 of them offline)"));

// A suite that failed without naming a cell still appears, so nothing fails invisibly.
const bare = shardSummaryLine(
  { index: 1, total: 3 },
  { passed: 0, failed: 1, skipped: 0, blocked: 0, blockedOffline: 0, skippedSuites: [], blockedSuites: [], failedSuites: [{ name: "scripts/silent.ts", cells: [] }] }
);
check("a cell-less failure is still named", bare.includes("(scripts/silent.ts)"));

// 5b. The link itself: a suite that fails is carried into the summary as a failed suite WITH its cells. The cells
//     extractor and the summary builder are checked above; this runs a real failing suite through the runner, so
//     deleting the line that records it reds here rather than passing quietly (30 Dec 2026).
const { executeSuiteList } = require("./lib/test-guard.cjs");
const fakeRun = executeSuiteList(
  [
    {
      name: "fake/failing-cell.ts",
      command: "printf 'FAIL the cell name\\n  detail: two rows missing\\n'; exit 1",
      classification: "offline",
    },
  ],
  { allowlist: [], customDenied: [], quiet: true, env: {} }
);
check("a failing suite is counted", fakeRun.failed === 1);
check("the failing suite is recorded with its name", (fakeRun.failedSuites ?? []).length === 1 && fakeRun.failedSuites[0].name === "fake/failing-cell.ts");
check(
  "the recorded suite carries its cell and detail",
  (fakeRun.failedSuites ?? [])[0]?.cells?.[0] === "the cell name: detail: two rows missing"
);
check(
  "the shard summary of that run names it",
  shardSummaryLine({ index: 2, total: 3 }, fakeRun).includes("fake/failing-cell.ts - the cell name")
);

// 6. A migrations-only diff must not skip the shard that reads migrations (30 Dec 2026). The check evaluates the
//    regex ci.yml actually declares rather than grepping for a substring, so it holds for any spelling of the pattern
//    and reds if the pattern stops covering migrations - which is how #4244's two undocumented tables reached main.
const ciYml = fs.readFileSync(".github/workflows/ci.yml", "utf8");
const scriptsFlag = ciYml.match(/^\s*flag scripts '([^']+)'/m);
check("ci.yml declares the scripts flag", Boolean(scriptsFlag));
if (scriptsFlag) {
  const scriptsRe = new RegExp(scriptsFlag[1]);
  check(
    "a migrations-only diff counts as scripts",
    scriptsRe.test("supabase/migrations/20261230c_undeclared_tables.sql")
  );
  check("a scripts diff still counts", scriptsRe.test("scripts/test-data-classification.ts"));
  check(
    "the classification doc counts as scripts, because a suite in shard 2 reads it",
    scriptsRe.test("docs/data-classification.md")
  );
  check("another doc does not count as scripts", !scriptsRe.test("docs/schema-drift-baseline.md"));
  check("a src-only diff does not count as scripts", !scriptsRe.test("src/app/api/jobs/recommended/route.ts"));
}
// 6b. The same hole one layer over: the vitest shards read supabase files, so a supabase-only diff must not skip them.
const srcFlag = ciYml.match(/^\s*flag src\s+'([^']+)'/m);
check("ci.yml declares the src flag", Boolean(srcFlag));
if (srcFlag) {
  const srcRe = new RegExp(srcFlag[1]);
  check("a schema-file diff counts as src", srcRe.test("supabase/scripts/view-reconciliation.sql"));
  check("a migration diff counts as src", srcRe.test("supabase/migrations/20261230c_undeclared_tables.sql"));
  check("a src diff still counts", srcRe.test("src/lib/__tests__/viewReconciliation.test.ts"));
  check("a docs-only diff does not count as src", !srcRe.test("docs/data-classification.md"));
}
const unitShard1 = ciYml.slice(ciYml.indexOf("\n  unit-tests-1:"));
check(
  "the vitest shards are still gated on the src output",
  unitShard1.slice(0, unitShard1.indexOf("\n  unit-tests-2:")).includes("if: needs.changes.outputs.src == 'true'")
);

const shard2 = ciYml.slice(ciYml.indexOf("\n  script-suites-2:"));
const shard2Block = shard2.slice(0, shard2.indexOf("\n  script-suites-export:"));
check(
  "shard 2 is still gated on the scripts output",
  shard2Block.includes("if: needs.changes.outputs.scripts == 'true'")
);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

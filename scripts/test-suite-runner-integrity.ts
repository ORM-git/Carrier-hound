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

// 5. A failing script's own sentence reaches the shard log, not only the last five lines (29 Dec 2026).
// The shard printed `actual: false, expected: true` and nothing else, because Node prints an AssertionError's object
// after its message and the runner kept only the tail. This runs the real runner against a child that fails the same
// way and reads what it printed.
{
  const { executeSuiteList } = require("./lib/test-guard.cjs");
  const written: string[] = [];
  const realError = console.error;
  const realLog = console.log;
  console.error = (...args: unknown[]) => { written.push(args.map(String).join(" ")); };
  console.log = () => {};
  try {
    executeSuiteList(
      [{
        name: "scripts/fixture-assertion-failure.ts",
        // Shaped like a real failure: the sentence first, then enough stack frames that the last five lines no longer
        // contain it - which is exactly the shape that lost the reason in the shard.
        command: `node -e "console.log('AssertionError [ERR_ASSERTION]: Server HTML must render AppTopBar'); for (let i = 0; i < 8; i++) console.log('    at frame' + i); console.log('  actual: false'); console.log(' expected: true'); process.exit(1)"`,
        classification: "offline",
      }],
      { allowlist: [], customDenied: [] }
    );
  } finally {
    console.error = realError;
    console.log = realLog;
  }
  const printed = written.join("\n");
  check(
    "a failing suite's assertion sentence reaches the log",
    printed.includes("Server HTML must render AppTopBar")
  );
  // The control: the tail is still there, so the head was added rather than replacing what a reader already had.
  check("and the tail it printed before is still printed", printed.includes("expected: true"));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

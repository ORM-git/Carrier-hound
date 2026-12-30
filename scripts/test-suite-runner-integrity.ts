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

// 5. `src` must cover every directory the vitest shards read, derived from the glob rather than remembered.
//
// Three times today a diff under a directory the flag missed skipped both vitest shards, and the cell that reads that
// directory never ran on the change that broke it: supabase/ (#4244 left main red on a cell no card behind it could
// have caused), workers/ (#4257's assertion that deploy-drift is on the worker's list lives in
// workers/ingest-ts-trigger/test/index.test.ts, so a workers-only diff skipped the cell guarding it) and netlify/
// (functions twinned by route tests under src/). So this reads vitest.config.ts, takes the top-level root of every
// `include` glob, and requires the declared src pattern to match a path under each one. A new root in the config
// without the flag covering it reds here - the property a hand-maintained list beside a glob cannot have.
const ciYml = fs.readFileSync(".github/workflows/ci.yml", "utf8");
const vitestConfig = fs.readFileSync("vitest.config.ts", "utf8");
const includeBlock = vitestConfig.match(/include:\s*\[([^\]]+)\]/);
check("vitest.config.ts declares its include globs", Boolean(includeBlock));
const includeGlobs = includeBlock ? [...includeBlock[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];
check("the include globs were read", includeGlobs.length >= 2);
const roots = [...new Set(includeGlobs.map((g) => g.split("/")[0]).filter((r) => r && !r.includes("*")))];
check(
  "every include glob starts with a plain top-level directory",
  includeGlobs.length > 0 && includeGlobs.every((g) => {
    const root = g.split("/")[0];
    return Boolean(root) && !root.includes("*");
  })
);

const srcFlag = ciYml.match(/^\s*flag src\s+'([^']+)'/m);
check("ci.yml declares the src flag", Boolean(srcFlag));
if (srcFlag) {
  const srcRe = new RegExp(srcFlag[1]);
  for (const root of roots) {
    check(`a diff under ${root}/ counts as src, because vitest reads it`, srcRe.test(`${root}/some/file.test.ts`));
  }
  check("a schema-file diff counts as src", srcRe.test("supabase/scripts/view-reconciliation.sql"));
  check("a netlify function diff counts as src", srcRe.test("netlify/functions/jobs-top10.ts"));
  check("a src diff still counts", srcRe.test("src/lib/__tests__/viewReconciliation.test.ts"));
  check("a docs-only diff does not count as src", !srcRe.test("docs/data-classification.md"));
  // 30 Dec 2026: reversed on purpose. It used to assert that a scripts-only diff does NOT count as src, which was
  // true and was the hole: scripts/cleanup.ts is imported by sixteen suites in src/lib/__tests__/, so a scripts-only
  // diff skipped both vitest shards and every one of those sixteen sat out a change to the file they test (#4254).
  check("a scripts-only diff counts as src", srcRe.test("scripts/cleanup.ts"));
}
const unitShard1 = ciYml.slice(ciYml.indexOf("\n  unit-tests-1:"));
check(
  "the vitest shards are still gated on the src output",
  unitShard1.slice(0, unitShard1.indexOf("\n  unit-tests-2:")).includes("if: needs.changes.outputs.src == 'true'")
);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

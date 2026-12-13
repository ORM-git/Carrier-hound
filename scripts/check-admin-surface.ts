/**
 * scripts/check-admin-surface.ts
 *
 * One command for the guards every admin route has to satisfy.
 *
 * Why this exists: adding /api/admin/jobs/moderation cost a CI cycle to learn six things that are all runnable
 * locally in under a minute - the OpenAPI spec, the cache-posture catalog and doc, the mass-assignment guard, the
 * admin MFA posture, the client-schema coverage doc, and the lifecycle audit. None of them was a behaviour bug; each
 * was a shape the route should have had. Six things a person has to remember are six things that get forgotten, so
 * they are one command now: `npm run check:admin-surface`.
 *
 * It runs each guard as its own process, so a guard that exits non-zero on an assertion prints its own message, and
 * the summary at the end names which ones failed without hiding the detail above it.
 */
import { spawnSync } from "node:child_process";

interface Guard {
  name: string;
  script: string;
  /** What the guard is protecting, shown in the summary so a failure is actionable without opening the script. */
  protects: string;
}

const GUARDS: Guard[] = [
  {
    name: "admin MFA posture",
    script: "scripts/test-admin-mfa-posture.ts",
    protects: "every admin route calls verifyAdminSession directly; the second factor stays off and no code enforces it",
  },
  {
    name: "cache posture",
    script: "scripts/test-cache-posture.ts",
    protects: "every route is in BASELINE_CACHE_CATALOG and docs/cache-posture.md, and sends the Cache-Control it claims",
  },
  {
    name: "openapi spec",
    script: "scripts/test-openapi-spec.ts",
    protects: "every route is documented in docs/openapi.yaml",
  },
  {
    name: "mass assignment",
    script: "scripts/test-mass-assignment-variable-writes.ts",
    protects: "no route hands a variable to a DB write, so a request body cannot become a column write",
  },
  {
    name: "client schema coverage",
    script: "scripts/test-client-schema-coverage.ts",
    protects: "every module under src/lib/api/ is documented in docs/client-schema-validation.md",
  },
  {
    name: "config drift",
    script: "scripts/check-config-drift.ts",
    protects: "package.json and the other pinned config files changed only with a deliberate baseline update",
  },
  {
    name: "lifecycle cleanup",
    script: "scripts/test-lifecycle-cleanup.ts",
    protects: "listeners and timers registered in an effect are paired with their removal",
  },
];

function runCommand(command: string, args: string[]): { ok: boolean; output: string } {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 180_000 });
  const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
  return { ok: result.status === 0, output };
}

function run(guard: Guard): { ok: boolean; output: string } {
  return runCommand("npx", ["tsx", guard.script]);
}

/**
 * Prove the harness can still see a failure before trusting a green run: a checker that always prints PASS looks
 * exactly like a codebase that always passes. Same reason `check:admin-bundle --self-test` exists.
 */
function selfTest(): number {
  const failed = runCommand("node", ["-e", "process.exit(1)"]);
  const passed = runCommand("node", ["-e", "process.exit(0)"]);
  const detectsFailure = failed.ok === false;
  const detectsSuccess = passed.ok === true;
  console.log(`self-test: a failing command is reported as a failure: ${detectsFailure ? "yes" : "NO"}`);
  console.log(`self-test: a passing command is reported as a pass: ${detectsSuccess ? "yes" : "NO"}`);
  return detectsFailure && detectsSuccess ? 0 : 1;
}

function main(): void {
  if (process.argv.includes("--self-test")) {
    process.exitCode = selfTest();
    return;
  }

  console.log("================================================================================");
  console.log("ADMIN SURFACE GUARDS: everything a new admin route has to satisfy, in one command");
  console.log("================================================================================\n");

  const failures: Array<{ guard: Guard; output: string }> = [];

  for (const guard of GUARDS) {
    process.stdout.write(`${guard.name.padEnd(24)} `);
    const { ok, output } = run(guard);
    console.log(ok ? "PASS" : "FAIL");
    if (!ok) failures.push({ guard, output });
  }

  console.log("");

  if (failures.length === 0) {
    console.log(`${GUARDS.length}/${GUARDS.length} admin surface guards passed.`);
    return;
  }

  for (const { guard, output } of failures) {
    console.log("--------------------------------------------------------------------------------");
    console.log(`FAILED: ${guard.name} (${guard.script})`);
    console.log(`  what it protects: ${guard.protects}`);
    // The tail is where the assertion lives; the head is the banner every guard prints.
    const lines = output.split("\n").filter((line) => line.trim().length > 0);
    for (const line of lines.slice(-12)) console.log(`  ${line}`);
    console.log("");
  }

  console.log(`${failures.length} of ${GUARDS.length} admin surface guards failed: ${failures.map((f) => f.guard.name).join(", ")}`);
  process.exitCode = 1;
}

main();

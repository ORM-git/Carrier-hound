import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const isNegativeControl = process.argv.includes("--negative-control");

function runNegativeControlSubprocess() {
  const res = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/test-landing-job-hub-stats.ts", "--negative-control"],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.notStrictEqual(res.status, 0, "Negative control must exit non-zero");
  console.log("  [PASS-LOCAL] Negative control '--negative-control' exited non-zero as expected");
}

async function runTests() {
  console.log("       LANDING HERO STATS (owner HTML v2) VERIFICATION SUITE                    ");
  if (isNegativeControl) {
    assert.strictEqual("intentional_failure", "must_fail");
    return;
  }
  runNegativeControlSubprocess();

  const pagePath = path.resolve(ROOT, "src", "app", "page.tsx");
  const pageSrc = fs.readFileSync(pagePath, "utf8");

  console.log("Test 1: hero stats strip, owner HTML v2 values verbatim...");
  for (const marker of [
    'data-to="3" data-suf="x"',
    'data-to="94" data-suf="%"',
    'data-to="100" data-suf="k+"',
    "higher callback rate",
    "ATS keyword alignment",
    "Fresh roles active daily",
    "*Based on early access user surveys",
  ]) {
    assert.ok(pageSrc.includes(marker), `page.tsx must include stats marker: ${marker}`);
  }
  assert.strictEqual((pageSrc.match(/className="stat"/g) || []).length, 3, "exactly 3 hero stats");
  console.log("  -> [PASS-LOCAL] Hero stats verified.");

  console.log("\nTest 2: count-up is runtime-driven (no live data rewiring)...");
  const runtimePath = path.resolve(ROOT, "src", "components", "landing", "careermonke-landing-v2-runtime.ts");
  const runtime = fs.readFileSync(runtimePath, "utf8");
  assert.ok(runtime.includes("countUp"), "v2 runtime must implement the count-up stats");
  assert.ok(!pageSrc.includes("useDailyJobsCount"), "landing v2 must not wire live job counts (owner: static copy)");
  console.log("  -> [PASS-LOCAL] Static-count behavior verified.");

  console.log("\nALL LANDING HERO STATS (v2) TESTS PASSED [PASS-LOCAL]");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

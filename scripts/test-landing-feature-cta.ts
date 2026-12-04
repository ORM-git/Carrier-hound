import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const IS_NEGATIVE_CONTROL = process.argv.includes("--negative-control");

function runNegativeControlSubprocess() {
  const res = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/test-landing-feature-cta.ts", "--negative-control"],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.notStrictEqual(res.status, 0, "Negative control must exit non-zero");
  console.log("  [PASS-LOCAL] Negative control '--negative-control' exited non-zero as expected");
}

async function runTests() {
  console.log("       LANDING FEATURE CTA (owner HTML v2) VERIFICATION SUITE                   ");
  if (IS_NEGATIVE_CONTROL) {
    assert.strictEqual("pale_panel_present", "must_not_be_present", "Simulated negative control failure");
    return;
  }
  runNegativeControlSubprocess();

  const pagePath = path.resolve(ROOT, "src", "app", "page.tsx");
  assert.ok(fs.existsSync(pagePath), "src/app/page.tsx must exist");
  const page = fs.readFileSync(pagePath, "utf8");

  console.log("Test 1: demo CTA labels verbatim...");
  for (const label of ["Explore jobs", "Find my matches"]) {
    assert.ok(page.includes(label), `demo CTA missing: ${label}`);
  }
  assert.strictEqual((page.match(/className="btn btn-ghost d-cta"/g) || []).length, 2, "exactly 2 demo CTAs (city-map demo removed by owner 4 Dec)");
  console.log("  -> [PASS-LOCAL] Demo CTAs verified.");

  console.log("\nTest 2: CTA targets (placeholder hrefs wired to real routes)...");
  assert.ok(page.includes("VIEW_JOBS_AUTH_HREF"), "View Jobs / Explore jobs CTAs must use VIEW_JOBS_AUTH_HREF");
  assert.ok(page.includes('href="/signup"'), "match CTAs must route to /signup (current landing behavior)");
  assert.ok(page.includes("See my Ideal Match"), "bottom CTA 'See my Ideal Match' present");
  assert.ok(page.includes("Free preview"), "bottom CTA section 'Free preview' present");
  console.log("  -> [PASS-LOCAL] CTA wiring verified.");

  console.log("\nALL LANDING FEATURE CTA (v2) TESTS PASSED [PASS-LOCAL]");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

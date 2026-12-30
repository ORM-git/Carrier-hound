import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const IS_NEGATIVE_CONTROL = process.argv.includes("--negative-control");

function runNegativeControlSubprocess() {
  const res = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/test-landing-testimonials-runner.ts", "--negative-control"],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.notStrictEqual(res.status, 0, "Negative control must exit non-zero");
  console.log("  [PASS-LOCAL] Negative control '--negative-control' exited non-zero as expected");
}

async function runTests() {
  console.log("       LANDING REVIEWS SECTION (owner HTML v2) VERIFICATION SUITE               ");
  if (IS_NEGATIVE_CONTROL) {
    assert.strictEqual(1, 2, "Negative control deliberate failure");
    return;
  }
  runNegativeControlSubprocess();

  const pagePath = path.resolve(ROOT, "src", "app", "page.tsx");
  assert.ok(fs.existsSync(pagePath), "src/app/page.tsx must exist");
  const page = fs.readFileSync(pagePath, "utf8");
const LANDING_SHOTS = ["1000030913","1000030829","1000030830","1000030832","1000030836","1000030839","1000030833","1000030364","1000030367","1000030373"];

  console.log("Test 1: reviews section placement and screenshots (owner 12-30)...");
  assert.ok(page.includes('id="reviews"'), "reviews section id='reviews' must exist");
  assert.strictEqual((page.match(/className="t-av ring"/g) || []).length, 0, "invented avatars are gone");
  assert.strictEqual((page.match(/className="ss-shot"/g) || []).length, 30, "every card in both rows is a screenshot");
  for (const id of LANDING_SHOTS) assert.ok(page.includes(`/images/testimonials/${id}.jpg`), `screenshot ${id} missing`);
  assert.ok(page.includes('<img src="/owner.jpg"'), "founder photo /owner.jpg");
  console.log("  -> [PASS-LOCAL] Reviews section verified.");

  console.log("\nTest 2: old Testimonials component no longer rendered on landing...");
  assert.ok(!page.includes("<Testimonials"), "landing v2 must not render the old <Testimonials /> component");
  console.log("  -> [PASS-LOCAL] Old component absence verified.");

  console.log("\nALL LANDING REVIEWS SECTION (v2) TESTS PASSED [PASS-LOCAL]");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

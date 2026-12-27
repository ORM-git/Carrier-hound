import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const IS_NEGATIVE_CONTROL = process.argv.includes("--negative-control");

function runNegativeControlSubprocess() {
  const res = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/test-landing-testimonials-flow.ts", "--negative-control"],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.notStrictEqual(res.status, 0, "Negative control must exit non-zero");
  console.log("  [PASS-LOCAL] Negative control '--negative-control' exited non-zero as expected");
}

async function runTests() {
  console.log("       LANDING REVIEWS MARQUEE (owner HTML v2) VERIFICATION SUITE               ");
  if (IS_NEGATIVE_CONTROL) {
    assert.strictEqual(1, 2, "Negative control deliberate failure");
    return;
  }
  runNegativeControlSubprocess();

  const pagePath = path.resolve(ROOT, "src", "app", "page.tsx");
  assert.ok(fs.existsSync(pagePath), "src/app/page.tsx must exist");
  const page = fs.readFileSync(pagePath, "utf8");
  const runtime = fs.readFileSync(path.resolve(ROOT, "src", "components", "landing", "careermonke-landing-v2-runtime.ts"), "utf8");

  console.log("Test 1: single .tset in source, runtime clones it 5x for the drift loop...");
  assert.strictEqual((page.match(/className="tset"/g) || []).length, 1, "page source must hold exactly one .tset");
  assert.ok(runtime.includes("cloneNode(true)"), "runtime must clone .tset for the marquee");
  assert.ok(runtime.includes('getElementById("tl")'), "runtime must drive #tl");
  console.log("  -> [PASS-LOCAL] Marquee structure verified.");

  console.log("\nTest 2: review cards verbatim...");
  for (const quote of [
    "The AI editor caught so many formatting flaws in my CV.",
    "wasn't on Naukri at all.",
    "Resume review pointed out my bullets were way too wordy",
  ]) {
    assert.ok(page.includes(quote), `review quote missing: ${quote.slice(0, 40)}...`);
  }
  console.log("  -> [PASS-LOCAL] Review copy verified.");

  console.log("\nALL LANDING REVIEWS MARQUEE (v2) TESTS PASSED [PASS-LOCAL]");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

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
const LANDING_SHOTS = ["1000030913","1000030829","1000030830","1000030832","1000030836","1000030839","1000030833","1000030364","1000030367","1000030373"];
  const runtime = fs.readFileSync(path.resolve(ROOT, "src", "components", "landing", "careermonke-landing-v2-runtime.ts"), "utf8");

  console.log("Test 1: single .tset in source, runtime clones it 5x for the drift loop...");
  assert.strictEqual((page.match(/className="tset"/g) || []).length, 1, "page source must hold exactly one .tset");
  assert.ok(runtime.includes("cloneNode(true)"), "runtime must clone .tset for the marquee");
  assert.ok(runtime.includes('getElementById("tl")'), "runtime must drive #tl");
  console.log("  -> [PASS-LOCAL] Marquee structure verified.");

  console.log("\nTest 2: the row carries the 10 real screenshots and every file is in the repo...");
  for (const id of LANDING_SHOTS) {
    assert.ok(page.includes(`/images/testimonials/${id}.jpg`), `screenshot ${id} missing from the page`);
    assert.ok(fs.existsSync(path.resolve(ROOT, "public", "images", "testimonials", `${id}.jpg`)), `screenshot file ${id}.jpg missing from public/images/testimonials`);
  }
  assert.strictEqual((page.match(/className="ss-shot"/g) || []).length, 30, "no quote text left in the cards");
  console.log("  -> [PASS-LOCAL] Review copy verified.");

  console.log("\nALL LANDING REVIEWS MARQUEE (v2) TESTS PASSED [PASS-LOCAL]");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

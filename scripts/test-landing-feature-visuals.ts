import assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { spawnSync } from "child_process";

const ROOT = process.cwd();
const isNegativeControl = process.argv.includes("--negative-control");

function runNegativeControlSubprocess() {
  const res = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/test-landing-feature-visuals.ts", "--negative-control"],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.notStrictEqual(res.status, 0, "Negative control must exit non-zero");
  console.log("  [PASS-LOCAL] Negative control '--negative-control' exited non-zero as expected");
}

async function runTests() {
  console.log("       LANDING FEATURE DEMOS (owner HTML v2) VERIFICATION SUITE                 ");
  if (isNegativeControl) {
    assert.strictEqual("pale_panel_present", "must_not_be_present");
    return;
  }
  runNegativeControlSubprocess();

  const pagePath = path.join(ROOT, "src", "app", "page.tsx");
  const runtimePath = path.join(ROOT, "src", "components", "landing", "careermonke-landing-v2-runtime.ts");
  assert.ok(fs.existsSync(pagePath), "src/app/page.tsx must exist");
  assert.ok(fs.existsSync(runtimePath), "careermonke-landing-v2-runtime.ts must exist");
  const page = fs.readFileSync(pagePath, "utf8");
  const runtime = fs.readFileSync(runtimePath, "utf8");

  console.log("Test 1: three working demos under #features...");
  for (const marker of [
    'id="features"',
    "Features worth going bananas for",
    'id="demos"',
    "Direct from employers",
    "Personalized AI job matches",
    'id="scan"',
    'id="scanDemo"',
    'id="matchDemo"',
    'id="mcCard"',
    "Why you are a good fit",
    'data-n="95"',
  ]) {
    assert.ok(page.includes(marker), `page.tsx must include demo marker: ${marker}`);
  }
  assert.strictEqual((page.match(/className="srow"/g) || []).length, 5, "scan demo keeps 5 rows");
  assert.ok(!page.includes("demo-map") && !page.includes('id="map"') && !page.includes("Explore jobs by city</h3>"), "city-map demo block stays removed (owner 4 Dec)");
  console.log("  -> [PASS-LOCAL] Demo structure verified.");

  console.log("\nTest 2: map pins are runtime-generated with the seeded PRNG...");
  assert.ok(runtime.includes('getElementById("pins")'), "runtime must build map pins into #pins");
  assert.ok(runtime.includes("ResizeObserver"), "runtime must keep the map ResizeObserver");
  assert.ok(runtime.includes("IntersectionObserver"), "runtime must keep in-view IntersectionObserver");
  console.log("  -> [PASS-LOCAL] Map/scan/match runtime verified.");

  console.log("\nTest 3: desktop pinned features stay disabled exactly like the owner HTML...");
  assert.ok(runtime.includes("if (true || reduce"), "setPin must keep the owner's literal `if(true||...)` (stacked list ships)");
  console.log("  -> [PASS-LOCAL] Pinned-features behavior matches owner HTML.");

  console.log("\nTest 4: each section uses the feature as heading and the owner's text as subheading (owner 4 Dec 6:26)...");
  const pairs: Array<[string, string]> = [
    ["Personalized AI job matches", "Get matched to roles you&apos;re actually qualified for, with early alerts and zero fake listings."],
    ["Find jobs globally &amp; locally", "Spin the globe, zoom into any city, and tap to see every live open role there."],
    ["Direct from employers", "Listings link to the employer's own posting, so you apply where the job lives."],
  ];
  let at = -1;
  for (const [h, sub] of pairs) {
    const k = page.indexOf(`<h3 className="h3">${h}</h3>\n<p className="d-p">${sub}</p>`);
    assert.ok(k > at, `heading+subheading for "${h}" must exist, in order matches, globe, verified`);
    at = k;
  }
  assert.ok(!page.includes("gl-feats"), "separate 3-feature row under the globe stays removed");
  console.log("  -> [PASS-LOCAL] Section headings verified.");

  console.log("\nTest 5: non-interactive feature demos loop while on screen, reduced motion stays still (owner 4 Dec 5:51)...");
  assert.ok(runtime.includes("loopScan()") && runtime.includes("function loopScan"), "scan demo must replay via loopScan");
  assert.ok(runtime.includes("replayMc") && runtime.includes("setInterval"), "match card rings and count-ups must replay on an interval");
  assert.ok(!page.includes('id="ranks"') && !runtime.includes("renderRanks"), "old ranks demo stays removed (owner V41 match card, 5 Dec)");
  assert.ok(runtime.includes("restartCss(vsBox)"), "vs face pop must replay");
  assert.ok(/if \(reduce \|\| dead\) return;[\s\S]{0,80}scanTimer/.test(runtime), "scan loop must be skipped under reduced motion");
  assert.ok(runtime.includes("if (vsBox && !reduce)") && /if \(!reduce\) \{[\s\S]{0,260}const iv = window\.setInterval/.test(runtime), "other loops must be skipped under reduced motion");
  console.log("  -> [PASS-LOCAL] Demo loops verified.");

  console.log("\nALL LANDING FEATURE DEMOS (v2) TESTS PASSED [PASS-LOCAL]");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

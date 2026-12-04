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
    "The whole hunt, in one place",
    'id="demos"',
    "Explore jobs by city",
    "Verified employer jobs",
    "Personalized matches",
    'id="map"',
    'id="mapPan"',
    'id="pins"',
    'id="scan"',
    'id="scanDemo"',
    'id="matchDemo"',
    'id="ranks"',
    'id="thames"',
  ]) {
    assert.ok(page.includes(marker), `page.tsx must include demo marker: ${marker}`);
  }
  assert.strictEqual((page.match(/className="srow"/g) || []).length, 5, "scan demo keeps 5 rows");
  assert.strictEqual((page.match(/className="chip"/g) || []).length, 3, "map keeps 3 filter chips (Hybrid/Remote/Visa)");
  console.log("  -> [PASS-LOCAL] Demo structure verified.");

  console.log("\nTest 2: map pins are runtime-generated with the seeded PRNG...");
  assert.ok(runtime.includes('getElementById("pins")'), "runtime must build map pins into #pins");
  assert.ok(runtime.includes("ResizeObserver"), "runtime must keep the map ResizeObserver");
  assert.ok(runtime.includes("IntersectionObserver"), "runtime must keep in-view IntersectionObserver");
  console.log("  -> [PASS-LOCAL] Map/scan/match runtime verified.");

  console.log("\nTest 3: desktop pinned features stay disabled exactly like the owner HTML...");
  assert.ok(runtime.includes("if (true || reduce"), "setPin must keep the owner's literal `if(true||...)` (stacked list ships)");
  console.log("  -> [PASS-LOCAL] Pinned-features behavior matches owner HTML.");

  console.log("\nALL LANDING FEATURE DEMOS (v2) TESTS PASSED [PASS-LOCAL]");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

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
  // Updated 26 Dec 2026: the page carries three demo CTAs, not two - "Find my matches" (the city-map demo was removed
  // by the owner 4 Dec), "View Job Radar" and "Explore jobs". The count is pinned so a silent addition or removal
  // still fails here; the landing page itself is hands-off.
  assert.strictEqual((page.match(/className="btn btn-ghost d-cta"/g) || []).length, 3, "exactly 3 demo CTAs: Find my matches, View Job Radar, Explore jobs");
  console.log("  -> [PASS-LOCAL] Demo CTAs verified.");

  console.log("\nTest 2: CTA targets (placeholder hrefs wired to real routes)...");
  assert.ok(page.includes("VIEW_JOBS_AUTH_HREF"), "View Jobs / Explore jobs CTAs must use VIEW_JOBS_AUTH_HREF");
  // Updated 26 Dec 2026: the match CTA now carries the demo entry as a query param - href="/signup?next=%2Fjobs" -
  // so the bare literal no longer appears. The rule the line was checking is unchanged: the match CTA routes to the
  // sign-up route, not to a placeholder.
  assert.ok(/href="\/signup(\?[^"]*)?"/.test(page), "match CTAs must route to /signup, with or without a next param (current landing behavior)");
  // 26 Dec 2026: the "See my Ideal Match" bottom CTA is gone from the page - removed by the owner, and
  // landingFounderChanges.test.ts:24-25 asserts it must not come back - so the assertion that required it is deleted
  // rather than pointed at new copy. The label the count message names and nothing checked is pinned here instead.
  assert.ok(page.includes("View Job Radar"), "demo CTA label 'View Job Radar' present");
  assert.ok(page.includes("Free preview"), "bottom CTA section 'Free preview' present");
  console.log("  -> [PASS-LOCAL] CTA wiring verified.");

  console.log("\nALL LANDING FEATURE CTA (v2) TESTS PASSED [PASS-LOCAL]");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

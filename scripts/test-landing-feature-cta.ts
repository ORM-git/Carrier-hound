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
  // Assert the labels, not a count. A count cannot tell an approved CTA from a regression: this assertion said
  // "exactly 2" until the founder's own three copy/CTA change (ef302ebd) added "View Job Radar", and it then read
  // as a broken test rather than as a documented page. The labels are what the page is supposed to say.
  const ctaLabels = [...page.matchAll(/className="btn btn-ghost d-cta"[^>]*>([^<]*)/g)]
    .map((m) => m[1].replace(/\s+/g, " ").trim())
    .filter(Boolean);
  assert.deepStrictEqual(
    [...new Set(ctaLabels)].sort(),
    ["Explore jobs", "Find my matches", "View Job Radar"],
    `demo CTA labels changed (found: ${JSON.stringify(ctaLabels)})`,
  );
  console.log("  -> [PASS-LOCAL] Demo CTAs verified.");

  console.log("\nTest 2: CTA targets (placeholder hrefs wired to real routes)...");
  assert.ok(page.includes("VIEW_JOBS_AUTH_HREF"), "View Jobs / Explore jobs CTAs must use VIEW_JOBS_AUTH_HREF");
  assert.ok(page.includes('href="/signup"'), "match CTAs must route to /signup (current landing behavior)");
  // "See my Ideal Match" was replaced by "View Job Radar" -> /pricing in the founder's copy change ef302ebd
  // (11 Dec). Asserting the removed label was the second half of the same rot as the count above.
  assert.ok(!page.includes("See my Ideal Match"), "the replaced 'See my Ideal Match' CTA must not come back silently");
  assert.ok(/className="btn btn-ghost d-cta" href="\/pricing">View Job Radar/.test(page), "View Job Radar routes to /pricing");
  assert.ok(page.includes("Free preview"), "bottom CTA section 'Free preview' present");
  console.log("  -> [PASS-LOCAL] CTA wiring verified.");

  console.log("\nALL LANDING FEATURE CTA (v2) TESTS PASSED [PASS-LOCAL]");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

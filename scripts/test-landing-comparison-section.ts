import assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { spawnSync } from "child_process";

const ROOT = process.cwd();
const isNegativeControl = process.argv.includes("--negative-control");

function runNegativeControlSubprocess() {
  const res = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/test-landing-comparison-section.ts", "--negative-control"],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.notStrictEqual(res.status, 0, "Negative control must exit non-zero");
  console.log("  [PASS-LOCAL] Negative control '--negative-control' exited non-zero as expected");
}

async function runTests() {
  console.log("       LANDING COMPARISON SECTION (owner HTML v2) VERIFICATION SUITE            ");
  if (isNegativeControl) {
    assert.strictEqual("actual", "intentional-comparison-failure");
    return;
  }
  runNegativeControlSubprocess();

  const pagePath = path.resolve(ROOT, "src", "app", "page.tsx");
  assert.ok(fs.existsSync(pagePath), "src/app/page.tsx must exist");
  const pageSrc = fs.readFileSync(pagePath, "utf8");

  console.log("Test 1: grind section wrapper + heading...");
  assert.ok(pageSrc.includes('id="compare"'), "Must include grind section id='compare'");
  assert.ok(pageSrc.includes('<span className="g-old">Usual Grind</span>'), "one-line heading part 'Usual Grind'");
  { const cssSrc = fs.readFileSync(path.join(ROOT, "src", "styles", "careermonke-landing-v2.css"), "utf8"); assert.ok(cssSrc.includes(".cmv2 .h2.vs-h2 .g-old{justify-self:end") && cssSrc.includes(".cmv2 .h2.vs-h2 .g-new{display:inline;color:var(--accent);justify-self:start"), "owner 4 Dec 7:28: both heading parts hug the centered vs (equal gap each side)"); }
  assert.ok(pageSrc.includes('<h2 className="h2 vs-h2"'), "heading uses vs-h2 3-column grid"); assert.ok(pageSrc.includes('<span className="g-new">Career Monke</span>'), "heading part 'Career Monke'");
  assert.ok(!pageSrc.includes("The Usual Grind"), "owner 12-04: drop 'The'");
  assert.ok(!pageSrc.includes("Career Monke Way"), "owner 12-04: drop 'Way'");
  assert.ok(pageSrc.includes('<h3 className="vs-h old">Usual Grind</h3>'), "old card title 'Usual Grind'");
  assert.ok(pageSrc.includes('<h3 className="vs-h new">Career Monke</h3>'), "new card title 'Career Monke'");
  console.log("  -> [PASS-LOCAL] Comparison heading and section verified.");

  console.log("\nTest 2: all 5 comparison rows, owner HTML v2 copy verbatim...");
  const expectedRows = [
    ["800+ applicants per listing", "Jobs matched to your resume"],
    // Row 2 left cell, owner 29 Dec 2026: no tailoring claim anywhere on the site.
    ["Hours spent rewriting every bullet", "A match score for every role"],
    // Row 191: "Verified listings only" went, because nothing on the site shows a listing being verified.
    ["Resumes lost in the void", "Jobs from company careers pages"],
    ["Ghost and expired reposts", "Filter by role, location, work mode"],
    ["Auto-rejected by the ATS", "Apply on the employer\u2019s careers page"],
  ];
  for (const [usual, monke] of expectedRows) {
    assert.ok(pageSrc.includes(usual), `Must include usual criterion "${usual}"`);
    assert.ok(pageSrc.includes(monke), `Must include monke criterion "${monke}"`);
  }
  console.log("  -> [PASS-LOCAL] All 5 comparison rows verified verbatim.");

  console.log("\nTest 3: faces + icon counts...");
  assert.strictEqual((pageSrc.match(/className="vs-card old"/g) || []).length, 1, "one old card");
  assert.strictEqual((pageSrc.match(/className="vs-card new"/g) || []).length, 1, "one new card");
  assert.ok(pageSrc.includes('aria-label="Tired, sweaty monkey"'), "tired, sweaty monkey face present");
  assert.ok(pageSrc.includes('aria-label="Confident monkey"'), "confident monkey face present");
  assert.strictEqual((pageSrc.match(/className="mk-face"/g) || []).length, 2, "two minimal monkey SVG faces");
  for (const cls of ['className="m-sad"', 'className="m-happy"', 'className="m-heart"', 'className="m-tear"']) {
    assert.ok(pageSrc.includes(cls), `minimal monkey part ${cls} present`);
  }
  console.log("  -> [PASS-LOCAL] Faces verified.");

  console.log("\nTest 4: zero heavy comparison GIF (light first load)...");
  assert.ok(
    !pageSrc.includes("careermonke-comparison-boxes.gif"),
    "page.tsx must not load heavy careermonke-comparison-boxes.gif"
  );
  console.log("  -> [PASS-LOCAL] Confirmed no heavy comparison GIF on landing route.");

  console.log("\nALL LANDING COMPARISON SECTION (v2) TESTS PASSED [PASS-LOCAL]");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

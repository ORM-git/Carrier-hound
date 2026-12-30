import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const isNegativeControl = process.argv.includes("--negative-control");

function runNegativeControlSubprocess() {
  const res = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/test-landing-parity.ts", "--negative-control"],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.notStrictEqual(res.status, 0, "Negative control must exit non-zero");
  console.log("  [PASS-LOCAL] Negative control '--negative-control' exited non-zero as expected");
}

async function runParityTests() {
  console.log("       LANDING 1:1 PARITY (owner HTML v2, Dec 4 2026) VERIFICATION SUITE        ");
  if (isNegativeControl) {
    assert.strictEqual("actual", "intentional-parity-failure");
    return;
  }
  runNegativeControlSubprocess();

  const pagePath = path.resolve(ROOT, "src", "app", "page.tsx");
  const cssPath = path.resolve(ROOT, "src", "styles", "careermonke-landing-v2.css");
  const runtimePath = path.resolve(ROOT, "src", "components", "landing", "careermonke-landing-v2-runtime.ts");
  for (const p of [pagePath, cssPath, runtimePath]) {
    assert.ok(fs.existsSync(p), `${path.relative(ROOT, p)} must exist`);
  }
  const page = fs.readFileSync(pagePath, "utf8");
  const css = fs.readFileSync(cssPath, "utf8");
const LANDING_SHOTS = ["1000030913","1000030829","1000030830","1000030832","1000030836","1000030839","1000030833","1000030364","1000030367","1000030373"];

  console.log("Test 1: every owner-HTML section present, in order...");
  const sections = ['id="nav"', 'id="top"', 'className="tapes"', 'id="compare"', 'id="features"', 'id="reviews"', 'id="founder"', 'className="wall"', 'id="faq"', 'id="preview"', 'className="foot"'];
  let last = -1;
  for (const s of sections) {
    const i = page.indexOf(s);
    assert.ok(i > last, `section ${s} must exist and follow previous sections`);
    last = i;
  }
  console.log("  -> [PASS-LOCAL] Section order verified.");

  console.log("\nTest 2: founder block verbatim (owner: ship as-is)...");
  for (const marker of ["Orissa here!", "Orissa Lee Patnaik", "Creator of Career Monke", 'aria-label="Photo of Orissa Lee Patnaik"', 'href="https://www.instagram.com/orissa.patnaik"', 'href="https://www.linkedin.com/in/orissa-patnaik-85071a1aa"', 'target="_blank"', 'rel="noopener"', 'href="mailto:support@careermonke.com"']) {
    assert.ok(page.includes(marker), `founder marker missing: ${marker}`);
  }
  console.log("  -> [PASS-LOCAL] Founder block verified.");

  console.log("\nTest 3: early-access row carries the 10 real screenshots (owner 12-30)...");
  for (const marker of ["From early", "access users", 'id="tl"']) {
    assert.ok(page.includes(marker), `reviews marker missing: ${marker}`);
  }
  for (const id of LANDING_SHOTS) {
    assert.ok(page.includes(`/images/testimonials/${id}.jpg`), `screenshot ${id} missing from the landing`);
    assert.ok(fs.existsSync(path.resolve(ROOT, "public", "images", "testimonials", `${id}.jpg`)), `screenshot file ${id}.jpg must exist in public/images/testimonials`);
  }
  assert.strictEqual((page.match(/className="ss-card"/g) || []).length, 30, "10 cards in the early-access row + 10 in the wall + 10 wall loop copies");
  for (const gone of ["Pooja Verma", "Rohan S.", "Marcus T.", 'className="tcard"', 'className="mq-av"']) {
    assert.ok(!page.includes(gone), `invented testimonial marker still in the landing: ${gone}`);
  }
  console.log("  -> [PASS-LOCAL] Reviews verified.");

  console.log("\nTest 4: footer entity + route wiring...");
  assert.ok(page.includes("Olive Ridley Media Private Limited"), "footer entity must be Olive Ridley Media Private Limited");
  for (const [text, href] of [
    ["Live Job Search", "/jobs"],
    ["Pricing", "/pricing"],
    ["Member Sign In", "/login"],
    ["About Us", "/about"],
    ["Privacy Policy", "/privacy-policy"],
    ["Refund Policy", "/refund-policy"],
  ] as const) {
    assert.ok(page.includes(`href="${href}"`), `footer link "${text}" must route to ${href}`);
  }
  assert.ok(page.includes("https://x.com/careermonke"), "footer X link");
  assert.ok(page.includes("https://linkedin.com/company/careermonke"), "footer LinkedIn link");
  assert.ok(page.includes("mailto:support@careermonke.com"), "footer Support mailto");
  assert.ok(!page.includes('href="#"'), "no placeholder href='#' may remain");
  console.log("  -> [PASS-LOCAL] Footer verified.");

  console.log("\nTest 5: brand tokens + fonts + FAQ...");
  assert.ok(css.includes("--field:#1C41BA"), "Monke Blue token present");
  assert.ok(css.includes("'Sora'") && css.includes("'Inter'"), "Sora + Inter stacks present");
  assert.strictEqual((page.match(/className="qa"/g) || []).length, 4, "4 closed FAQ items");
  assert.strictEqual((page.match(/className="qa open"/g) || []).length, 1, "1 open FAQ item");
  assert.ok(page.includes("Feeds are refreshed regularly and closed roles are removed"), "FAQ cadence copy (Nov-14 compliant)");
  console.log("  -> [PASS-LOCAL] Tokens, fonts and FAQ verified.");

  console.log("\nTest 6: SVG symbol library complete...");
  for (const sym of ["cm-logo", "monke", "laurel", "ic-x", "ic-ok", "ic-heart", "ic-heart-o", "ic-plus", "ic-l", "ic-r", "lg-microsoft", "lg-docker", "lg-planetscale"]) {
    assert.ok(page.includes(`id="${sym}"`), `symbol #${sym} missing`);
  }
  console.log("  -> [PASS-LOCAL] Symbol library verified.");

  console.log("\nTest 7: testimonial wall (owner 12-30: the wall keeps its three columns, the cards inside are the screenshots)...");
  assert.ok(page.includes('aria-labelledby="w-h"'), "wall section labelled by w-h");
  assert.ok(page.includes("What job seekers are saying"), "wall heading");
  assert.strictEqual((page.match(/className="wl-col/g) || []).length, 3, "3 wall columns");
  assert.strictEqual((page.match(/className="wl-col wl-up"/g) || []).length, 1, "middle column scrolls up");
  assert.strictEqual((page.match(/className="ss-card" aria-hidden="true"/g) || []).length, 10, "10 aria-hidden wall loop copies");
  assert.strictEqual((page.match(/className="ss-card"/g) || []).length, 30, "20 wall cards (10 + 10 loop copies) + 10 in the early-access row");
  assert.strictEqual((page.match(/className="mq-av"/g) || []).length, 0, "no invented avatars anywhere");
  assert.ok(css.includes(".cmv2 .ss-card{"), "one shared card style for both blocks");
  assert.ok(css.includes(".cmv2 .ss-shot{"), "one shared screenshot plate for both blocks");
  assert.ok(css.includes(".cmv2 .wl-col>.ss-card{width:100%}"), "the wall card takes its column width");
  console.log("  -> [PASS-LOCAL] Wall verified.");

  console.log("\nTest 8: sticky View Jobs bar + deck click + previous photo sizing (owner 12-04)...");
  assert.ok(page.includes('className="sb"'), "sticky bar markup present");
  assert.ok(page.includes('aria-label="View jobs"'), "sticky bar aria label");
  // The mark itself is unchanged; only the file format moved (PNG -> WebP). Accept
  // either format so the guard pins the asset, not the encoding.
  assert.ok(
    page.includes("/careermonke-logo-final.webp") || page.includes("/careermonke-logo-final.png"),
    "sticky bar logo asset",
  );
  assert.ok(css.includes(".cmv2 .sb{"), "sticky bar CSS present");
  assert.ok(css.includes(".cmv2 .sb.on{"), "sticky bar shown state CSS");
  assert.ok(css.includes(".cmv2 .jobs{cursor:pointer}"), "deck click cursor");
  assert.ok(css.includes("--ph:88px"), "founder photo restored to previous 88px sizing");
  assert.ok(css.includes(".cmv2 .t-av{width:44px;height:44px;--ring:0px"), "owner 4 Dec 6:35: testimonial photo avatars restored at 44px (initials only as fallback)");
  console.log("  -> [PASS-LOCAL] Sticky bar, deck click and photo sizing verified.");

  console.log("\nALL LANDING PARITY (v2) TESTS PASSED [PASS-LOCAL]");
}

runParityTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

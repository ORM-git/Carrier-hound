import assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { spawnSync } from "child_process";

const ROOT = process.cwd();
const isNegativeControl = process.argv.includes("--negative-control");

function runNegativeControlSubprocess() {
  const res = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/test-landing-top-artifact.ts", "--negative-control"],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.notStrictEqual(res.status, 0, "Negative control must exit non-zero");
  console.log("  [PASS-LOCAL] Negative control '--negative-control' exited non-zero as expected");
}

async function runTests() {
  console.log("        LANDING TOP FOLD (owner HTML v2) VERIFICATION SUITE                    ");
  if (isNegativeControl) {
    assert.strictEqual("actual", "intentional-top-artifact-failure");
    return;
  }
  runNegativeControlSubprocess();

  const pagePath = path.join(ROOT, "src", "app", "page.tsx");
  const cssPath = path.join(ROOT, "src", "styles", "careermonke-landing-v2.css");
  const soraPath = path.join(ROOT, "src", "styles", "sora-local.css");
  const runtimePath = path.join(ROOT, "src", "components", "landing", "careermonke-landing-v2-runtime.ts");
  for (const p of [pagePath, cssPath, soraPath, runtimePath]) {
    assert.ok(fs.existsSync(p), `${path.relative(ROOT, p)} must exist`);
  }
  const page = fs.readFileSync(pagePath, "utf8");
  const runtime = fs.readFileSync(runtimePath, "utf8");

  console.log("Test 1: hero copy is the owner HTML verbatim...");
  assert.ok(/\bcmv2\b/.test(page), 'page.tsx must scope the landing under a "cmv2" class');
  assert.ok(!page.includes("Skip LinkedIn"), 'landing must not contain "Skip LinkedIn" text (owner call Dec 8)');
  for (const marker of [
    "Start",
    "jobma",
    "ing",
    "with AI",
    // The founder's own exact hero text (her message at 18:15), approved by the owner at
    // 22:20 ("Arrey han"), PR #1779. It replaces the owner HTML v2 string
    // "Find verified employer jobs and tailor your resume to clear their ATS in seconds.",
    // Owner, 29 Dec 2026: the hero subline without the AI-matched/tailored claim.
    "Find jobs from employers that match your actual skills",
    'id="bigX"',
    'id="nav"',
  ]) {
    assert.ok(page.includes(marker), `page.tsx must include hero marker: ${marker}`);
  }
  assert.ok(!page.includes("386 new job records"), 'static "386 new job records" claim must be gone (owner call Dec 4)');
  assert.ok(!page.includes('className="live"'), "hero live pill must be removed (owner call Dec 4)");
  console.log("  -> [PASS-LOCAL] Hero copy and structure verified.");

  console.log("\nTest 2: nav CTA wiring...");
  assert.ok(page.includes('<a className="nav-btn" href="/login">Sign in</a>'), "nav CTA is Sign in and links /login (owner 4 Dec 7:28)");
  assert.ok(page.includes('href="/signup?next=%2Fjobs"'), "match CTAs still link /signup, with the destination");
  assert.ok(page.includes("VIEW_JOBS_AUTH_HREF"), "View Jobs CTAs must use VIEW_JOBS_AUTH_HREF (auth-aware)");
  console.log("  -> [PASS-LOCAL] Nav + hero CTA wiring verified.");

  console.log("\nTest 3: Sora self-hosted fonts (pixel-exact headings)...");
  const sora = fs.readFileSync(soraPath, "utf8");
  assert.strictEqual((sora.match(/@font-face/g) || []).length, 12, "sora-local.css must declare 12 faces (6 weights x latin/latin-ext)");
  assert.ok(fs.existsSync(path.join(ROOT, "public", "fonts", "sora", "sora-0.woff2")), "sora-0.woff2 must exist");
  assert.ok(fs.existsSync(path.join(ROOT, "public", "fonts", "sora", "sora-1.woff2")), "sora-1.woff2 must exist");
  console.log("  -> [PASS-LOCAL] Sora faces verified.");

  console.log("\nTest 4: runtime guards (no innerHTML, no Math.random, cleanup)...");
  assert.ok(runtime.includes("initCareerMonkeLandingV2"), "runtime must export initCareerMonkeLandingV2");
  assert.ok(!/\.innerHTML\s*=/.test(runtime), "v2 runtime must not assign innerHTML (XSS guard)");
  assert.ok(!/Math\.random/.test(runtime), "v2 runtime must not use Math.random (token guard; seeded PRNG only)");
  assert.ok(runtime.includes("16807"), "v2 runtime must keep the owner HTML's seeded PRNG (16807)");
  console.log("  -> [PASS-LOCAL] Runtime guardrails verified.");

  console.log("\nALL LANDING TOP FOLD (v2) TESTS PASSED [PASS-LOCAL]");
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});

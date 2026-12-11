/**
 * Integrity checks for scripts/suite-runner.ts (regression guard for the
 * rpc-retry misplacement found 2026-11-06, where a suite object was merged
 * into TEST_PROJECT_ALLOWLIST and the suite silently never ran).
 * Run: npx tsx scripts/test-suite-runner-integrity.ts
 */
import * as fs from "fs";

const { SUITES, TEST_PROJECT_ALLOWLIST } = require("./suite-runner.ts");

/**
 * Every scripts/test-*.ts|mjs|cjs file is covered - registered in SUITES, or named by a step in
 * .github/workflows - or it is listed here, visibly, with the count printed on every run.
 *
 * This list can only shrink. A new test file that nothing runs fails the check, and so does an entry here that has
 * since become covered, because a stale entry is how a list stops meaning anything. Delete the entry in the same PR
 * that registers the suite.
 *
 * 69 entries on 11 Dec 2026 (345 test scripts: 267 in SUITES, 9 run by a workflow step, 69 listed here).
 */
export const UNCOVERED_TEST_SCRIPTS: string[] = [
  "scripts/test-10m-schema-step1-postgres.ts",
  "scripts/test-10m-schema-step1-rehearsal.ts",
  "scripts/test-16a-rollback-concurrency.ts",
  "scripts/test-a11y-fixes.ts",
  "scripts/test-a11y-main-landmarks.ts",
  "scripts/test-account-delete-blocked.ts",
  "scripts/test-account-delete.ts",
  "scripts/test-ai-provider-failure.ts",
  "scripts/test-ai-resume-tailor.ts",
  "scripts/test-ai-security.ts",
  "scripts/test-ashby-desc.ts",
  "scripts/test-auth-browser.cjs",
  "scripts/test-authz-handlers.ts",
  "scripts/test-autorenew-plans-postgres.ts",
  "scripts/test-careerplug-adapter.ts",
  "scripts/test-comeet-paylocity-adapters.ts",
  "scripts/test-company-profile-enrichment.ts",
  "scripts/test-cors.ts",
  "scripts/test-data-correctness-prod.ts",
  "scripts/test-dependency-license-inventory.mjs",
  "scripts/test-embeddedjson-adapter.ts",
  "scripts/test-greenhouse-desc.ts",
  "scripts/test-health-logging.ts",
  "scripts/test-htmllist-adapter.ts",
  "scripts/test-icims-adapter.ts",
  "scripts/test-jobs-card-geometry.cjs",
  "scripts/test-jobs-filter-geometry.cjs",
  "scripts/test-jsonapi-adapter.ts",
  "scripts/test-jsonld-adapter.ts",
  "scripts/test-kula-adapter.ts",
  "scripts/test-landing-feature-cta.ts",
  "scripts/test-landing-testimonials-flow.ts",
  "scripts/test-landing-testimonials-runner.ts",
  "scripts/test-lever-desc.ts",
  "scripts/test-lock-scraper-metadata.ts",
  "scripts/test-manatal-adapter.ts",
  "scripts/test-mobile-nav-stacking.cjs",
  "scripts/test-multiword-search-semantics.ts",
  "scripts/test-polite-fetch-host-interval.ts",
  "scripts/test-polite-fetch-retries.ts",
  "scripts/test-polite-fetch-robots-host.ts",
  "scripts/test-profile-browser.cjs",
  "scripts/test-prompt1-system-fixes.ts",
  "scripts/test-prompt2-security-fixes.ts",
  "scripts/test-prompt4-comprehensive.cjs",
  "scripts/test-prompt5-real-actions.cjs",
  "scripts/test-prompt6-truthful.cjs",
  "scripts/test-python-greenhouse-transition.ts",
  "scripts/test-query-indexes.ts",
  "scripts/test-quota-failclosed.ts",
  "scripts/test-radar-gc-math.ts",
  "scripts/test-razorpay-pricing-about.ts",
  "scripts/test-redirect-params.ts",
  "scripts/test-robots-own-hosts.ts",
  "scripts/test-runner-guard.cjs",
  "scripts/test-search-injection-callsite.ts",
  "scripts/test-search-ratelimit.ts",
  "scripts/test-seniority-ts.ts",
  "scripts/test-shared-rate-limit-fail-closed.ts",
  "scripts/test-sitemap-robots.ts",
  "scripts/test-smoke-production.cjs",
  "scripts/test-softgarden-adapter.ts",
  "scripts/test-source-health-freshness.ts",
  "scripts/test-successfactors-adapter.ts",
  "scripts/test-visa.mjs",
  "scripts/test-weak-checks.ts",
  "scripts/test-wpjobs-adapter.ts",
  "scripts/test-xml-entities.ts",
  "scripts/test-xss-sqli-uploads.ts",
];

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

// 1. The allowlist holds project-ref strings only - never suite objects.
check(
  "TEST_PROJECT_ALLOWLIST contains only strings",
  Array.isArray(TEST_PROJECT_ALLOWLIST) &&
    TEST_PROJECT_ALLOWLIST.every((e: unknown) => typeof e === "string")
);

// 2. Every registered suite name maps to a script file that exists.
const missing = (SUITES as { name: string }[])
  .map((s) => s.name.split(" ")[0])
  .filter((p) => !fs.existsSync(p));
check("every registered suite script exists", missing.length === 0);
if (missing.length > 0) console.log("  missing:", missing.join(", "));

// 3. The rpc-retry suite is actually registered in SUITES.
check(
  "rpc-retry suite registered in SUITES",
  (SUITES as { name: string }[]).some((s) => s.name.startsWith("scripts/test-rpc-retry.ts"))
);

// 4. The apply-link checker suite is registered and classified offline (runs under deny-network).
check(
  "apply-link checker suite registered as offline",
  (SUITES as { name: string; classification?: string }[]).some(
    (s) => s.name === "scripts/test-apply-link-checker.ts" && s.classification === "offline"
  )
);

// 5. No test script is orphaned: every scripts/test-* file is in SUITES, named by a workflow step, or listed above.
const testScripts = fs
  .readdirSync("scripts")
  .filter((f) => /^test-.*\.(ts|mjs|cjs)$/.test(f))
  .map((f) => `scripts/${f}`)
  .sort();
const workflowText = fs
  .readdirSync(".github/workflows")
  .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
  .map((f) => fs.readFileSync(`.github/workflows/${f}`, "utf8"))
  .join("\n");
const registered = new Set((SUITES as { name: string }[]).map((s) => s.name.split(" ")[0]));
const covered = (p: string) => registered.has(p) || workflowText.includes(p);
const allowlisted = new Set(UNCOVERED_TEST_SCRIPTS);
const orphaned = testScripts.filter((p) => !covered(p) && !allowlisted.has(p));
check(
  `no orphaned test script (${testScripts.length} scripts, ${allowlisted.size} allowlisted)`,
  orphaned.length === 0
);
if (orphaned.length > 0) console.log("  add to SUITES, run it from a workflow step, or list it in UNCOVERED_TEST_SCRIPTS:", orphaned.join(", "));

// 6. The allowlist can only shrink: an entry that is now covered must be deleted, not left behind.
const staleEntries = [...allowlisted].filter((p) => covered(p));
check("no stale allowlist entry (an entry that is now covered must be removed)", staleEntries.length === 0);
if (staleEntries.length > 0) console.log("  now covered, delete from UNCOVERED_TEST_SCRIPTS:", staleEntries.join(", "));

// 7. Every allowlist entry still exists as a file, so the list cannot rot into names of deleted scripts.
const vanished = [...allowlisted].filter((p) => !fs.existsSync(p));
check("every allowlist entry still exists", vanished.length === 0);
if (vanished.length > 0) console.log("  delete from UNCOVERED_TEST_SCRIPTS:", vanished.join(", "));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

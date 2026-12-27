/**
 * The config drift gate must cover a workflow it has never heard of.
 *
 * On 21 Dec 2026 `.github/workflows/company-logo-repair.yml` changed without a baseline update and `Config Drift
 * Check` passed, because `COVERED_FILES` was a hand-maintained list of names and that file was not one of them.
 * `docs/config-drift.md` had claimed "every workflow in `.github/workflows/`" for as long as the doc existed. The
 * gate is only as wide as its scan, so these cells pin the scan rather than the list:
 *
 *   1. every workflow on disk is in the baseline;
 *   2. `coveredFiles()` returns the named config files plus exactly the workflows on disk that are not excluded;
 *   3. every entry in EXCLUDED_WORKFLOWS is a real workflow, so a stale exclusion cannot silently outlive its file;
 *   4. every exclusion carries a reason, because an exclusion without one is an omission nobody can review.
 *
 * Usage: npx tsx scripts/test-config-drift-coverage.ts
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { coveredFiles, EXCLUDED_WORKFLOWS } from "./check-config-drift";

const ROOT = path.resolve(__dirname, "..");
const WORKFLOWS_DIR = path.join(ROOT, ".github", "workflows");
const BASELINE = path.join(ROOT, "scripts", "config-drift-baseline.json");

let failures = 0;
function check(name: string, fn: () => string | null): void {
  try {
    const failure = fn();
    if (failure) {
      failures += 1;
      console.error(`FAIL ${name}`);
      console.error(`     ${failure}`);
    } else {
      console.log(`PASS ${name}`);
    }
  } catch (err) {
    failures += 1;
    console.error(`FAIL ${name}`);
    console.error(`     threw: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const workflowsOnDisk = readdirSync(WORKFLOWS_DIR)
  .filter((n) => n.endsWith(".yml") || n.endsWith(".yaml"))
  .sort();
const baseline = JSON.parse(readFileSync(BASELINE, "utf8")) as { files: Record<string, string> };

check("every workflow on disk is pinned in the baseline", () => {
  const missing = workflowsOnDisk
    .filter((n) => !(n in EXCLUDED_WORKFLOWS))
    .filter((n) => !(`.github/workflows/${n}` in baseline.files));
  return missing.length === 0
    ? null
    : `${missing.length} workflow(s) exist but are not in scripts/config-drift-baseline.json: ${missing.join(", ")}. ` +
        "Run `npx tsx scripts/check-config-drift.ts --update`, or add an entry to EXCLUDED_WORKFLOWS with the reason.";
});

check("coveredFiles() is the named config files plus every non-excluded workflow", () => {
  const covered = coveredFiles();
  const expected = [
    "netlify.toml",
    "next.config.mjs",
    "package.json",
    ...workflowsOnDisk.filter((n) => !(n in EXCLUDED_WORKFLOWS)).map((n) => `.github/workflows/${n}`),
  ].sort();
  const got = [...covered].sort();
  const missing = expected.filter((f) => !got.includes(f));
  const extra = got.filter((f) => !expected.includes(f));
  if (missing.length === 0 && extra.length === 0) return null;
  return `missing: [${missing.join(", ")}] extra: [${extra.join(", ")}]`;
});

check("every excluded workflow exists on disk", () => {
  const stale = Object.keys(EXCLUDED_WORKFLOWS).filter((n) => !workflowsOnDisk.includes(n));
  return stale.length === 0
    ? null
    : `${stale.length} exclusion(s) name a workflow that is not there: ${stale.join(", ")}. Drop the entry.`;
});

check("every exclusion carries a reason", () => {
  const blank = Object.entries(EXCLUDED_WORKFLOWS)
    .filter(([, reason]) => typeof reason !== "string" || reason.trim().length < 10)
    .map(([name]) => name);
  return blank.length === 0 ? null : `exclusion(s) with no usable reason: ${blank.join(", ")}`;
});

check("a workflow file present on disk is what the scan reads, not a name in a list", () => {
  // The gate's width is the directory, so this asserts the scan and the baseline agree on the count the scan
  // produces. If someone reintroduces a hand list, the count stops matching the directory and this goes red.
  const scanned = coveredFiles().filter((f) => f.startsWith(".github/workflows/")).length;
  const onDisk = workflowsOnDisk.filter((n) => !(n in EXCLUDED_WORKFLOWS)).length;
  return scanned === onDisk ? null : `coveredFiles() returned ${scanned} workflows, the directory holds ${onDisk}`;
});

check("the baseline has no workflow entry that is not on disk", () => {
  const stale = Object.keys(baseline.files)
    .filter((f) => f.startsWith(".github/workflows/"))
    .filter((f) => !existsSync(path.join(ROOT, f)));
  return stale.length === 0 ? null : `${stale.length} baseline entry(s) point at a workflow that no longer exists: ${stale.join(", ")}`;
});

if (failures > 0) {
  console.error(`\n${failures} cell(s) failed.`);
  process.exit(1);
}
console.log(`\n${workflowsOnDisk.length} workflow(s) on disk, all covered.`);
process.exit(0);

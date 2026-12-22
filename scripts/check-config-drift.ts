/**
 * Config drift check (docs/config-drift.md).
 *
 * Deployment and CI configuration lives in repo files (netlify.toml,
 * next.config.mjs, package.json build scripts, GitHub Actions workflows)
 * while the Cloudflare Pages / Netlify dashboards hold the remaining
 * clickops settings. Nothing else notices when one of the repo files
 * changes outside an intentional PR, so this script pins a sha256 baseline
 * (scripts/config-drift-baseline.json) and fails CI when a covered file
 * changes without the baseline being updated in the same change.
 *
 * Usage:
 *   npx tsx scripts/check-config-drift.ts          # verify (CI)
 *   npx tsx scripts/check-config-drift.ts --update # regenerate baseline
 *
 * Intentional config change = edit the file AND regenerate the baseline in
 * the same PR, so the diff reviewer sees both.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(__dirname, "..");
const BASELINE_PATH = path.join(REPO_ROOT, "scripts", "config-drift-baseline.json");

/**
 * Deployment and CI config that is not a workflow. These are named because there is no directory to scan for them.
 */
const NAMED_CONFIG_FILES = ["netlify.toml", "next.config.mjs", "package.json"] as const;

const WORKFLOWS_DIR = ".github/workflows";

/**
 * Workflows that are deliberately NOT pinned, with the reason. Empty on purpose: the default is that a workflow is
 * covered the moment it exists. An entry here is a decision someone wrote down, so an exclusion is visible in the
 * diff rather than implicit in a name nobody remembered to add to a list.
 */
export const EXCLUDED_WORKFLOWS: Readonly<Record<string, string>> = {};

/**
 * Every file the drift check covers: the named config files, plus every workflow on disk.
 *
 * This used to be a hand-maintained list of workflow names, and a hand-maintained list is a gate that stops covering
 * anything it has never heard of. On 21 Dec 2026 `.github/workflows/company-logo-repair.yml` was changed without a
 * baseline update and the check passed, because the file was not in the list; `docs/config-drift.md` had claimed
 * "every workflow in `.github/workflows/`" the whole time. Scanning the directory is what makes the doc true, and it
 * covers a workflow added tomorrow without anyone remembering to add its name.
 */
export function coveredFiles(): string[] {
  const workflows = existsSync(path.join(REPO_ROOT, WORKFLOWS_DIR))
    ? readdirSync(path.join(REPO_ROOT, WORKFLOWS_DIR))
        .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
        .filter((name) => !(name in EXCLUDED_WORKFLOWS))
        .sort()
        .map((name) => `${WORKFLOWS_DIR}/${name}`)
    : [];
  return [...NAMED_CONFIG_FILES, ...workflows];
}

type Baseline = {
  version: 1;
  generated: string;
  files: Record<string, string>;
};

function sha256Of(relPath: string): string | null {
  const abs = path.join(REPO_ROOT, relPath);
  if (!existsSync(abs)) return null;
  return createHash("sha256").update(readFileSync(abs)).digest("hex");
}

function computeHashes(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of coveredFiles()) {
    const h = sha256Of(f);
    if (h) out[f] = h;
  }
  return out;
}

function loadBaseline(): Baseline {
  if (!existsSync(BASELINE_PATH)) {
    console.error(`Baseline missing at ${BASELINE_PATH}. Run with --update to create it.`);
    process.exit(2);
  }
  return JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Baseline;
}

/**
 * Which pins a regeneration would drop, and which of those it must refuse to drop.
 *
 * `--update` used to pin whatever it could see and say nothing about what it could not. Run in a partial checkout
 * (a sparse clone, a filtered export) it silently shrank the baseline: on 22 Dec it dropped netlify.toml,
 * next.config.mjs and package.json, and the next real checkout reported all three as drift in an unrelated PR. The
 * silence was the defect - a dropped pin has to be named, and a pin for a file that is still here, or still
 * covered, must stop the write instead of disappearing.
 */
export function classifyPinRemovals(
  previous: Record<string, string>,
  covered: readonly string[],
  present: Record<string, string>,
  exists: (file: string) => boolean,
  dirExists: (dir: string) => boolean = () => true
): { removed: string[]; refused: string[] } {
  const coveredSet = new Set<string>(covered);
  const presentSet = new Set(Object.keys(present));
  const removed: string[] = [];
  const refused: string[] = [];
  for (const file of Object.keys(previous)) {
    if (presentSet.has(file)) continue;
    if (exists(file)) {
      refused.push(`${file}: the file exists in this tree, so its pin must not be dropped`);
    } else if (!dirExists(path.posix.dirname(file))) {
      // A whole directory is missing: that is a partial checkout, not a deletion, and a workflow list built by
      // scanning a directory cannot tell the difference on its own.
      refused.push(`${file}: its directory is not in this tree, so the file cannot be read - a partial checkout`);
    } else if (coveredSet.has(file)) {
      refused.push(`${file}: still covered but missing from this tree - a partial checkout, or remove it from the covered list`);
    } else {
      removed.push(`${file}: no longer covered and not in the tree`);
    }
  }
  return { removed, refused };
}

function writeBaseline(): void {
  const hashes = computeHashes();
  // Keep the order the baseline already has, and append anything new. Sorting the whole file would turn a one-file
  // addition into a diff that moves every line, which is how a real hash change hides in a reorder.
  const previous = existsSync(BASELINE_PATH) ? loadBaseline().files : {};
  const { removed, refused } = classifyPinRemovals(
    previous,
    coveredFiles(),
    hashes,
    (f) => existsSync(path.join(REPO_ROOT, f)),
    (d) => existsSync(path.join(REPO_ROOT, d))
  );
  if (refused.length > 0) {
    for (const reason of refused) console.error(`REFUSED: ${reason}`);
    console.error("Baseline not written. Fix the tree or the covered list, then run --update again.");
    process.exit(3);
  }
  for (const reason of removed) console.log(`Dropped pin: ${reason}`);
  const ordered: Record<string, string> = {};
  for (const file of Object.keys(previous)) {
    if (file in hashes) ordered[file] = hashes[file];
  }
  for (const file of Object.keys(hashes).sort()) {
    if (!(file in ordered)) ordered[file] = hashes[file];
  }
  const baseline: Baseline = {
    version: 1,
    generated: new Date().toISOString().slice(0, 10),
    files: ordered,
  };
  writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + "\n");
  console.log(`Baseline written: ${Object.keys(baseline.files).length} files pinned.`);
}

function verify(): void {
  const baseline = loadBaseline();
  const drifted: string[] = [];
  const missing: string[] = [];

  for (const [file, pinned] of Object.entries(baseline.files)) {
    const current = sha256Of(file);
    if (current === null) missing.push(file);
    else if (current !== pinned) drifted.push(file);
  }

  for (const file of coveredFiles()) {
    if (!(file in baseline.files) && sha256Of(file)) {
      drifted.push(`${file} (not in baseline)`);
    }
  }

  if (missing.length === 0 && drifted.length === 0) {
    console.log(`Config drift check passed: ${Object.keys(baseline.files).length} files match the pinned baseline.`);
    return;
  }

  for (const f of missing) console.error(`MISSING: ${f} is pinned in the baseline but no longer exists.`);
  for (const f of drifted) console.error(`DRIFTED: ${f} changed without a baseline update.`);
  console.error(
    "\nIf this change is intentional, regenerate the baseline in the same PR:\n" +
      "  npx tsx scripts/check-config-drift.ts --update\n" +
      "See docs/config-drift.md.",
  );
  process.exit(1);
}

// Only when run as a program. The coverage test imports coveredFiles() from this file, and an unguarded body would
// run the whole check again inside it - printing a verdict the test did not ask for and cannot see.
if (typeof process !== "undefined" && process.argv[1] && process.argv[1].endsWith("check-config-drift.ts")) {
  if (process.argv.includes("--update")) writeBaseline();
  else verify();
}

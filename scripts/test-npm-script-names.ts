/**
 * CI Verification script: the npm script names are the set the baseline records.
 *
 * A card that removes an npm script while the file it ran still exists leaves nothing that fails. That happened inside a
 * stack on 29 Dec 2026: #4205 dropped `test:autorenew-agreed` from package.json, kept the script file, and CI went green
 * - because no check reads the script names at all, and a stacked diff is where the deletion hides.
 *
 * So the names are checked in, at scripts/npm-scripts.baseline.json, and this cell fails when package.json and the
 * baseline disagree in either direction:
 *
 *   - a name in package.json that the baseline does not carry -> an added script, and the author forgot the list;
 *   - a name in the baseline that package.json no longer carries -> a removed script, which is the one that gets missed.
 *
 * Names only, never commands. A command may change for a good reason - a flag, a different runner, a path - and a guard
 * that reds on a reformatted command is a guard people disable. The set of names is small, stable, and every change to it
 * is a decision someone should make on purpose.
 *
 * The comparison is a pure function with its own self-test, run before the real comparison: a guard whose logic has never
 * been seen to fire is a guard nobody knows works. The self-test asserts both directions on synthetic input, so the cell
 * that reads package.json cannot quietly become a cell that always passes.
 *
 * Usage:
 *   npx tsx scripts/test-npm-script-names.ts
 */

import * as fs from "fs";
import * as path from "path";

const PACKAGE_JSON = path.resolve(process.cwd(), "package.json");
const BASELINE = path.resolve(process.cwd(), "scripts/npm-scripts.baseline.json");

interface Baseline {
  note?: string;
  scripts: string[];
}

export interface ScriptNameDiff {
  /** Names package.json carries that the baseline does not. */
  added: string[];
  /** Names the baseline carries that package.json no longer does. */
  removed: string[];
}

/** The whole comparison, with no I/O, so the self-test below exercises the same code the check runs. */
export function compareScriptNames(declared: readonly string[], recorded: readonly string[]): ScriptNameDiff {
  const declaredSet = new Set(declared);
  const recordedSet = new Set(recorded);
  return {
    added: declared.filter((name) => !recordedSet.has(name)).sort(),
    removed: recorded.filter((name) => !declaredSet.has(name)).sort(),
  };
}

/**
 * The self-test. Every assertion here is a direction the real check must be able to take, on input where the right
 * answer is known: identical sets, one added, one removed, and both at once.
 */
export function selfTest(): string[] {
  const problems: string[] = [];
  const same = compareScriptNames(["build", "test"], ["test", "build"]);
  if (same.added.length || same.removed.length) {
    problems.push("identical sets in a different order must produce no difference");
  }
  const added = compareScriptNames(["build", "test", "lint"], ["build", "test"]);
  if (JSON.stringify(added.added) !== JSON.stringify(["lint"]) || added.removed.length) {
    problems.push(`an added name must be reported as added, alone (got ${JSON.stringify(added)})`);
  }
  const removed = compareScriptNames(["build", "test"], ["build", "test", "test:autorenew-agreed"]);
  if (JSON.stringify(removed.removed) !== JSON.stringify(["test:autorenew-agreed"]) || removed.added.length) {
    problems.push(`a removed name must be reported as removed, alone (got ${JSON.stringify(removed)})`);
  }
  const both = compareScriptNames(["build", "lint"], ["build", "deploy"]);
  if (JSON.stringify(both) !== JSON.stringify({ added: ["lint"], removed: ["deploy"] })) {
    problems.push(`one of each must be reported in both lists (got ${JSON.stringify(both)})`);
  }
  return problems;
}

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (ok) {
    console.log(`[PASS] ${label}`);
  } else {
    failures += 1;
    console.error(`[FAIL] ${label}${detail ? ` - ${detail}` : ""}`);
  }
}

function readJson<T>(file: string, what: string): T | null {
  if (!fs.existsSync(file)) {
    failures += 1;
    console.error(`[FAIL] ${what} is missing at ${path.relative(process.cwd(), file)}`);
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (error) {
    failures += 1;
    console.error(`[FAIL] ${what} is not valid JSON: ${(error as Error).message}`);
    return null;
  }
}

function main(): void {
  // The self-test first: if the comparison cannot tell the two directions apart, nothing below it means anything.
  const selfTestProblems = selfTest();
  check(
    "the comparison reports added and removed names, both directions",
    selfTestProblems.length === 0,
    selfTestProblems.join("; ")
  );

  const pkg = readJson<{ scripts?: Record<string, string> }>(PACKAGE_JSON, "package.json");
  const baseline = readJson<Baseline>(BASELINE, "scripts/npm-scripts.baseline.json");
  if (!pkg || !baseline) return;

  const declared = pkg.scripts && typeof pkg.scripts === "object" ? Object.keys(pkg.scripts) : [];
  const recorded = Array.isArray(baseline.scripts) ? baseline.scripts : [];

  check("package.json carries a scripts object", declared.length > 0);
  check(
    "the baseline is a list of unique names",
    recorded.length === new Set(recorded).size,
    "a duplicated name makes the diff unreadable and the comparison meaningless"
  );
  check(
    "the baseline is sorted, so a change to it is a one-line diff",
    JSON.stringify(recorded) === JSON.stringify([...recorded].sort())
  );

  const { added, removed } = compareScriptNames(declared, recorded);

  check(
    "every npm script in package.json is named in the baseline",
    added.length === 0,
    added.length > 0
      ? `package.json adds ${added.map((name) => `"${name}"`).join(", ")}. If that is deliberate, add the same name to ` +
        `scripts/npm-scripts.baseline.json in this commit. If it is not, you have added a script nobody asked for.`
      : ""
  );

  check(
    "every npm script the baseline names is still in package.json",
    removed.length === 0,
    removed.length > 0
      ? `package.json no longer carries ${removed.map((name) => `"${name}"`).join(", ")}. A removed script is the ` +
        `change this cell exists for: if the script file it ran still exists, the script is now unreachable and nothing ` +
        `else fails. Restore it, or remove it from scripts/npm-scripts.baseline.json in the same commit and say why in ` +
        `the commit message.`
      : ""
  );

  console.log(
    `[INFO] ${declared.length} script names in package.json, ${recorded.length} in the baseline` +
      (added.length || removed.length ? "" : ", no difference")
  );
}

main();

if (failures > 0) {
  console.error(`\n[FAIL] npm script names: ${failures} problem(s)`);
  process.exit(1);
}

console.log("\n[PASS] npm script names match the baseline");
